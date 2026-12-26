from __future__ import annotations

import array
import contextlib
import hashlib
import json
import math
import os
from pathlib import Path
import platform
import re
import shutil
import struct
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import venv
import wave

RATE = 16000
BYTES_PER_SAMPLE = 2
BYTES_PER_SECOND = RATE * BYTES_PER_SAMPLE
STEP_MS = 20
STEP_SAMPLES = RATE * STEP_MS // 1000
STEP_BYTES = STEP_SAMPLES * BYTES_PER_SAMPLE
MIN_TEST_RATE = 8000
MAX_TEST_RATE = 48000
FRAME_BYTES = RATE
MIN_BYTES = BYTES_PER_SECOND
LEAD_IN_BYTES = STEP_BYTES * 15
SOFT_WINDOW_BYTES = BYTES_PER_SECOND * 11
HARD_WINDOW_BYTES = BYTES_PER_SECOND * 15
WINDOW_BYTES = HARD_WINDOW_BYTES
MIN_SOFT_COMMIT_BYTES = BYTES_PER_SECOND * 6
MIN_HARD_COMMIT_BYTES = BYTES_PER_SECOND * 8
KEEP_TAIL_BYTES = STEP_BYTES * 15
MIN_PAUSE_COMMIT_BYTES = BYTES_PER_SECOND * 8
MEDIUM_PAUSE_STEPS = 35
LONG_PAUSE_STEPS = 60
SENTENCE_PAUSE_STEPS = 20
NATURAL_PAUSE_STEPS = MEDIUM_PAUSE_STEPS
PAUSE_LEAD_IN_STEPS = 2
SOFT_GAP_STEPS = 10
HARD_GAP_STEPS = 8
SOFT_LOOKBACK_STEPS = 225
MIN_VOICED_STEPS = 5
MAX_JSON_BYTES = 7800
FILE_CHUNK_SECONDS = 30
MAX_FILE_SECONDS = 30 * 60
SPEECH_RMS = 180
ABSOLUTE_FLOOR_RMS = 8.0
LOUD_SPEECH_RMS = 600.0
MAX_DECODE_GAIN = 32.0
SPEECH_SLICE_SAMPLES = RATE // 10
MAX_DICTIONARY_RULES = 200
MAX_RULE_CHARS = 128
_KEEP_PERIOD_ABBREVS = frozenset({
    "mr", "mrs", "ms", "dr", "prof", "sr", "jr", "st", "vs", "etc", "fig", "no", "inc", "ltd",
    "г", "д", "кв", "ул", "пр", "стр", "рис", "см", "ср", "им", "др", "проф", "акад", "тел",
    "тыс", "млн", "млрд",
})
FILES = {"encoder.int8.onnx", "decoder.int8.onnx", "joiner.int8.onnx", "tokens.txt"}
CHUNK_BYTES = 256 * 1024
MIN_FREE_DISK_BYTES = 1_500_000_000
MAX_MODEL_BYTES = 825 * 1024 * 1024
SOURCE_HOST = "huggingface.co"
SOURCE_BASE_RE = re.compile(
    r"^/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0\.6b-v[23]-int8/resolve/[0-9a-f]{40}$"
)
SHA256_RE = re.compile(r"^[0-9a-f]{64}$")
ALLOWED_REMOTE_RE = re.compile(
    r"^(?:encoder\.int8\.onnx|decoder\.int8\.onnx|joiner\.int8\.onnx|tokens\.txt|test_wavs/(?:en|0)\.wav)$"
)
ALLOWED_LOCAL_RE = re.compile(
    r"^(?:encoder\.int8\.onnx|decoder\.int8\.onnx|joiner\.int8\.onnx|tokens\.txt|(?:en|0)\.wav)$"
)
SOURCE_CHANGED_MESSAGE = (
    "The upstream model source has changed and no longer matches the pinned verification data. "
    "Dictation installation will work again after updating the Transcriber plugin."
)


class Cancelled(Exception):
    pass


class NeedsConvert(Exception):
    pass


def is_allowed_download_host(hostname):
    if not hostname:
        return False
    host = hostname.lower().rstrip(".")
    return (
        host == "huggingface.co"
        or host.endswith(".huggingface.co")
        or host == "hf.co"
        or host.endswith(".hf.co")
    )


class OwnerRedirects(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        dest = urllib.parse.urlsplit(newurl)
        if (
            dest.scheme != "https"
            or not is_allowed_download_host(dest.hostname)
            or dest.port not in (None, 443)
            or dest.username
            or dest.password
        ):
            raise ValueError("The model download redirected outside the supported model hosts.")
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def python_supported():
    machine = platform.machine().lower()
    return (sys.version_info[:2] == (3, 12) and sys.maxsize > 2**32
            and (sys.platform != "win32" and machine in {"aarch64", "arm64", "amd64", "x86_64"}
                 or sys.platform == "win32" and machine in {"amd64", "x86_64"})
            and sys.platform in {"win32", "darwin", "linux"})


def worker(model):
    os.environ.setdefault("OMP_NUM_THREADS", "4")
    import sherpa_onnx
    return sherpa_onnx.OfflineRecognizer.from_transducer(
        encoder=str(model / "encoder.int8.onnx"),
        decoder=str(model / "decoder.int8.onnx"),
        joiner=str(model / "joiner.int8.onnx"),
        tokens=str(model / "tokens.txt"),
        sample_rate=RATE, model_type="nemo_transducer", num_threads=min(4, os.cpu_count() or 1),
        provider="cpu",
    )


def samples(pcm):
    values = array.array("h")
    values.frombytes(pcm)
    if sys.byteorder == "big":
        values.byteswap()
    return values


def heard(pcm):
    values = samples(pcm)
    if not values:
        return False
    threshold = SPEECH_RMS * SPEECH_RMS
    step = min(len(values), SPEECH_SLICE_SAMPLES)
    for start in range(0, len(values), step):
        chunk = values[start:start + step]
        if sum(value * value for value in chunk) >= len(chunk) * threshold:
            return True
    return False


def _clean_decoded_text(text):
    if "<unk>" in text:
        text = text.replace("<unk>", " ")
    return re.sub(r"\s+", " ", text).strip()


def decode_raw(recognizer, pcm, sample_rate=RATE):
    waveform = samples(pcm)
    if not waveform:
        return ""
    peak = max(abs(min(waveform)), abs(max(waveform)))
    if peak == 0:
        return ""
    gain = min(MAX_DECODE_GAIN, max(1.0, 9000 / peak)) / 32768
    scaled = [value * gain for value in waveform]
    stream = recognizer.create_stream()
    stream.accept_waveform(sample_rate, scaled)
    recognizer.decode_stream(stream)
    text = _clean_decoded_text(stream.result.text)
    if not text and len(scaled) >= sample_rate // 2:
        pad = [0.0] * (sample_rate // 2)
        stream = recognizer.create_stream()
        stream.accept_waveform(sample_rate, pad + scaled + pad)
        recognizer.decode_stream(stream)
        text = _clean_decoded_text(stream.result.text)
    return text


def decode(recognizer, pcm, sample_rate=RATE):
    return decode_raw(recognizer, pcm, sample_rate=sample_rate)[:768]


def _json_line_bytes(committed, provisional):
    return (
        json.dumps({"committed": committed, "provisional": provisional}, ensure_ascii=False) + "\n"
    ).encode("utf-8")


def _write_json_line(payload):
    raw = (json.dumps(payload, ensure_ascii=False) + "\n").encode("utf-8")
    buf = getattr(sys.stdout, "buffer", None)
    if buf is not None:
        buf.write(raw)
        buf.flush()
    else:
        sys.stdout.write(raw.decode("utf-8"))
        sys.stdout.flush()


def split_committed_chunks(text, max_json_bytes=MAX_JSON_BYTES):
    if not text:
        return []
    if len(_json_line_bytes(text, "")) <= max_json_bytes:
        return [text]
    chunks = []
    remaining = text.strip()
    while remaining:
        if len(_json_line_bytes(remaining, "")) <= max_json_bytes:
            chunks.append(remaining)
            break
        lo, hi = 1, len(remaining)
        while lo < hi:
            mid = (lo + hi + 1) // 2
            if len(_json_line_bytes(remaining[:mid], "")) <= max_json_bytes:
                lo = mid
            else:
                hi = mid - 1
        split_at = lo
        space_at = remaining.rfind(" ", 1, split_at)
        if space_at > 0:
            split_at = space_at
        chunk = remaining[:split_at].rstrip()
        if not chunk:
            chunk = remaining[:lo]
            split_at = lo
        chunks.append(chunk)
        remaining = remaining[split_at:].lstrip()
    return chunks


def result(committed="", provisional=""):
    if provisional and len(_json_line_bytes(committed, provisional)) > MAX_JSON_BYTES:
        provisional = ""
    chunks = split_committed_chunks(committed) if committed else [""]
    for idx, chunk in enumerate(chunks):
        _write_json_line(
            {"committed": chunk, "provisional": provisional if idx == len(chunks) - 1 else ""}
        )


def step_rms_values(pcm):
    values = samples(pcm)
    count = len(values) // STEP_SAMPLES
    out = []
    for i in range(count):
        start = i * STEP_SAMPLES
        chunk = values[start:start + STEP_SAMPLES]
        out.append(math.sqrt(sum(v * v for v in chunk) / STEP_SAMPLES))
    return out


def speech_reference_rms(rms_steps, noise_floor=0.0):
    min_active = max(ABSOLUTE_FLOOR_RMS, noise_floor * 2.0, noise_floor + 8.0)
    active = sorted(r for r in rms_steps if r >= min_active)
    if not active:
        active = sorted(rms_steps)
    if not active:
        return ABSOLUTE_FLOOR_RMS
    return active[int((len(active) - 1) * 0.75)]


def adaptive_thresholds(rms_steps, speech_ref, session_floor=None):
    ordered = sorted(rms_steps)
    win_floor = ordered[max(0, int((len(ordered) - 1) * 0.02))] if ordered else 0.0
    floor = win_floor if session_floor is None else max(win_floor, session_floor)
    pause_rms = max(
        ABSOLUTE_FLOOR_RMS,
        min(speech_ref * 0.10, max(speech_ref * 0.04, floor * 2.2 + 6.0, floor + 10.0)),
    )
    soft_gap_rms = max(
        ABSOLUTE_FLOOR_RMS * 1.25,
        min(speech_ref * 0.14, max(speech_ref * 0.07, floor * 2.8 + 10.0, floor + 16.0)),
    )
    if session_floor is not None and session_floor > 0.0:
        pause_rms = max(pause_rms, min(speech_ref * 0.30, session_floor * 1.6 + 6.0))
        soft_gap_rms = max(soft_gap_rms, min(speech_ref * 0.35, session_floor * 1.9 + 10.0))
    return pause_rms, soft_gap_rms


class NoiseTracker:
    """Adaptive background-noise tracker for gain-independent speech detection."""

    def __init__(self):
        self.floor = None
        self._flat_run = 0

    def analyze_frame(self, pcm, window_active=False):
        rms = step_rms_values(pcm)
        if not rms:
            vals = samples(pcm)
            if not vals:
                return False
            frame_rms = math.sqrt(sum(v * v for v in vals) / len(vals))
            if frame_rms < ABSOLUTE_FLOOR_RMS:
                self._flat_run = 0
                self.floor = frame_rms if self.floor is None else min(self.floor, frame_rms)
                return False
            if self.floor is None:
                if frame_rms < LOUD_SPEECH_RMS:
                    self.floor = frame_rms
                    return False
                self.floor = 0.0
                return True
            thresh = max(ABSOLUTE_FLOOR_RMS, self.floor * 2.2, self.floor + 10.0)
            return frame_rms >= thresh

        ordered = sorted(rms)
        n = len(ordered)
        p10 = ordered[max(0, int((n - 1) * 0.10))]
        p20 = ordered[max(0, int((n - 1) * 0.20))]
        p90 = ordered[min(n - 1, int((n - 1) * 0.90))]
        peak_step = ordered[-1]

        if peak_step < ABSOLUTE_FLOOR_RMS:
            self._flat_run = 0
            self.floor = p20 if self.floor is None else min(self.floor, p20)
            return False

        # Ignore leading digital-zero padding when estimating flatness or initial floor.
        nonzero = [r for r in ordered if r > 0.0]
        if p10 == 0.0 and len(nonzero) >= 5:
            nz_p10 = nonzero[max(0, int((len(nonzero) - 1) * 0.10))]
            nz_p20 = nonzero[max(0, int((len(nonzero) - 1) * 0.20))]
            nz_p90 = nonzero[min(len(nonzero) - 1, int((len(nonzero) - 1) * 0.90))]
            is_flat = (nz_p90 / nz_p10) < 2.0 and (peak_step / max(nz_p10, 1.0)) < 2.4
            floor_sample = nz_p20
        else:
            is_flat = p10 > 0.0 and (p90 / p10) < 1.65 and (peak_step / max(p10, 1.0)) < 2.1
            floor_sample = p20

        if self.floor is None:
            if is_flat and peak_step < LOUD_SPEECH_RMS:
                self.floor = floor_sample
                self._flat_run = 1
                return False
            self.floor = 0.0 if (is_flat and peak_step >= LOUD_SPEECH_RMS) else min(p10, floor_sample)
            self._flat_run = 0
            return True

        # If ambient floor drops sharply (e.g. quiet speech after louder room noise), lower floor
        # immediately before thresholding so quiet utterances are never missed.
        if not is_flat and p10 < self.floor * 0.5:
            self.floor = p10

        speech_thresh = max(ABSOLUTE_FLOOR_RMS, self.floor * 2.2, self.floor + 10.0)
        is_speech = peak_step >= speech_thresh and (
            not is_flat or peak_step >= max(LOUD_SPEECH_RMS, self.floor * 2.8)
        )

        if is_speech:
            self._flat_run = 0
            if p10 < self.floor:
                self.floor = 0.7 * self.floor + 0.3 * p10
            return True

        if is_flat:
            self._flat_run += 1
            if not window_active:
                if self.floor < ABSOLUTE_FLOOR_RMS or floor_sample < self.floor * 0.5:
                    self.floor = floor_sample
                else:
                    self.floor = 0.85 * self.floor + 0.15 * floor_sample
            elif self._flat_run >= 4 and peak_step < LOUD_SPEECH_RMS:
                self.floor = max(self.floor, floor_sample)
        else:
            self._flat_run = 0
            if not window_active:
                if p10 < self.floor:
                    self.floor = 0.7 * self.floor + 0.3 * p10
                elif p20 < self.floor * 1.5:
                    self.floor = 0.92 * self.floor + 0.08 * p20
        return False

    def is_only_background_noise(self, pcm):
        rms = step_rms_values(pcm)
        if not rms:
            vals = samples(pcm)
            if not vals:
                return True
            frame_rms = math.sqrt(sum(v * v for v in vals) / len(vals))
            floor = self.floor or 0.0
            return frame_rms < max(ABSOLUTE_FLOOR_RMS, floor * 2.2, floor + 10.0)
        ordered = sorted(rms)
        n = len(ordered)
        p10 = ordered[max(0, int((n - 1) * 0.10))]
        p90 = ordered[min(n - 1, int((n - 1) * 0.90))]
        peak_step = ordered[-1]
        if peak_step < ABSOLUTE_FLOOR_RMS:
            return True
        # Stationary unmodulated room/fan/breath noise (not loud speech).
        if p10 > 0.0 and (p90 / p10) < 2.2 and (peak_step / p10) < 2.6 and peak_step < LOUD_SPEECH_RMS:
            return True
        floor = self.floor if self.floor is not None else p10
        thresh = max(ABSOLUTE_FLOOR_RMS, floor * 2.2, floor + 10.0)
        min_voiced = min(MIN_VOICED_STEPS, n)
        return sum(1 for r in rms if r >= thresh) < min_voiced

    def has_speech(self, pcm):
        return not self.is_only_background_noise(pcm)


def _find_quietest_span(rms_steps, lo, hi, span_steps):
    if hi < lo:
        return None
    sq = [r * r for r in rms_steps]
    window_sum = sum(sq[lo:lo + span_steps])
    sums = [window_sum]
    for start in range(lo + 1, hi + 1):
        window_sum += sq[start + span_steps - 1] - sq[start - 1]
        sums.append(window_sum)
    min_sum = min(sums)
    tie_cap = min_sum * 1.10
    best_offset = 0
    for offset, value in enumerate(sums):
        if value <= tie_cap:
            best_offset = offset
    best_start = lo + best_offset
    center = best_start + span_steps // 2
    return center, math.sqrt(max(0.0, sums[best_offset]) / span_steps)


def find_segment_cut(pcm, session_floor=None):
    """Decide whether to cut `pcm` now. Returns `(cut_bytes, forced)` or `None`."""
    nbytes = len(pcm)
    if nbytes < MIN_BYTES:
        return None
    rms_steps = step_rms_values(pcm)
    total_steps = len(rms_steps)
    if total_steps < MEDIUM_PAUSE_STEPS:
        return None

    floor_hint = session_floor if session_floor is not None else min(rms_steps)
    speech_ref = speech_reference_rms(rms_steps, floor_hint)
    pause_rms, soft_gap_rms = adaptive_thresholds(rms_steps, speech_ref, session_floor)
    active_thresh = max(ABSOLUTE_FLOOR_RMS, pause_rms * 1.5)

    min_pause_commit_steps = MIN_PAUSE_COMMIT_BYTES // STEP_BYTES
    min_soft_commit_steps = MIN_SOFT_COMMIT_BYTES // STEP_BYTES
    min_hard_commit_steps = MIN_HARD_COMMIT_BYTES // STEP_BYTES

    # 1a. Natural trailing pause:
    # - Long pause (>= 1.2 s) commits any window >= 1.0 s.
    # - Medium pause (>= 0.7 s) commits once speech before the pause is substantial (>= 8.0 s),
    #   avoiding short chopped fragments that hurt model context.
    trailing_quiet = 0
    for r in reversed(rms_steps):
        if r <= pause_rms:
            trailing_quiet += 1
        else:
            break
    speech_end = total_steps - trailing_quiet
    if (
        speech_end > 0
        and any(r >= active_thresh for r in rms_steps[:speech_end])
        and (
            trailing_quiet >= LONG_PAUSE_STEPS
            or (trailing_quiet >= MEDIUM_PAUSE_STEPS and speech_end >= min_pause_commit_steps)
        )
    ):
        return (nbytes, False)

    # 1b. Natural pause straddling the latest frame boundary (quiet pause ended, new speech began).
    min_prefix_steps = MIN_BYTES // STEP_BYTES
    recent_limit = max(min_prefix_steps, total_steps - (BYTES_PER_SECOND // STEP_BYTES))
    run_len = 0
    best_pause = None
    for idx, r in enumerate(rms_steps):
        if r <= pause_rms:
            run_len += 1
            if (idx + 1) >= recent_limit:
                run_start = idx - run_len + 1
                qualifies = (
                    (run_len >= LONG_PAUSE_STEPS and run_start >= min_prefix_steps)
                    or (run_len >= MEDIUM_PAUSE_STEPS and run_start >= min_pause_commit_steps)
                )
                if qualifies and any(v >= active_thresh for v in rms_steps[:run_start]):
                    best_pause = (run_start, idx + 1)
        else:
            run_len = 0
    if best_pause is not None:
        run_start, run_end = best_pause
        if not any(v >= active_thresh for v in rms_steps[run_end:]):
            return (nbytes, False)
        cut_step = max(run_start + 1, run_end - PAUSE_LEAD_IN_STEPS)
        if cut_step < total_steps:
            return (cut_step * STEP_BYTES, False)

    # 2. Soft limit (>= 11.0 s): look back for a genuinely quiet 200 ms word/phrase gap.
    if nbytes >= SOFT_WINDOW_BYTES:
        tail_steps = KEEP_TAIL_BYTES // STEP_BYTES
        lo = max(min_soft_commit_steps, total_steps - tail_steps - SOFT_LOOKBACK_STEPS)
        hi = total_steps - tail_steps - SOFT_GAP_STEPS
        found = _find_quietest_span(rms_steps, lo, hi, SOFT_GAP_STEPS)
        if found is not None:
            center_step, gap_rms = found
            if gap_rms <= soft_gap_rms:
                if not any(r > pause_rms for r in rms_steps[center_step:]):
                    return None
                q_left = center_step
                while q_left > 0 and rms_steps[q_left - 1] <= soft_gap_rms:
                    q_left -= 1
                q_right = center_step
                while q_right < total_steps and rms_steps[q_right] <= soft_gap_rms:
                    q_right += 1
                forced = (q_right - q_left) < SENTENCE_PAUSE_STEPS
                return (center_step * STEP_BYTES, forced)

    # 3. Hard limit (>= 15.0 s): unbroken speech without a 200 ms pause; cut at the quietest
    # 160 ms stretch in [8.0 s, len - 0.3 s] so memory and preview latency stay bounded.
    if nbytes >= HARD_WINDOW_BYTES:
        tail_steps = KEEP_TAIL_BYTES // STEP_BYTES
        lo = min_hard_commit_steps
        hi = total_steps - tail_steps - HARD_GAP_STEPS
        found = _find_quietest_span(rms_steps, lo, hi, HARD_GAP_STEPS)
        if found is not None:
            center_step, _ = found
            if not any(r > pause_rms for r in rms_steps[center_step:]):
                return (nbytes, False)
            return (center_step * STEP_BYTES, True)
        return (nbytes, True)

    return None


def preview_interval_bytes(window_bytes, last_decode_secs):
    if window_bytes <= BYTES_PER_SECOND * 6:
        base_secs = 1.0
    elif window_bytes <= BYTES_PER_SECOND * 10:
        base_secs = 2.0
    else:
        base_secs = 3.0
    paced_secs = min(4.0, max(base_secs, last_decode_secs * 2.5))
    return int(paced_secs * BYTES_PER_SECOND)


def strip_forced_cut_period(text):
    """Remove a single trailing full stop invented at a forced mid-speech cut.

    Preserves '?', '!', ellipses ('...'), abbreviations, uppercase initials, and numbers.
    Never lower-cases the following piece so proper names and acronyms are not corrupted.
    """
    stripped = text.rstrip()
    if not stripped.endswith(".") or stripped.endswith(".."):
        return stripped
    stem = stripped[:-1]
    if not stem:
        return stripped
    parts = stem.split()
    if not parts:
        return stripped
    last_token = parts[-1].strip("\"'()[]«»")
    if (
        not last_token
        or (len(last_token) == 1 and last_token.isupper())
        or "." in last_token
        or any(ch.isdigit() for ch in last_token)
        or last_token.lower() in _KEEP_PERIOD_ABBREVS
    ):
        return stripped
    return stem


def _is_word_char(ch):
    return bool(ch) and (ch.isalnum() or ch == "_")


def _aligned_lower(text):
    lower = text.lower()
    if len(lower) == len(text):
        return lower
    return "".join(ch.lower() if len(ch.lower()) == 1 else ch for ch in text)


def load_dictionary(path):
    if not path:
        return ()
    try:
        raw = json.loads(Path(path).read_text(encoding="utf-8"))
    except Exception:
        return ()
    if not isinstance(raw, list):
        return ()
    seen = {}
    order = 0
    for item in raw:
        if not isinstance(item, list) or len(item) != 2:
            continue
        wrong, right = item
        if not isinstance(wrong, str) or not isinstance(right, str):
            continue
        wrong = wrong.strip()
        right = right.strip()
        if not wrong or not right or len(wrong) > MAX_RULE_CHARS or len(right) > MAX_RULE_CHARS:
            continue
        key = _aligned_lower(wrong)
        if key not in seen and len(seen) >= MAX_DICTIONARY_RULES:
            continue
        seen[key] = (order, key, right)
        order += 1
    ordered = sorted(seen.values(), key=lambda entry: (-len(entry[1]), entry[0]))
    return tuple((wrong, right) for _, wrong, right in ordered)


def apply_dictionary(text, rules):
    if not text or not rules:
        return text
    lower = _aligned_lower(text)
    out = []
    i = 0
    length = len(text)
    while i < length:
        matched = None
        for wrong, right in rules:
            if not wrong or not lower.startswith(wrong, i):
                continue
            end = i + len(wrong)
            if _is_word_char(wrong[0]) and i > 0 and _is_word_char(text[i - 1]):
                continue
            if _is_word_char(wrong[-1]) and end < length and _is_word_char(text[end]):
                continue
            matched = (wrong, right)
            break
        if matched is not None:
            out.append(matched[1])
            i += len(matched[0])
        else:
            out.append(text[i])
            i += 1
    return "".join(out)


class _StreamLoader:
    def __init__(self, model):
        self._done = threading.Event()
        self._recognizer = None
        self._error = None
        self._thread = threading.Thread(
            target=self._run, args=(model,), name="parakeet-model-load", daemon=True
        )
        self._thread.start()

    def _run(self, model):
        try:
            self._recognizer = worker(model)
        except Exception as failure:
            self._error = f"Could not load the local model: {failure}"[:420]
        finally:
            self._done.set()

    def failed(self):
        return self._done.is_set() and self._error is not None

    def get(self):
        self._done.wait()
        if self._error is not None:
            _write_json_line({"error": self._error})
            return None
        return self._recognizer


def streaming(model, rules=()):
    source = sys.stdin.buffer
    # Start loading immediately so model init overlaps mic setup and lead-in audio.
    loader = _StreamLoader(model)
    recognizer = None
    tracker = NoiseTracker()
    lead_in = bytearray()
    window = bytearray()
    window_has_speech = False
    ever_heard_speech = False
    pending_commits = []
    last = ""
    since_preview = 0
    last_decode_secs = 0.0

    def ensure_recognizer():
        nonlocal recognizer
        if recognizer is None:
            recognizer = loader.get()
        return recognizer

    def decode_piece(active, pcm_bytes, forced=False):
        nonlocal last_decode_secs
        started = time.monotonic()
        decoded = decode(active, pcm_bytes)
        text = apply_dictionary(decoded, rules)
        last_decode_secs = time.monotonic() - started
        if forced:
            text = strip_forced_cut_period(text)
        return text

    def emit_reply(committed="", provisional=""):
        if committed:
            pending_commits.extend(split_committed_chunks(committed))
        if pending_commits:
            chunk = pending_commits.pop(0)
            result(chunk, "" if pending_commits else provisional)
        else:
            result("", provisional)

    while header := source.read(4):
        if len(header) != 4:
            raise ValueError("Incomplete microphone frame.")
        size, = struct.unpack("<I", header)
        if size > FRAME_BYTES or size % 2:
            raise ValueError("Invalid microphone frame.")
        if not size:
            final_text = ""
            if window and (window_has_speech or ever_heard_speech) and not tracker.is_only_background_noise(window):
                active = ensure_recognizer()
                if active is None:
                    return
                final_text = decode_piece(active, window, forced=False)
            if final_text:
                pending_commits.extend(split_committed_chunks(final_text))
            if not pending_commits:
                result("")
            else:
                while pending_commits:
                    result(pending_commits.pop(0))
            return
        pcm = source.read(size)
        if len(pcm) != size:
            raise ValueError("Incomplete microphone audio.")
        speech = tracker.analyze_frame(pcm, window_active=bool(window))
        if not window and not speech:
            if loader.failed():
                loader.get()
                return
            lead_in.extend(pcm)
            if len(lead_in) > LEAD_IN_BYTES:
                del lead_in[:len(lead_in) - LEAD_IN_BYTES]
            emit_reply()
            continue
        if loader.failed():
            loader.get()
            return
        if not window and lead_in:
            window.extend(lead_in)
            lead_in.clear()
        window.extend(pcm)
        if speech:
            window_has_speech = True
            ever_heard_speech = True
        since_preview += size
        cut = find_segment_cut(window, tracker.floor) if window_has_speech else None
        if cut is not None:
            cut_bytes, forced = cut
            prefix = bytes(window[:cut_bytes])
            del window[:cut_bytes]
            if not window:
                lead_in.clear()
                window_has_speech = False
            else:
                # Never clear or drop a quiet rest after a mid-session commit because of the gate alone.
                window_has_speech = True
            if not tracker.is_only_background_noise(prefix):
                active = ensure_recognizer()
                if active is None:
                    return
                committed = decode_piece(active, prefix, forced=forced)
            else:
                committed = ""
            last = ""
            since_preview = len(window)
            emit_reply(committed)
        else:
            if since_preview >= preview_interval_bytes(len(window), last_decode_secs):
                if not tracker.is_only_background_noise(window):
                    active = ensure_recognizer()
                    if active is None:
                        return
                    last = decode_piece(active, window, forced=False)
                since_preview = 0
            emit_reply(provisional=last)


def test_model(model, sample):
    with wave.open(str(model / sample), "rb") as clip:
        rate = clip.getframerate()
        if not (MIN_TEST_RATE <= rate <= MAX_TEST_RATE) or clip.getnchannels() != 1 or clip.getsampwidth() != 2:
            raise ValueError("This model's bundled test clip uses an unsupported format.")
        text = decode(worker(model), clip.readframes(rate * 12), sample_rate=rate)
    if not text:
        raise ValueError("The bundled test clip produced no transcript.")
    print("Bundled English test: " + text)


def read_pcm16_wav_chunks(wav_path):
    try:
        with wave.open(str(wav_path), "rb") as clip:
            rate = clip.getframerate()
            if rate != RATE or clip.getnchannels() != 1 or clip.getsampwidth() != 2:
                raise NeedsConvert("Audio must be 16kHz mono 16-bit PCM WAV.")
            chunk_frames = RATE * FILE_CHUNK_SECONDS
            remaining_frames = RATE * MAX_FILE_SECONDS
            chunks = []
            while remaining_frames > 0:
                pcm = clip.readframes(min(chunk_frames, remaining_frames))
                if not pcm:
                    break
                remaining_frames -= len(pcm) // 2
                if heard(pcm):
                    chunks.append(pcm)
            return chunks
    except wave.Error as err:
        raise NeedsConvert(f"Audio is not an uncompressed PCM WAV: {err}") from err


def transcribe_file(model, wav_path, rules=()):
    chunks = read_pcm16_wav_chunks(wav_path)
    if not chunks:
        _write_json_line({"text": ""})
        return
    with exclusive_job(model.parent, ".inference-lock"):
        recognizer = worker(model)
        parts = []
        for pcm in chunks:
            segment = decode_raw(recognizer, pcm, sample_rate=RATE)
            if segment:
                parts.append(segment)
    text = apply_dictionary(" ".join(parts).strip(), rules)
    _write_json_line({"text": text})


@contextlib.contextmanager
def exclusive_job(root, name):
    with (root / name).open("a+b") as lock:
        if sys.platform == "win32":
            import msvcrt
            if lock.tell() == 0:
                lock.write(b"0")
                lock.flush()
            lock.seek(0)
            msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
        else:
            import fcntl
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        yield


def validate_source_base(base_url):
    source = urllib.parse.urlsplit(base_url)
    if (
        source.scheme != "https"
        or source.hostname != SOURCE_HOST
        or source.port not in (None, 443)
        or source.username
        or source.password
        or source.query
        or source.fragment
        or not SOURCE_BASE_RE.fullmatch(source.path)
    ):
        raise ValueError("The model is outside the supported immutable model source.")
    return base_url


def compute_manifest_sha256(entries):
    canonical = "".join(
        f"{local} {size} {digest}\n" for local, size, digest in sorted(entries, key=lambda item: item[0])
    )
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def parse_file_manifest(files_json, expected_manifest_sha256):
    if not isinstance(expected_manifest_sha256, str) or not SHA256_RE.fullmatch(expected_manifest_sha256):
        raise ValueError("Invalid model verification manifest.")
    try:
        raw = json.loads(files_json)
    except Exception as err:
        raise ValueError("Invalid model verification manifest.") from err
    if not isinstance(raw, list) or not raw:
        raise ValueError("Invalid model verification manifest.")
    specs = []
    seen_local = set()
    total_bytes = 0
    for item in raw:
        if not isinstance(item, dict):
            raise ValueError("Invalid model verification manifest.")
        remote = item.get("remote")
        local = item.get("local")
        size = item.get("bytes")
        digest = item.get("sha256")
        if (
            not isinstance(remote, str)
            or not ALLOWED_REMOTE_RE.fullmatch(remote)
            or not isinstance(local, str)
            or not ALLOWED_LOCAL_RE.fullmatch(local)
            or local in seen_local
            or not isinstance(size, int)
            or isinstance(size, bool)
            or size <= 0
            or not isinstance(digest, str)
            or not SHA256_RE.fullmatch(digest)
        ):
            raise ValueError("Invalid model verification manifest.")
        seen_local.add(local)
        total_bytes += size
        specs.append({"remote": remote, "local": local, "bytes": size, "sha256": digest})
    if not FILES.issubset(seen_local) or not any(name.endswith(".wav") for name in seen_local):
        raise ValueError("The model manifest is missing required model files.")
    if total_bytes > MAX_MODEL_BYTES:
        raise ValueError("The model exceeds the installation bound.")
    if compute_manifest_sha256([(s["local"], s["bytes"], s["sha256"]) for s in specs]) != expected_manifest_sha256:
        raise ValueError("The model verification manifest does not match its pinned SHA-256.")
    return specs


def download_file(url, target, expected_bytes, expected_hash, checkpoint, progress_state):
    opener = urllib.request.build_opener(OwnerRedirects())
    request = urllib.request.Request(
        url,
        headers={"User-Agent": "Domios-Transcriber", "Accept-Encoding": "identity"},
    )
    digest = hashlib.sha256()
    received = 0
    content_length = None
    try:
        with opener.open(request, timeout=30) as response:
            raw_length = response.headers.get("Content-Length")
            if raw_length is not None:
                try:
                    content_length = int(raw_length.strip())
                except ValueError:
                    content_length = None
                if content_length is not None and content_length != expected_bytes:
                    raise ValueError(SOURCE_CHANGED_MESSAGE)
            with target.open("xb") as output:
                while True:
                    checkpoint()
                    chunk = response.read(CHUNK_BYTES)
                    if not chunk:
                        break
                    received += len(chunk)
                    if received > expected_bytes:
                        raise ValueError(SOURCE_CHANGED_MESSAGE)
                    digest.update(chunk)
                    output.write(chunk)
                    progress_state["received"] += len(chunk)
                    if progress_state["received"] >= progress_state["next_progress"]:
                        total = progress_state["total"]
                        checkpoint(
                            f"Downloading model: {progress_state['received'] // 1000000} / {math.ceil(total / 1000000)} MB"
                        )
                        progress_state["next_progress"] = progress_state["received"] + 4 * 1024 * 1024
    except urllib.error.HTTPError as err:
        if err.code in {404, 410}:
            raise ValueError(SOURCE_CHANGED_MESSAGE) from err
        raise
    if received != expected_bytes:
        if content_length is not None and content_length == expected_bytes:
            raise ValueError(
                "The model download ended early due to an interrupted connection. Check your connection and try again."
            )
        raise ValueError(SOURCE_CHANGED_MESSAGE)
    actual_hash = digest.hexdigest()
    if actual_hash != expected_hash:
        raise ValueError(SOURCE_CHANGED_MESSAGE)
    return (received, actual_hash)


def download_model_files(base_url, target_dir, specs, expected_manifest_sha256, checkpoint):
    validate_source_base(base_url)
    target_dir.mkdir()
    total_bytes = sum(spec["bytes"] for spec in specs)
    progress_state = {"received": 0, "total": total_bytes, "next_progress": 0}
    verified_entries = []
    for spec in specs:
        url = f"{base_url}/{spec['remote']}"
        actual_bytes, actual_hash = download_file(
            url,
            target_dir / spec["local"],
            spec["bytes"],
            spec["sha256"],
            checkpoint,
            progress_state,
        )
        verified_entries.append((spec["local"], actual_bytes, actual_hash))
    checkpoint("Verifying model files…")
    actual_manifest_sha256 = compute_manifest_sha256(verified_entries)
    if actual_manifest_sha256 != expected_manifest_sha256:
        raise ValueError(SOURCE_CHANGED_MESSAGE)
    (target_dir / ".verified").write_text(actual_manifest_sha256, encoding="utf-8")


def install_runtime(target):
    venv.EnvBuilder(with_pip=True, symlinks=False).create(target)
    binary = target / ("Scripts/python.exe" if sys.platform == "win32" else "bin/python3.12")
    requirements = Path(__file__).with_name("requirements.txt")
    environment = os.environ.copy()
    environment["PIP_CONFIG_FILE"] = os.devnull
    subprocess.run(
        [str(binary), "-I", "-m", "pip", "--isolated", "--disable-pip-version-check",
         "install", "--no-input", "--no-cache-dir", "--no-deps", "--only-binary=:all:",
         "--index-url", "https://pypi.org/simple", "--timeout", "15", "--retries", "0",
         "--require-hashes", "-r", str(requirements)],
        env=environment, check=True, timeout=180,
    )
    subprocess.run([str(binary), "-I", "-c", "import sherpa_onnx"], check=True, timeout=20)


def install(root, runtime, destination, base_url, files_json, manifest_sha256, nonce):
    if not python_supported():
        raise ValueError("Install a supported 64-bit Python 3.12 to use local CPU dictation.")
    if (not nonce or not all(ch.isascii() and (ch.isalnum() or ch == "-") for ch in nonce)
            or destination.parent != root or Path(runtime).name != runtime):
        raise ValueError("Invalid installation destination.")
    validate_source_base(base_url)
    specs = parse_file_manifest(files_json, manifest_sha256)
    total_bytes = sum(spec["bytes"] for spec in specs)
    required_free = max(MIN_FREE_DISK_BYTES, total_bytes * 2)
    root.mkdir(exist_ok=True, parents=True)
    progress = root / f".progress-{nonce}"
    cancelling = root / f".cancel-{nonce}"
    expires = time.monotonic() + 850

    def checkpoint(message=None):
        if cancelling.exists():
            raise Cancelled()
        if time.monotonic() > expires:
            raise TimeoutError("The installation reached its time limit.")
        if message:
            progress.write_text(message, encoding="utf-8")

    try:
        with exclusive_job(root, ".install-lock"):
            stage = root / ".owned-install-stage"
            marker = stage / ".transcriber-install"
            if stage.exists():
                if stage.is_symlink() or not marker.is_file():
                    raise ValueError("The model staging path is occupied.")
                shutil.rmtree(stage)
            stage.mkdir()
            marker.touch(exist_ok=False)
            try:
                runtime_path = root / runtime
                if shutil.disk_usage(root).free < required_free:
                    raise ValueError("Free at least 1.5 GB in the instance data directory to install this model.")
                if not runtime_path.exists():
                    checkpoint("Installing the pinned local CPU runtime…")
                    install_runtime(stage / "runtime")
                if not destination.exists():
                    download_model_files(base_url, stage / "model", specs, manifest_sha256, checkpoint)
                checkpoint()
                if (stage / "runtime").exists():
                    (stage / "runtime").rename(runtime_path)
                if (stage / "model").exists():
                    checkpoint()
                    (stage / "model").rename(destination)
            finally:
                shutil.rmtree(stage)
    finally:
        progress.unlink(missing_ok=True)
        cancelling.unlink(missing_ok=True)


def main():
    mode, *args = sys.argv[1:]
    if mode in {"stream", "test"}:
        model = Path(args[0])
        with exclusive_job(model.parent, ".inference-lock"):
            if mode == "stream":
                dict_path = args[1] if len(args) > 1 and args[1] else None
                streaming(model, load_dictionary(dict_path))
            else:
                test_model(model, args[1])
    elif mode == "transcribe-file":
        if len(args) < 2:
            raise ValueError("Usage: parakeet.py transcribe-file <model> <wav> [dictionary.json]")
        model = Path(args[0])
        wav_path = Path(args[1])
        dict_path = args[2] if len(args) > 2 and args[2] else None
        transcribe_file(model, wav_path, load_dictionary(dict_path))
    elif mode == "--transcribe-file":
        if not args:
            raise ValueError("Usage: parakeet.py --transcribe-file <wav> <model> [dictionary.json]")
        wav_path = Path(args[0])
        model = None
        dict_path = None
        i = 1
        while i < len(args):
            if args[i] == "--model" and i + 1 < len(args):
                model = Path(args[i + 1])
                i += 2
            elif args[i] == "--dictionary" and i + 1 < len(args):
                dict_path = args[i + 1]
                i += 2
            elif model is None:
                model = Path(args[i])
                i += 1
            elif dict_path is None:
                dict_path = args[i]
                i += 1
            else:
                i += 1
        if model is None:
            raise ValueError("Missing model directory for --transcribe-file.")
        transcribe_file(model, wav_path, load_dictionary(dict_path))
    elif mode == "install":
        root, runtime, path, base_url, files_json, manifest_sha256, nonce = args
        install(Path(root), runtime, Path(path), base_url, files_json, manifest_sha256, nonce)
    else:
        raise ValueError("Unknown dictation worker mode.")


if __name__ == "__main__":
    try:
        main()
    except Cancelled:
        sys.exit(3)
    except NeedsConvert as notice:
        print(json.dumps({"needs_convert": True, "reason": str(notice)}, ensure_ascii=True), flush=True)
        sys.exit(4)
    except Exception as error:
        message = (str(error) or type(error).__name__)[:420]
        if len(sys.argv) > 1 and sys.argv[1] in {"stream", "transcribe-file", "--transcribe-file"}:
            print(json.dumps({"error": message}, ensure_ascii=True), flush=True)
        else:
            print(message, file=sys.stderr, flush=True)
        sys.exit(1)
