from __future__ import annotations

import contextlib
import hashlib
import importlib.util
import io
import json
import math
from pathlib import Path
import random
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
sys.modules[SPEC.name] = parakeet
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


class ParakeetWordSeamTests(unittest.TestCase):
    @staticmethod
    def _ms_tone(amplitude: int, ms: int) -> bytes:
        sample_count = parakeet.RATE * ms // 1000
        return pcm_tone(amplitude, sample_count)

    @staticmethod
    def _stream_audio(raw_pcm: bytes, decode_fn) -> tuple[list[dict], list[bytes], list[bool]]:
        orig_worker = parakeet.worker
        orig_decode = parakeet.decode
        orig_stdin = sys.stdin
        frames = bytearray()
        for start in range(0, len(raw_pcm), parakeet.FRAME_BYTES):
            frames.extend(frame_bytes(raw_pcm[start:start + parakeet.FRAME_BYTES]))
        frames.extend(frame_bytes(b""))

        decoded_by_tag: dict[str, bytes] = {}
        committed_pcms: list[bytes] = []
        stdout = io.StringIO()

        def fake_decode(_rec, pcm, sample_rate=parakeet.RATE):
            raw = bytes(pcm)
            text = decode_fn(raw)
            decoded_by_tag[text] = raw
            return text

        parakeet.worker = lambda _model: FakeRecognizer()
        parakeet.decode = fake_decode
        sys.stdin = _FakeStdin(io.BytesIO(frames))
        try:
            with contextlib.redirect_stdout(stdout):
                parakeet.streaming(Path("unused"))
        finally:
            parakeet.worker = orig_worker
            parakeet.decode = orig_decode
            sys.stdin = orig_stdin

        lines = [json.loads(line) for line in stdout.getvalue().splitlines()]
        forced_flags: list[bool] = []
        for line in lines:
            c = line.get("committed", "")
            if c:
                # Match either verbatim tag or tag after forced-cut period stripping.
                if c in decoded_by_tag:
                    committed_pcms.append(decoded_by_tag[c])
                    forced_flags.append(False)
                elif (c + ".") in decoded_by_tag:
                    committed_pcms.append(decoded_by_tag[c + "."])
                    forced_flags.append(True)
                else:
                    raise AssertionError(f"unexpected committed tag: {c!r}")
        return lines, committed_pcms, forced_flags

    def test_soft_cut_lands_in_quiet_stretch_not_loud_and_preserves_every_sample(self) -> None:
        # 13.0 s of fluent speech bursts (2200) separated by 240 ms quiet gaps (40) — no >=700 ms pause.
        segments = [
            (2200, 2000), (40, 240),
            (2200, 2000), (40, 240),
            (2200, 2000), (40, 240),
            (2200, 2000), (40, 240),  # gap at 8.72 s .. 8.96 s
            (2200, 2000), (40, 240),
            (2200, 1800),
        ]
        raw_pcm = b"".join(self._ms_tone(amp, ms) for amp, ms in segments)
        counter = [0]

        def tag_decode(pcm: bytes) -> str:
            counter[0] += 1
            return f"piece{chr(ord('a') + (counter[0] % 26))}."

        _lines, committed_pcms, forced_flags = self._stream_audio(raw_pcm, tag_decode)
        self.assertGreaterEqual(len(committed_pcms), 2, "must split long fluent stream before 15 s")
        self.assertEqual(b"".join(committed_pcms), raw_pcm, "zero samples lost or doubled")
        self.assertTrue(forced_flags[0], "soft cut in ongoing speech is forced")
        self.assertFalse(forced_flags[-1], "final finish commit is not forced")

        # Every internal cut must land inside a quiet gap (RMS <= 100), never inside a 2200 loud word.
        rms_all = parakeet.step_rms_values(raw_pcm)
        offset = 0
        for chunk in committed_pcms[:-1]:
            offset += len(chunk)
            cut_step = offset // parakeet.STEP_BYTES
            self.assertLessEqual(
                rms_all[cut_step],
                100.0,
                f"cut at {offset / parakeet.BYTES_PER_SECOND:.2f}s landed in loud stretch (rms={rms_all[cut_step]:.1f})",
            )

    def test_relative_energy_detects_gaps_above_fixed_speech_rms_and_quiet_speakers(self) -> None:
        # Loud speech (3000) with noisy-room gaps (260 > fixed SPEECH_RMS=180): cut must land in the 260 gap.
        noisy_stream = (
            self._ms_tone(3000, 7600)
            + self._ms_tone(260, 260)   # quiet relative to 3000 (7.60 s .. 7.86 s)
            + self._ms_tone(3000, 3640) # total 11.50 s >= SOFT_WINDOW_BYTES (11 s)
        )
        cut = parakeet.find_segment_cut(noisy_stream)
        self.assertIsNotNone(cut)
        cut_bytes, forced = cut
        self.assertTrue(forced)
        cut_sec = cut_bytes / parakeet.BYTES_PER_SECOND
        self.assertTrue(7.60 <= cut_sec <= 7.86, f"expected cut inside noisy gap 7.60..7.86s, got {cut_sec:.2f}s")

        # Quiet speaker (320) followed by 1240 ms silence (15): long natural pause commits immediately.
        quiet_stream = self._ms_tone(320, 1200) + self._ms_tone(15, 1240)
        cut_q = parakeet.find_segment_cut(quiet_stream)
        self.assertEqual(cut_q, (len(quiet_stream), False))

    def test_unstressed_soft_clause_is_not_mistaken_for_natural_pause_or_dropped(self) -> None:
        # Loud opening (3000) + 200 ms true silence (10) + 1.5 s soft unstressed clause (140) + loud ending (2500).
        # The 140 RMS clause must NOT trigger a false natural_pause or be dropped.
        raw_pcm = (
            self._ms_tone(3000, 2000)
            + self._ms_tone(10, 200)
            + self._ms_tone(140, 1500)
            + self._ms_tone(2500, 2000)
        )
        counter = [0]

        def tag_decode(pcm: bytes) -> str:
            counter[0] += 1
            return f"soft{chr(ord('a') + (counter[0] % 26))}."

        _lines, committed_pcms, forced_flags = self._stream_audio(raw_pcm, tag_decode)
        self.assertEqual(len(committed_pcms), 1, f"soft unstressed clause must not cause mid-sentence cut: {len(committed_pcms)}")
        self.assertEqual(forced_flags, [False])
        self.assertEqual(b"".join(committed_pcms), raw_pcm)

    def test_mid_frame_natural_pause_commits_immediately_without_losing_resumed_speech(self) -> None:
        # 1.70 s speech + 1.24 s long pause (straddles 2.50 s frame boundary!) + 0.56 s resumed speech.
        raw_pcm = self._ms_tone(2000, 1700) + self._ms_tone(0, 1240) + self._ms_tone(2000, 560)
        counter = [0]

        def tag_decode(pcm: bytes) -> str:
            counter[0] += 1
            return f"utt{chr(ord('a') + (counter[0] % 26))}."

        lines, committed_pcms, forced_flags = self._stream_audio(raw_pcm, tag_decode)
        self.assertEqual(len(committed_pcms), 2, f"expected natural mid-frame split + finish, got {len(committed_pcms)}")
        self.assertEqual(forced_flags, [False, False], "natural pause must preserve sentence punctuation")
        self.assertEqual(b"".join(committed_pcms), raw_pcm, "no sample lost or duplicated across mid-frame pause")
        # Commit 1 must happen on frame 6 (at 3.0 s), before the final finish frame.
        commit_indices = [idx for idx, line in enumerate(lines) if line.get("committed")]
        self.assertEqual(commit_indices[0], 5, f"expected immediate commit on 6th 0.5s frame, got {commit_indices}")
        cut_sec = len(committed_pcms[0]) / parakeet.BYTES_PER_SECOND
        self.assertTrue(1.70 <= cut_sec <= 2.94, f"cut must fall inside 1.70..2.94s pause, got {cut_sec:.2f}s")

    def test_hard_limit_cuts_unbroken_speech_at_quietest_dip_and_bounds_memory(self) -> None:
        # 15.5 s unbroken speech (2500) with one narrow 180 ms dip (900 > soft_gap_rms) at 10.40..10.58 s.
        raw_pcm = (
            self._ms_tone(2500, 10400)
            + self._ms_tone(900, 180)
            + self._ms_tone(2500, 4920)
        )
        counter = [0]

        def tag_decode(pcm: bytes) -> str:
            counter[0] += 1
            return f"hard{chr(ord('a') + (counter[0] % 26))}."

        _lines, committed_pcms, forced_flags = self._stream_audio(raw_pcm, tag_decode)
        self.assertEqual(len(committed_pcms), 2)
        self.assertEqual(forced_flags, [True, False])
        self.assertEqual(b"".join(committed_pcms), raw_pcm)
        cut_sec = len(committed_pcms[0]) / parakeet.BYTES_PER_SECOND
        self.assertTrue(10.40 <= cut_sec <= 10.58, f"hard cut must pick 10.40..10.58s dip, got {cut_sec:.2f}s")
        for chunk in committed_pcms:
            self.assertLessEqual(len(chunk), parakeet.HARD_WINDOW_BYTES)

    def test_forced_cut_strips_invented_period_without_lowercasing_names(self) -> None:
        self.assertEqual(parakeet.strip_forced_cut_period("на телефоне и."), "на телефоне и")
        self.assertEqual(parakeet.strip_forced_cut_period("стираются при продолжении."), "стираются при продолжении")
        self.assertEqual(parakeet.strip_forced_cut_period("hello world."), "hello world")
        for kept in ["что случилось?", "стой!", "подожди...", "и т.д.", "e.g.", "пункт 3.", "Dr.", "А.", "J."]:
            with self.subTest(kept=kept):
                self.assertEqual(parakeet.strip_forced_cut_period(kept), kept)

        # Full streaming check: forced cut removes invented period on piece 1, never lower-cases proper names on piece 2.
        raw_pcm = self._ms_tone(2200, 7600) + self._ms_tone(40, 240) + self._ms_tone(2200, 3660)
        orig_worker = parakeet.worker
        orig_decode = parakeet.decode
        orig_stdin = sys.stdin
        frames = bytearray()
        for start in range(0, len(raw_pcm), parakeet.FRAME_BYTES):
            frames.extend(frame_bytes(raw_pcm[start:start + parakeet.FRAME_BYTES]))
        frames.extend(frame_bytes(b""))
        stdout = io.StringIO()
        parakeet.worker = lambda _model: FakeRecognizer()
        parakeet.decode = lambda _rec, pcm, sample_rate=parakeet.RATE: (
            "на телефоне и." if len(pcm) > parakeet.BYTES_PER_SECOND * 6 else "Москва и Domios."
        )
        sys.stdin = _FakeStdin(io.BytesIO(frames))
        try:
            with contextlib.redirect_stdout(stdout):
                parakeet.streaming(Path("unused"))
        finally:
            parakeet.worker = orig_worker
            parakeet.decode = orig_decode
            sys.stdin = orig_stdin

        committed = [json.loads(ln)["committed"] for ln in stdout.getvalue().splitlines() if json.loads(ln)["committed"]]
        self.assertEqual(committed, ["на телефоне и", "Москва и Domios."])

    def test_quiet_speaker_below_fixed_speech_rms_is_kept_with_lead_in(self) -> None:
        # 1.0 s quiet room floor (2) + 3.0 s very quiet modulated speech (alternating 35 and 3, well below 180).
        lead_silence = self._ms_tone(2, 1000)
        quiet_speech = b"".join(self._ms_tone(35, 160) + self._ms_tone(3, 80) for _ in range(12))
        raw_pcm = lead_silence + quiet_speech
        counter = [0]

        def tag_decode(pcm: bytes) -> str:
            counter[0] += 1
            return f"quiet{chr(ord('a') + (counter[0] % 26))}."

        _lines, committed_pcms, _forced = self._stream_audio(raw_pcm, tag_decode)
        self.assertEqual(len(committed_pcms), 1, "quiet speaker must be captured and decoded intact")
        # Committed audio must include the entire quiet_speech plus up to LEAD_IN_BYTES (300 ms) of lead-in.
        self.assertTrue(committed_pcms[0].endswith(quiet_speech), "quiet speech must not lose any syllables")
        self.assertGreater(len(committed_pcms[0]), len(quiet_speech), "must retain pre-speech lead-in")
        self.assertLessEqual(len(committed_pcms[0]), len(quiet_speech) + parakeet.LEAD_IN_BYTES)

    def test_silence_room_noise_and_fan_noise_60s_produce_zero_text(self) -> None:
        n_samples = parakeet.RATE * 60
        digital_silence = b"\x00" * (n_samples * 2)

        rng = random.Random(42)
        room_vals = [max(-32768, min(32767, int(rng.gauss(0.0, 100.0)))) for _ in range(n_samples)]
        room_noise = struct.pack(f"<{n_samples}h", *room_vals)

        # Stationary low-pass filtered fan noise (~260 RMS) + 120 Hz motor hum.
        rng2 = random.Random(99)
        fan_vals = []
        state = 0.0
        for i in range(n_samples):
            state = 0.80 * state + 0.20 * rng2.gauss(0.0, 750.0)
            hum = 70.0 * math.sin(2.0 * math.pi * 120.0 * i / parakeet.RATE)
            fan_vals.append(max(-32768, min(32767, int(state + hum))))
        fan_noise = struct.pack(f"<{n_samples}h", *fan_vals)

        for name, raw_pcm in [("digital_silence", digital_silence), ("room_noise", room_noise), ("fan_noise", fan_noise)]:
            with self.subTest(noise=name):
                orig_worker = parakeet.worker
                orig_decode = parakeet.decode
                orig_stdin = sys.stdin
                frames = bytearray()
                for start in range(0, len(raw_pcm), parakeet.FRAME_BYTES):
                    frames.extend(frame_bytes(raw_pcm[start:start + parakeet.FRAME_BYTES]))
                frames.extend(frame_bytes(b""))
                parakeet.worker = lambda _model: FakeRecognizer()
                parakeet.decode = lambda *_args, **_kwargs: self.fail(f"{name} must never invoke decode")
                sys.stdin = _FakeStdin(io.BytesIO(frames))
                stdout = io.StringIO()
                try:
                    with contextlib.redirect_stdout(stdout):
                        parakeet.streaming(Path("unused"))
                finally:
                    parakeet.worker = orig_worker
                    parakeet.decode = orig_decode
                    sys.stdin = orig_stdin
                lines = [json.loads(line) for line in stdout.getvalue().splitlines()]
                self.assertTrue(all(ln["committed"] == "" and ln["provisional"] == "" for ln in lines))

    def test_finish_keeps_quiet_tail_after_mid_session_commit_and_decode_retries_empty_with_pad(self) -> None:
        # 1. Loud speech (8.0 s) + 240 ms gap + 2.88 s quiet spoken tail (modulated 120 / 6,
        # below fixed SPEECH_RMS=180 and below 2200 * 0.10). Soft cut at 8.12 s leaves ONLY the
        # quiet tail in the window; it must stay active and be decoded intact at finish.
        quiet_tail = b"".join(self._ms_tone(120, 160) + self._ms_tone(6, 80) for _ in range(12))
        raw_pcm = (
            self._ms_tone(2200, 8000)
            + self._ms_tone(10, 240)
            + quiet_tail
        )
        counter = [0]

        def tag_decode(_pcm: bytes) -> str:
            counter[0] += 1
            return f"tail{chr(ord('a') + (counter[0] % 26))}."

        _lines, committed_pcms, forced_flags = self._stream_audio(raw_pcm, tag_decode)
        self.assertEqual(len(committed_pcms), 2)
        self.assertEqual(forced_flags, [True, False])
        self.assertEqual(b"".join(committed_pcms), raw_pcm)
        self.assertTrue(committed_pcms[-1].endswith(quiet_tail))
        # Ensure the second piece is purely the quiet tail (plus half of the 240 ms quiet gap), no loud audio.
        self.assertLessEqual(max(parakeet.step_rms_values(committed_pcms[-1])), 130.0)

        # 2. If the recognizer returns empty on an unpadded >=0.5 s speech chunk, decode_raw retries
        # once with 0.5 s leading and trailing silence padding and returns the recovered transcript.
        class _RetryRecognizer:
            def __init__(self) -> None:
                self.streams: list[FakeStream] = []

            def create_stream(self) -> FakeStream:
                text = "" if len(self.streams) == 0 else "be considered a medical necessity."
                stream = FakeStream(text)
                self.streams.append(stream)
                return stream

            def decode_stream(self, stream: FakeStream) -> None:
                assert stream in self.streams

        rec = _RetryRecognizer()
        chunk = self._ms_tone(1200, 1000)
        recovered = parakeet.decode_raw(rec, chunk)
        self.assertEqual(recovered, "be considered a medical necessity.")
        self.assertEqual(len(rec.streams), 2)
        self.assertEqual(rec.streams[0].received_len, parakeet.RATE)
        self.assertEqual(rec.streams[1].received_len, parakeet.RATE * 2)

    def test_post_speech_mic_click_and_room_noise_3s_10s_emit_zero_extra_words(self) -> None:
        # 1. Real speech followed by natural pause commit and a short 60 ms post-sentence click
        #    (like ru_ru id=1549: 3 steps at 45 RMS over 9 RMS floor): rejected by length, not loudness.
        lead = self._ms_tone(9, 500)
        speech = b"".join(self._ms_tone(800, 200) + self._ms_tone(120, 100) for _ in range(30))
        pause = self._ms_tone(9, 1300)
        click_tail = self._ms_tone(9, 200) + self._ms_tone(45, 60) + self._ms_tone(9, 280)
        raw_click = lead + speech + pause + click_tail

        decoded_count = [0]

        def count_decode(_pcm: bytes) -> str:
            decoded_count[0] += 1
            return f"sent{chr(ord('a') + (decoded_count[0] % 26))}."

        _lines, committed_pcms, _forced = self._stream_audio(raw_click, count_decode)
        self.assertEqual(len(committed_pcms), 1, "post-sentence 60 ms mic click must not create a second commit")

        # 2. Trailing stationary room noise after a soft-window utterance (like ru_ru id=1595) must
        #    not leave an orphan breath tail decoded as an extra piece at finish.
        rng_breath = random.Random(1595)
        tail_n = parakeet.RATE * 78 // 100
        breath_tail = struct.pack(
            f"<{tail_n}h",
            *(max(-32768, min(32767, int(rng_breath.gauss(0.0, 50.0)))) for _ in range(tail_n)),
        )
        raw_breath = self._ms_tone(2000, 10560) + breath_tail
        _ln_b, commits_b, _fl_b = self._stream_audio(raw_breath, count_decode)
        self.assertEqual(len(commits_b), 1, "trailing stationary room noise must not spawn a second finish commit")

        # 3. Real speech followed by 3 s and 10 s of stationary room noise (~100 RMS), both when
        #    room noise was already present at t=0 and when speech started from digital silence.
        rng = random.Random(77)
        for trailing_secs in (3, 10):
            for has_leading_noise in (True, False):
                with self.subTest(trailing_secs=trailing_secs, leading_noise=has_leading_noise):
                    n_noise = parakeet.RATE * trailing_secs
                    noise_vals = [max(-32768, min(32767, int(rng.gauss(0.0, 100.0)))) for _ in range(n_noise)]
                    trailing_noise = struct.pack(f"<{n_noise}h", *noise_vals)
                    lead_noise = trailing_noise[:parakeet.FRAME_BYTES] if has_leading_noise else b""
                    gap_amp = 150 if has_leading_noise else 0
                    uttered = b"".join(self._ms_tone(1500, 180) + self._ms_tone(gap_amp, 70) for _ in range(12))
                    raw = lead_noise + uttered + trailing_noise

                    calls = [0]

                    def speech_only_decode(_pcm: bytes) -> str:
                        calls[0] += 1
                        return f"utt{chr(ord('a') + (calls[0] % 26))}."

                    _ln, commits, _fl = self._stream_audio(raw, speech_only_decode)
                    self.assertEqual(
                        len(commits),
                        1,
                        f"speech + {trailing_secs}s room noise must commit only the speech (got {len(commits)} commits)",
                    )

    def test_loud_pause_quiet_and_quiet_pause_loud_pause_quiet_keep_every_sentence(self) -> None:
        # P1: earlier loudness must NEVER gate out a later quieter sentence after a complete pause commit.
        loud = b"".join(self._ms_tone(2200, 200) + self._ms_tone(200, 100) for _ in range(10))  # 3.0 s
        pause_2s = self._ms_tone(10, 2000)
        quiet = b"".join(self._ms_tone(120, 160) + self._ms_tone(6, 80) for _ in range(10))  # 2.4 s
        # Also test a short quiet last word ("Да." / "Yes.", 200 ms modulated at 55 RMS over 8 floor).
        short_quiet_word = self._ms_tone(8, 200) + self._ms_tone(55, 200) + self._ms_tone(8, 200)

        rng = random.Random(101)
        room_2s = struct.pack(
            f"<{parakeet.RATE * 2}h",
            *(max(-32768, min(32767, int(rng.gauss(0.0, 100.0)))) for _ in range(parakeet.RATE * 2)),
        )

        cases = [
            ("loud_pause_quiet", loud + pause_2s + quiet, 2, quiet),
            ("loud_room2s_quiet", loud + room_2s + quiet, 2, quiet),
            ("quiet_pause_loud_pause_quiet", quiet + pause_2s + loud + pause_2s + quiet, 3, quiet),
            ("loud_pause_short_quiet_word", loud + pause_2s + short_quiet_word, 2, short_quiet_word),
        ]
        for name, raw_pcm, expected_commits, expected_tail in cases:
            with self.subTest(case=name):
                counter = [0]

                def tag_decode(_pcm: bytes) -> str:
                    counter[0] += 1
                    return f"seq{chr(ord('a') + (counter[0] % 26))}."

                _lines, committed_pcms, _forced = self._stream_audio(raw_pcm, tag_decode)
                self.assertEqual(
                    len(committed_pcms),
                    expected_commits,
                    f"{name}: expected {expected_commits} commits, got {len(committed_pcms)}",
                )
                self.assertTrue(
                    committed_pcms[-1].endswith(expected_tail),
                    f"{name}: final quiet utterance must arrive intact",
                )

    def test_soft_cut_keeps_period_on_sentence_pause_and_strips_unk_tokens(self) -> None:
        # Sentence-boundary pause (500 ms >= 400 ms) at a soft cut keeps its recognized full stop.
        raw_pcm = self._ms_tone(2200, 7600) + self._ms_tone(10, 500) + self._ms_tone(2200, 3400)
        cut = parakeet.find_segment_cut(raw_pcm)
        self.assertIsNotNone(cut)
        _cut_bytes, forced = cut
        self.assertFalse(forced, "sentence-length pause (500 ms) at soft cut should preserve full stop")

        # Raw <unk> tokens from the model must never reach user text.
        rec = FakeRecognizer("Авиакатастрофы<unk> обычное явление")
        self.assertEqual(parakeet.decode_raw(rec, self._ms_tone(1200, 1000)), "Авиакатастрофы обычное явление")

    def test_utf8_json_output_and_oversized_dictionary_expansion_never_truncate_committed(self) -> None:
        # P2: 11x 128 Cyrillic chars (~2,816 UTF-8 bytes) fits in one UTF-8 JSON line with replacements;
        # 40x 128 Cyrillic chars (>10 KB UTF-8 with replacements) falls back to the plain recognized text
        # for that piece so every spoken word arrives in 1 line per request with zero truncation.
        cyril_128 = "Абвгдежзийклмнопрстуфхцчшщъыьэюя" * 4  # 128 Cyrillic chars = 256 UTF-8 bytes
        self.assertEqual(len(cyril_128), 128)
        rules = (("к", cyril_128),)

        class _BinaryStdout:
            def __init__(self, buf: io.BytesIO) -> None:
                self.buffer = buf

        def run_binary(raw_pcm: bytes, decode_fn) -> list[bytes]:
            orig_worker = parakeet.worker
            orig_decode = parakeet.decode
            orig_stdin = sys.stdin
            orig_stdout = sys.stdout
            frames = bytearray()
            for start in range(0, len(raw_pcm), parakeet.FRAME_BYTES):
                frames.extend(frame_bytes(raw_pcm[start:start + parakeet.FRAME_BYTES]))
            frames.extend(frame_bytes(b""))
            bin_out = io.BytesIO()
            parakeet.worker = lambda _model: FakeRecognizer()
            parakeet.decode = decode_fn
            sys.stdin = _FakeStdin(io.BytesIO(frames))
            sys.stdout = _BinaryStdout(bin_out)
            try:
                parakeet.streaming(Path("unused"), rules)
            finally:
                parakeet.worker = orig_worker
                parakeet.decode = orig_decode
                sys.stdin = orig_stdin
                sys.stdout = orig_stdout
            raw_lines = bin_out.getvalue().splitlines(keepends=True)
            expected_frames = (len(raw_pcm) + parakeet.FRAME_BYTES - 1) // parakeet.FRAME_BYTES + 1
            self.assertEqual(len(raw_lines), expected_frames, "must emit exactly 1 line per frame")
            for raw_ln in raw_lines:
                self.assertLessEqual(len(raw_ln), 8192)
                self.assertNotIn(b"\\u04", raw_ln, "must emit raw UTF-8, not \\uXXXX ASCII escapes")
            return raw_lines

        # Case 1: 11x 128 Cyrillic expansion at finish fits in one UTF-8 line WITH dictionary applied.
        raw_11 = " ".join(["к"] * 11)
        expected_11 = " ".join([cyril_128] * 11)
        lines_11 = run_binary(
            pcm_tone(1000, parakeet.FRAME_BYTES // 2),
            lambda _rec, _pcm, sample_rate=parakeet.RATE: raw_11,
        )
        self.assertEqual(json.loads(lines_11[-1].decode("utf-8"))["committed"], expected_11)

        # Case 2a: 40x 128 Cyrillic expansion at a pause commit (also checks preview provisional fallback).
        raw_40 = " ".join(["к"] * 40)
        pause_pcm = self._ms_tone(2000, 1500) + self._ms_tone(0, 1500)
        lines_pause = run_binary(pause_pcm, lambda _rec, _pcm, sample_rate=parakeet.RATE: raw_40)
        parsed_pause = [json.loads(ln.decode("utf-8")) for ln in lines_pause]
        self.assertIn(raw_40, [p["provisional"] for p in parsed_pause], "provisional falls back to plain words")
        self.assertEqual([p["committed"] for p in parsed_pause if p["committed"]], [raw_40])

        # Case 2b: 40x 128 Cyrillic expansion at finish.
        lines_finish = run_binary(
            pcm_tone(1000, parakeet.FRAME_BYTES // 2),
            lambda _rec, _pcm, sample_rate=parakeet.RATE: raw_40,
        )
        self.assertEqual(json.loads(lines_finish[-1].decode("utf-8"))["committed"], raw_40)

        # Case 2c: 40x 128 Cyrillic expansion at finish directly after a mid-frame pause commit.
        # Frame 6 (t=3.00 s) commits piece 1 via mid-frame pause (1.70 s speech + 1.20 s pause + 0.10 s resumed),
        # leaving 140 ms (5 voiced steps) that commits on the very next frame (finish).
        raw_40_a = "раз " + raw_40
        raw_40_b = "два " + raw_40
        back_to_back_pcm = self._ms_tone(2000, 1700) + self._ms_tone(0, 1200) + self._ms_tone(2000, 100)
        lines_b2b = run_binary(
            back_to_back_pcm,
            lambda _rec, pcm, sample_rate=parakeet.RATE: raw_40_a if len(pcm) > parakeet.BYTES_PER_SECOND else raw_40_b,
        )
        parsed_b2b = [json.loads(ln.decode("utf-8")) for ln in lines_b2b]
        commits_b2b = [p["committed"] for p in parsed_b2b if p["committed"]]
        self.assertEqual(commits_b2b, [raw_40_a, raw_40_b])
        self.assertEqual(parsed_b2b[-2]["committed"], raw_40_a)
        self.assertEqual(parsed_b2b[-1]["committed"], raw_40_b)

    def test_preview_cadence_backs_off_for_long_windows_and_slow_cpus(self) -> None:
        bps = parakeet.BYTES_PER_SECOND
        self.assertEqual(parakeet.preview_interval_bytes(bps * 4, 0.1), bps * 1)
        self.assertEqual(parakeet.preview_interval_bytes(bps * 8, 0.1), bps * 2)
        self.assertEqual(parakeet.preview_interval_bytes(bps * 12, 0.1), bps * 3)
        self.assertEqual(parakeet.preview_interval_bytes(bps * 4, 1.2), bps * 3)
        self.assertEqual(parakeet.preview_interval_bytes(bps * 12, 2.5), bps * 4)

    def test_admission_probe_and_worker_rotation_preserve_all_audio(self) -> None:
        # Host admission probe sends 320 zero bytes (10 ms) and expects empty reply without invoking decode.
        orig_worker = parakeet.worker
        orig_decode = parakeet.decode
        orig_stdin = sys.stdin
        parakeet.worker = lambda _model: FakeRecognizer()
        parakeet.decode = lambda *_args, **_kwargs: self.fail("admission probe silence must not decode")
        sys.stdin = _FakeStdin(io.BytesIO(frame_bytes(b"\x00" * 320) + frame_bytes(b"")))
        stdout = io.StringIO()
        try:
            with contextlib.redirect_stdout(stdout):
                parakeet.streaming(Path("unused"))
        finally:
            parakeet.worker = orig_worker
            parakeet.decode = orig_decode
            sys.stdin = orig_stdin
        self.assertEqual(
            [json.loads(line) for line in stdout.getvalue().splitlines()],
            [{"committed": "", "provisional": ""}, {"committed": "", "provisional": ""}],
        )

        # Simulated worker rotation mid-stream: finish worker 1 at 4.5 s, continue on worker 2 with remaining 4.5 s.
        full_pcm = self._ms_tone(2000, 9000)
        half = len(full_pcm) // 2
        counter = [0]

        def tag_decode(_pcm: bytes) -> str:
            counter[0] += 1
            return f"rot{chr(ord('a') + (counter[0] % 26))}."

        _, pcms1, _ = self._stream_audio(full_pcm[:half], tag_decode)
        _, pcms2, _ = self._stream_audio(full_pcm[half:], tag_decode)
        self.assertEqual(b"".join(pcms1 + pcms2), full_pcm)


if __name__ == "__main__":
    unittest.main()
