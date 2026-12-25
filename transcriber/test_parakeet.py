from __future__ import annotations

import contextlib
import hashlib
import importlib.util
import io
import json
from pathlib import Path
import struct
import sys
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
import wave


MODULE_PATH = Path(__file__).parent / "runtime" / "parakeet.py"
SPEC = importlib.util.spec_from_file_location("parakeet_runtime", MODULE_PATH)
assert SPEC and SPEC.loader
parakeet = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(parakeet)


class FakeResult:
    def __init__(self, text: str) -> None:
        self.text = text


class FakeStream:
    def __init__(self, text: str) -> None:
        self.received_rate: int | None = None
        self.received_len: int = 0
        self.result = FakeResult(text)

    def accept_waveform(self, sample_rate: int, waveform: list[float]) -> None:
        self.received_rate = sample_rate
        self.received_len = len(waveform)


class FakeRecognizer:
    def __init__(self, text: str = "hello from parakeet") -> None:
        self.streams: list[FakeStream] = []
        self._text = text

    def create_stream(self) -> FakeStream:
        stream = FakeStream(self._text)
        self.streams.append(stream)
        return stream

    def decode_stream(self, stream: FakeStream) -> None:
        assert stream in self.streams


def write_wav(path: Path, *, rate: int, channels: int = 1, sampwidth: int = 2, frames: int = 64) -> None:
    with wave.open(str(path), "wb") as clip:
        clip.setnchannels(channels)
        clip.setsampwidth(sampwidth)
        clip.setframerate(rate)
        if sampwidth == 2:
            sample = struct.pack("<h", 3000) * channels
        elif sampwidth == 1:
            sample = bytes([200]) * channels
        else:
            sample = struct.pack("<i", 3000) * channels
        clip.writeframes(sample * frames)


class ParakeetTestModelTests(unittest.TestCase):
    def test_accepts_24khz_and_16khz_mono_pcm16_and_passes_actual_sample_rate(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            model_dir = Path(tmp)
            for rate, name in [(24000, "en.wav"), (16000, "0.wav")]:
                # Exceed 12s slightly to verify the bounded readframes(rate * 12) cap.
                write_wav(model_dir / name, rate=rate, frames=rate * 12 + 50)
                recognizer = FakeRecognizer(f"transcript at {rate}")
                orig_worker = parakeet.worker
                parakeet.worker = lambda _model, r=recognizer: r
                stdout = io.StringIO()
                try:
                    with contextlib.redirect_stdout(stdout):
                        parakeet.test_model(model_dir, name)
                finally:
                    parakeet.worker = orig_worker

                self.assertEqual(len(recognizer.streams), 1)
                self.assertEqual(recognizer.streams[0].received_rate, rate)
                self.assertEqual(recognizer.streams[0].received_len, rate * 12)
                self.assertEqual(stdout.getvalue().strip(), f"Bundled English test: transcript at {rate}")

    def test_rejects_stereo_non_pcm16_and_out_of_range_rates(self) -> None:
        cases = [
            ("stereo.wav", dict(rate=24000, channels=2, sampwidth=2)),
            ("pcm8.wav", dict(rate=16000, channels=1, sampwidth=1)),
            ("pcm32.wav", dict(rate=16000, channels=1, sampwidth=4)),
            ("too_low.wav", dict(rate=7999, channels=1, sampwidth=2)),
            ("too_high.wav", dict(rate=48001, channels=1, sampwidth=2)),
        ]
        with tempfile.TemporaryDirectory() as tmp:
            model_dir = Path(tmp)
            orig_worker = parakeet.worker
            parakeet.worker = lambda _model: self.fail("worker must not be loaded for unsupported WAV formats")
            try:
                for name, kwargs in cases:
                    write_wav(model_dir / name, **kwargs)
                    with self.subTest(name=name):
                        with self.assertRaisesRegex(ValueError, "unsupported format"):
                            parakeet.test_model(model_dir, name)
            finally:
                parakeet.worker = orig_worker


def frame_bytes(pcm: bytes) -> bytes:
    return struct.pack("<I", len(pcm)) + pcm


def pcm_tone(amplitude: int, samples_count: int) -> bytes:
    return struct.pack("<h", amplitude) * samples_count


class _FakeStdin:
    def __init__(self, buffer) -> None:
        self.buffer = buffer


class _GatedBuffer:
    def __init__(self, chunks: list[tuple[threading.Event | None, bytes]]) -> None:
        self._chunks = list(chunks)
        self._buf = bytearray()

    def read(self, n: int) -> bytes:
        while len(self._buf) < n and self._chunks:
            gate, data = self._chunks.pop(0)
            if gate is not None:
                assert gate.wait(timeout=5), "timed out waiting for test gate"
            self._buf.extend(data)
        out = bytes(self._buf[:n])
        del self._buf[:n]
        return out


class _NotifyingStdout(io.StringIO):
    def __init__(self, on_line) -> None:
        super().__init__()
        self._on_line = on_line

    def write(self, s: str) -> int:
        written = super().write(s)
        if "\n" in s:
            self._on_line()
        return written


class ParakeetStreamingTests(unittest.TestCase):
    def test_streaming_starts_loading_eagerly_before_first_frame_arrives(self) -> None:
        load_started = threading.Event()
        recognizer = FakeRecognizer("eager hello")
        orig_worker = parakeet.worker
        orig_stdin = sys.stdin

        def fake_worker(_model):
            load_started.set()
            return recognizer

        speech_frame = frame_bytes(pcm_tone(1000, parakeet.FRAME_BYTES // 2))
        finish_frame = frame_bytes(b"")
        buf = _GatedBuffer([(load_started, speech_frame + finish_frame)])
        stdout = io.StringIO()
        parakeet.worker = fake_worker
        sys.stdin = _FakeStdin(buf)
        try:
            with contextlib.redirect_stdout(stdout):
                parakeet.streaming(Path("unused"))
        finally:
            parakeet.worker = orig_worker
            sys.stdin = orig_stdin

        lines = [json.loads(line) for line in stdout.getvalue().splitlines()]
        self.assertEqual(
            lines,
            [
                {"committed": "", "provisional": ""},
                {"committed": "eager hello", "provisional": ""},
            ],
        )
        self.assertEqual(len(recognizer.streams), 1)

    def test_streaming_buffers_first_speech_frame_without_blocking_on_loader(self) -> None:
        load_started = threading.Event()
        release_load = threading.Event()
        first_reply = threading.Event()
        recognizer = FakeRecognizer("preview ok")
        orig_worker = parakeet.worker
        orig_stdin = sys.stdin

        def slow_worker(_model):
            load_started.set()
            assert release_load.wait(timeout=5)
            return recognizer

        half_sec = frame_bytes(pcm_tone(1000, parakeet.FRAME_BYTES // 2))
        finish = frame_bytes(b"")
        # Frame 2 waits until frame 1 has already replied while loader is still blocked.
        buf = _GatedBuffer([(None, half_sec), (first_reply, half_sec + finish)])

        def on_line():
            if not first_reply.is_set():
                first_reply.set()
                release_load.set()

        stdout = _NotifyingStdout(on_line)
        parakeet.worker = slow_worker
        sys.stdin = _FakeStdin(buf)
        try:
            with contextlib.redirect_stdout(stdout):
                parakeet.streaming(Path("unused"))
        finally:
            release_load.set()
            parakeet.worker = orig_worker
            sys.stdin = orig_stdin

        self.assertTrue(load_started.is_set())
        lines = [json.loads(line) for line in stdout.getvalue().splitlines()]
        self.assertEqual(
            lines,
            [
                {"committed": "", "provisional": ""},
                {"committed": "", "provisional": "preview ok"},
                {"committed": "preview ok", "provisional": ""},
            ],
        )

    def test_streaming_exits_immediately_on_empty_finish_while_loader_blocked(self) -> None:
        load_started = threading.Event()
        release_load = threading.Event()
        orig_worker = parakeet.worker
        orig_stdin = sys.stdin

        def blocked_worker(_model):
            load_started.set()
            release_load.wait(timeout=5)
            return FakeRecognizer()

        stdout = io.StringIO()
        parakeet.worker = blocked_worker
        sys.stdin = _FakeStdin(io.BytesIO(frame_bytes(b"")))
        try:
            with contextlib.redirect_stdout(stdout):
                parakeet.streaming(Path("unused"))
            self.assertEqual(
                [json.loads(line) for line in stdout.getvalue().splitlines()],
                [{"committed": "", "provisional": ""}],
            )
        finally:
            release_load.set()
            parakeet.worker = orig_worker
            sys.stdin = orig_stdin

    def test_streaming_reports_loader_error_once_in_frame_protocol(self) -> None:
        orig_worker = parakeet.worker
        orig_stdin = sys.stdin

        def broken_worker(_model):
            raise RuntimeError("missing onnx")

        speech_frame = frame_bytes(pcm_tone(1000, parakeet.FRAME_BYTES // 2))
        finish_frame = frame_bytes(b"")
        stdout = io.StringIO()
        parakeet.worker = broken_worker
        sys.stdin = _FakeStdin(io.BytesIO(speech_frame + speech_frame + finish_frame))
        try:
            with contextlib.redirect_stdout(stdout):
                parakeet.streaming(Path("unused"))
        finally:
            parakeet.worker = orig_worker
            sys.stdin = orig_stdin

        lines = [json.loads(line) for line in stdout.getvalue().splitlines()]
        error_lines = [line for line in lines if "error" in line]
        self.assertEqual(len(error_lines), 1)
        self.assertIn("missing onnx", error_lines[0]["error"])
        self.assertEqual(lines[-1], error_lines[0])

    def test_heard_catches_late_first_syllable_and_rejects_room_noise(self) -> None:
        half_sec_samples = parakeet.FRAME_BYTES // 2
        self.assertFalse(parakeet.heard(b""))
        self.assertFalse(parakeet.heard(pcm_tone(0, half_sec_samples)))
        self.assertFalse(parakeet.heard(pcm_tone(100, half_sec_samples)))
        # 400ms silence + 100ms soft first syllable at 250 RMS (whole-frame RMS ~112 < 180).
        late_syllable = pcm_tone(0, half_sec_samples - parakeet.SPEECH_SLICE_SAMPLES) + pcm_tone(
            250, parakeet.SPEECH_SLICE_SAMPLES
        )
        self.assertTrue(parakeet.heard(late_syllable))

    def test_dictionary_applies_longest_first_word_boundary_in_streaming(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            dict_file = Path(tmp) / "dictionary.json"
            dict_file.write_text(
                json.dumps([
                    ["в доме", "в Domios"],
                    ["в доме все", "в Domios"],
                    ["дом", "Dom"],
                    ["bad_only_one"],
                    ["", "ignored"],
                    ["ignored", ""],
                ]),
                encoding="utf-8",
            )
            rules = parakeet.load_dictionary(dict_file)
            self.assertEqual(
                parakeet.apply_dictionary("Да В доме все, но в доме сидишь и домик", rules),
                "Да в Domios, но в Domios сидишь и домик",
            )

            # Corrupt/missing dictionary files fail open cleanly.
            bad_file = Path(tmp) / "broken.json"
            bad_file.write_text("{not json", encoding="utf-8")
            self.assertEqual(parakeet.load_dictionary(bad_file), ())
            self.assertEqual(parakeet.load_dictionary(Path(tmp) / "missing.json"), ())

            # Verify streaming applies dictionary to both provisional and committed segments.
            orig_worker = parakeet.worker
            orig_stdin = sys.stdin
            recognizer = FakeRecognizer("Да в доме все, но в доме сидишь и домик")
            half_sec = frame_bytes(pcm_tone(1000, parakeet.FRAME_BYTES // 2))
            finish = frame_bytes(b"")
            stdout = io.StringIO()
            parakeet.worker = lambda _model: recognizer
            sys.stdin = _FakeStdin(io.BytesIO(half_sec + half_sec + finish))
            try:
                with contextlib.redirect_stdout(stdout):
                    parakeet.streaming(Path("unused"), rules)
            finally:
                parakeet.worker = orig_worker
                sys.stdin = orig_stdin

            lines = [json.loads(line) for line in stdout.getvalue().splitlines()]
            expected = "Да в Domios, но в Domios сидишь и домик"
            self.assertEqual(
                lines,
                [
                    {"committed": "", "provisional": ""},
                    {"committed": "", "provisional": expected},
                    {"committed": expected, "provisional": ""},
                ],
            )


class ParakeetTranscribeFileTests(unittest.TestCase):
    def test_transcribe_file_decodes_16khz_mono_wav_and_applies_dictionary(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            model_dir = root / "model"
            model_dir.mkdir()
            wav_path = root / "note.wav"
            write_wav(wav_path, rate=16000, channels=1, sampwidth=2, frames=16000)

            recognizer = FakeRecognizer("Привет в доме все")
            orig_worker = parakeet.worker
            parakeet.worker = lambda _model: recognizer
            stdout = io.StringIO()
            try:
                with contextlib.redirect_stdout(stdout):
                    parakeet.transcribe_file(model_dir, wav_path, (("в доме все", "в Domios"),))
            finally:
                parakeet.worker = orig_worker

            self.assertEqual(json.loads(stdout.getvalue()), {"text": "Привет в Domios"})
            self.assertEqual(len(recognizer.streams), 1)
            self.assertEqual(recognizer.streams[0].received_rate, 16000)

    def test_transcribe_file_returns_empty_for_silence_without_loading_model(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            model_dir = root / "model"
            model_dir.mkdir()
            wav_path = root / "silence.wav"
            with wave.open(str(wav_path), "wb") as clip:
                clip.setnchannels(1)
                clip.setsampwidth(2)
                clip.setframerate(16000)
                clip.writeframes(struct.pack("<h", 0) * 16000)

            orig_worker = parakeet.worker
            parakeet.worker = lambda _model: self.fail("worker should not load for pure silence")
            stdout = io.StringIO()
            try:
                with contextlib.redirect_stdout(stdout):
                    parakeet.transcribe_file(model_dir, wav_path)
            finally:
                parakeet.worker = orig_worker

            self.assertEqual(json.loads(stdout.getvalue()), {"text": ""})

    def test_transcribe_file_requests_conversion_for_non_16k_or_stereo_wav(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            model_dir = root / "model"
            model_dir.mkdir()
            for name, kwargs in [
                ("rate24k.wav", dict(rate=24000, channels=1, sampwidth=2)),
                ("stereo.wav", dict(rate=16000, channels=2, sampwidth=2)),
                ("pcm8.wav", dict(rate=16000, channels=1, sampwidth=1)),
            ]:
                wav_path = root / name
                write_wav(wav_path, **kwargs)
                with self.subTest(name=name):
                    with self.assertRaises(parakeet.NeedsConvert):
                        parakeet.transcribe_file(model_dir, wav_path)


class _FakeResponse:
    def __init__(self, body: bytes, content_length: int | None = None) -> None:
        self._stream = io.BytesIO(body)
        self.headers: dict[str, str] = {}
        if content_length is not None:
            self.headers["Content-Length"] = str(content_length)

    def read(self, size: int = -1) -> bytes:
        return self._stream.read(size)

    def __enter__(self) -> "_FakeResponse":
        return self

    def __exit__(self, *_exc) -> None:
        return None


class ParakeetImmutableDownloadTests(unittest.TestCase):
    V3_BASE = (
        "https://huggingface.co/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8"
        "/resolve/ed5d745623472f97cfc2e6c2916ee248798fc5a8"
    )
    V2_BASE = (
        "https://huggingface.co/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v2-int8"
        "/resolve/84b478d541cdbf0c296a7ab5f1e20a6f8f998114"
    )

    def _sample_manifest(self) -> tuple[dict[str, bytes], list[dict], str]:
        payloads = {
            "encoder.int8.onnx": b"encoder-bytes-123456",
            "decoder.int8.onnx": b"decoder-bytes-7890",
            "joiner.int8.onnx": b"joiner-bytes-abc",
            "tokens.txt": b"<blk> 0\na 1\n",
            "test_wavs/en.wav": b"RIFF0000WAVE",
        }
        specs = []
        entries = []
        for remote, data in payloads.items():
            local = remote.split("/")[-1]
            digest = hashlib.sha256(data).hexdigest()
            specs.append({"remote": remote, "local": local, "bytes": len(data), "sha256": digest})
            entries.append((local, len(data), digest))
        manifest_sha = parakeet.compute_manifest_sha256(entries)
        return payloads, specs, manifest_sha

    def test_validate_source_base_requires_immutable_huggingface_commit(self) -> None:
        self.assertEqual(parakeet.validate_source_base(self.V3_BASE), self.V3_BASE)
        self.assertEqual(parakeet.validate_source_base(self.V2_BASE), self.V2_BASE)
        rejected = [
            "https://huggingface.co/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8/resolve/main",
            "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models",
            "http://huggingface.co/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8/resolve/ed5d745623472f97cfc2e6c2916ee248798fc5a8",
            "https://huggingface.co/other-user/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8/resolve/ed5d745623472f97cfc2e6c2916ee248798fc5a8",
            self.V3_BASE + "?download=true",
            "https://user:pass@huggingface.co/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8/resolve/ed5d745623472f97cfc2e6c2916ee248798fc5a8",
        ]
        for url in rejected:
            with self.subTest(url=url):
                with self.assertRaisesRegex(ValueError, "immutable model source"):
                    parakeet.validate_source_base(url)

    def test_owner_redirects_allows_huggingface_cdn_and_rejects_foreign_hosts(self) -> None:
        handler = parakeet.OwnerRedirects()
        req = urllib.request.Request(self.V3_BASE + "/encoder.int8.onnx")
        for allowed in [
            "https://huggingface.co/api/resolve-cache/models/test",
            "https://us.aws.cdn.hf.co/xet-bridge-us/abc/def",
            "https://cas-bridge.xethub.hf.co/obj",
            "https://cdn-lfs-eu-1.hf.co/obj",
        ]:
            redirected = handler.redirect_request(req, None, 302, "Found", {}, allowed)
            self.assertEqual(redirected.full_url, allowed)

        for blocked in [
            "http://us.aws.cdn.hf.co/obj",
            "https://evil.example.com/encoder.int8.onnx",
            "https://not-hf.co/obj",
            "https://hf.co.evil.com/obj",
            "https://user:pass@us.aws.cdn.hf.co/obj",
            "https://us.aws.cdn.hf.co:8443/obj",
        ]:
            with self.subTest(blocked=blocked):
                with self.assertRaisesRegex(ValueError, "redirected outside"):
                    handler.redirect_request(req, None, 302, "Found", {}, blocked)

    def test_parse_file_manifest_rejects_tampering_or_missing_files(self) -> None:
        _, specs, manifest_sha = self._sample_manifest()
        parsed = parakeet.parse_file_manifest(json.dumps(specs), manifest_sha)
        self.assertEqual(len(parsed), 5)

        with self.assertRaisesRegex(ValueError, "pinned SHA-256"):
            parakeet.parse_file_manifest(json.dumps(specs), "0" * 64)

        missing_tokens = [s for s in specs if s["local"] != "tokens.txt"]
        missing_sha = parakeet.compute_manifest_sha256(
            [(s["local"], s["bytes"], s["sha256"]) for s in missing_tokens]
        )
        with self.assertRaisesRegex(ValueError, "missing required model files"):
            parakeet.parse_file_manifest(json.dumps(missing_tokens), missing_sha)

        traversal = list(specs)
        traversal[0] = dict(traversal[0], local="../evil.onnx")
        with self.assertRaisesRegex(ValueError, "Invalid model verification manifest"):
            parakeet.parse_file_manifest(json.dumps(traversal), manifest_sha)

    def test_download_model_files_verifies_every_file_and_writes_verified_marker(self) -> None:
        payloads, specs, manifest_sha = self._sample_manifest()
        requested_urls: list[str] = []
        accept_encodings: list[str | None] = []

        class _FakeOpener:
            def open(self, request, timeout=None):
                requested_urls.append(request.full_url)
                accept_encodings.append(request.get_header("Accept-encoding"))
                rel = request.full_url.split(ParakeetImmutableDownloadTests.V3_BASE + "/", 1)[1]
                data = payloads[rel]
                return _FakeResponse(data, content_length=len(data))

        orig_build_opener = urllib.request.build_opener
        urllib.request.build_opener = lambda *_handlers: _FakeOpener()
        messages: list[str] = []
        try:
            with tempfile.TemporaryDirectory() as tmp:
                target_dir = Path(tmp) / "model"
                parakeet.download_model_files(
                    self.V3_BASE,
                    target_dir,
                    specs,
                    manifest_sha,
                    lambda msg=None: messages.append(msg) if msg else None,
                )
                self.assertEqual((target_dir / ".verified").read_text(encoding="utf-8"), manifest_sha)
                for remote, expected in payloads.items():
                    self.assertEqual((target_dir / remote.split("/")[-1]).read_bytes(), expected)
        finally:
            urllib.request.build_opener = orig_build_opener

        self.assertEqual(len(requested_urls), 5)
        self.assertEqual(accept_encodings, ["identity"] * 5)
        self.assertTrue(any(m.startswith("Downloading model:") for m in messages))
        self.assertTrue(any("Verifying" in m for m in messages))

    def test_download_reports_source_changed_on_size_hash_or_404_and_network_on_truncation(self) -> None:
        payloads, specs, manifest_sha = self._sample_manifest()
        cases = [
            ("content_length_mismatch", lambda data: _FakeResponse(data + b"!", content_length=len(data) + 1), parakeet.SOURCE_CHANGED_MESSAGE),
            ("stream_exceeds_pinned_without_header", lambda data: _FakeResponse(data + b"!", content_length=None), parakeet.SOURCE_CHANGED_MESSAGE),
            ("sha256_mismatch_same_length", lambda data: _FakeResponse(bytes([data[0] ^ 0xFF]) + data[1:], content_length=len(data)), parakeet.SOURCE_CHANGED_MESSAGE),
            ("http_404_removed", None, parakeet.SOURCE_CHANGED_MESSAGE),
            ("interrupted_connection_truncation", lambda data: _FakeResponse(data[:-2], content_length=len(data)), "interrupted connection"),
        ]

        orig_build_opener = urllib.request.build_opener
        try:
            for name, make_resp, expected_pattern in cases:
                with self.subTest(case=name):
                    class _CaseOpener:
                        def open(self, request, timeout=None):
                            rel = request.full_url.split(ParakeetImmutableDownloadTests.V3_BASE + "/", 1)[1]
                            data = payloads[rel]
                            if rel == "encoder.int8.onnx":
                                if make_resp is None:
                                    raise urllib.error.HTTPError(
                                        request.full_url, 404, "Not Found", {}, io.BytesIO(b"")
                                    )
                                return make_resp(data)
                            return _FakeResponse(data, content_length=len(data))

                    urllib.request.build_opener = lambda *_handlers, _o=_CaseOpener(): _o
                    with tempfile.TemporaryDirectory() as tmp:
                        with self.assertRaises(ValueError) as ctx:
                            parakeet.download_model_files(
                                self.V3_BASE,
                                Path(tmp) / "model",
                                specs,
                                manifest_sha,
                                lambda _msg=None: None,
                            )
                        self.assertIn(expected_pattern, str(ctx.exception))
                        self.assertNotIn("exceeds the pinned length", str(ctx.exception))
        finally:
            urllib.request.build_opener = orig_build_opener


if __name__ == "__main__":
    unittest.main()
