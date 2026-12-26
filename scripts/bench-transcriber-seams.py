#!/usr/bin/env python3
"""Benchmark Parakeet live-dictation streaming word seams (before 0.5.3 vs after 0.5.4).

Measures Word Error Rate (WER) and decode time per second of audio on:
  1. Google FLEURS (CC BY 4.0) Russian (ru_ru dev, >= 60 s fluent human speech without long pauses)
  2. Google FLEURS (CC BY 4.0) English (en_us dev, >= 60 s fluent human speech without long pauses)
  3. Optional synthetic Rubin 69 s Russian file (--rubin-wav)

Audio is streamed into a temporary directory and never committed to the repository.
Run on ROG using the Transcriber private runtime Python (which has sherpa_onnx installed):

    <runtime>/Scripts/python.exe scripts/bench-transcriber-seams.py \
        --model <model_dir> \
        --rubin-wav <path/to/speech-60s-ru.wav>
"""
from __future__ import annotations

import argparse
import array
import contextlib
import importlib.util
import io
import json
import math
from pathlib import Path
import re
import struct
import subprocess
import sys
import tarfile
import tempfile
import time
import urllib.request
import wave

RATE = 16000
BYTES_PER_SECOND = RATE * 2
FLEURS_BASE = "https://huggingface.co/datasets/google/fleurs/resolve/main/data"
RUBIN_REFERENCE = (
    "Первое предложение проверки длинной диктовки на русском языке. "
    "Второе предложение идет после спокойной паузы в две с половиной секунды. "
    "Третье предложение проверяет, что ранние слова не стираются при продолжении речи. "
    "Четвертое предложение рассказывает про сборку приложения на телефоне и проверку связи. "
    "Пятое предложение должно спокойно дождаться конца следующей длинной паузы. "
    "Шестое предложение подтверждает, что все шесть фрагментов соединились в один черновик. "
    "Седьмое предложение завершает минутную запись и ни одно слово не должно пропасть."
)


def load_module_from_source(name: str, source: str):
    with tempfile.NamedTemporaryFile("w", suffix=".py", encoding="utf-8", delete=False) as tmp:
        tmp.write(source)
        tmp_path = Path(tmp.name)
    try:
        spec = importlib.util.spec_from_file_location(name, tmp_path)
        assert spec and spec.loader
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)
        return mod
    finally:
        tmp_path.unlink(missing_ok=True)


def normalize_words(text: str) -> list[str]:
    cleaned = text.lower().replace("ё", "е")
    cleaned = re.sub(r"[^\w\s]", " ", cleaned, flags=re.UNICODE)
    return [tok for tok in cleaned.split() if tok]


def word_error_rate(reference: str, hypothesis: str) -> dict:
    ref = normalize_words(reference)
    hyp = normalize_words(hypothesis)
    n, m = len(ref), len(hyp)
    dp = [[(0, 0, 0, 0) for _ in range(m + 1)] for _ in range(n + 1)]
    for i in range(1, n + 1):
        dp[i][0] = (i, 0, i, 0)
    for j in range(1, m + 1):
        dp[0][j] = (j, 0, 0, j)
    for i in range(1, n + 1):
        for j in range(1, m + 1):
            if ref[i - 1] == hyp[j - 1]:
                dp[i][j] = dp[i - 1][j - 1]
            else:
                sub = dp[i - 1][j - 1]
                dele = dp[i - 1][j]
                ins = dp[i][j - 1]
                dp[i][j] = min(
                    (sub[0] + 1, sub[1] + 1, sub[2], sub[3]),
                    (dele[0] + 1, dele[1], dele[2] + 1, dele[3]),
                    (ins[0] + 1, ins[1], ins[2], ins[3] + 1),
                    key=lambda x: x[0],
                )
    dist, subs, dels, ins = dp[n][m]
    wer = (dist / n * 100.0) if n else 0.0
    return {
        "ref_words": n,
        "hyp_words": m,
        "edits": dist,
        "substitutions": subs,
        "deletions": dels,
        "insertions": ins,
        "wer_pct": round(wer, 2),
    }


def trim_edges(pcm: bytes, keep_ms: int = 80, rms_thresh: float = 180.0) -> bytes:
    vals = array.array("h")
    vals.frombytes(pcm)
    step = RATE // 50  # 20 ms
    n_steps = len(vals) // step
    first = 0
    last = n_steps
    for i in range(n_steps):
        seg = vals[i * step:(i + 1) * step]
        if math.sqrt(sum(v * v for v in seg) / step) >= rms_thresh:
            first = i
            break
    for i in range(n_steps - 1, -1, -1):
        seg = vals[i * step:(i + 1) * step]
        if math.sqrt(sum(v * v for v in seg) / step) >= rms_thresh:
            last = i + 1
            break
    pad = keep_ms // 20
    first = max(0, first - pad)
    last = min(n_steps, last + pad)
    return pcm[first * step * 2:last * step * 2]


def load_fleurs_fluent_stream(lang: str, target_secs: float = 65.0, gap_ms: int = 200) -> tuple[bytes, str, list[str]]:
    """Stream ~target_secs of distinct human utterances from Google FLEURS dev (CC BY 4.0)."""
    tsv_url = f"{FLEURS_BASE}/{lang}/dev.tsv"
    req = urllib.request.Request(tsv_url, headers={"User-Agent": "Domios-Transcriber-Bench"})
    with urllib.request.urlopen(req, timeout=30) as r:
        lines = r.read().decode("utf-8").splitlines()
    by_filename: dict[str, tuple[str, str]] = {}
    for line in lines:
        parts = line.split("\t")
        if len(parts) >= 3:
            by_filename[parts[1]] = (parts[0], parts[2].strip())

    tar_url = f"{FLEURS_BASE}/{lang}/audio/dev.tar.gz"
    req_tar = urllib.request.Request(tar_url, headers={"User-Agent": "Domios-Transcriber-Bench"})
    gap_pcm = b"\x00" * (RATE * 2 * gap_ms // 1000)
    chunks: list[bytes] = []
    texts: list[str] = []
    used_ids: set[str] = set()
    used_files: list[str] = []
    total_bytes = 0

    with urllib.request.urlopen(req_tar, timeout=60) as resp:
        with tarfile.open(fileobj=resp, mode="r|gz") as tf:
            for member in tf:
                if not member.isfile() or not member.name.endswith(".wav"):
                    continue
                fname = Path(member.name).name
                if fname not in by_filename:
                    continue
                utt_id, text = by_filename[fname]
                if utt_id in used_ids or not text:
                    continue
                extracted = tf.extractfile(member)
                if extracted is None:
                    continue
                wav_bytes = extracted.read()
                with wave.open(io.BytesIO(wav_bytes), "rb") as w:
                    if w.getframerate() != RATE or w.getnchannels() != 1 or w.getsampwidth() != 2:
                        continue
                    pcm = trim_edges(w.readframes(w.getnframes()))
                if len(pcm) < BYTES_PER_SECOND * 4:
                    continue
                used_ids.add(utt_id)
                used_files.append(fname)
                if chunks:
                    chunks.append(gap_pcm)
                    total_bytes += len(gap_pcm)
                chunks.append(pcm)
                texts.append(text)
                total_bytes += len(pcm)
                if total_bytes / BYTES_PER_SECOND >= target_secs:
                    break

    return b"".join(chunks), " ".join(texts), used_files


def load_wav_pcm(path: Path) -> bytes:
    with wave.open(str(path), "rb") as w:
        if w.getframerate() != RATE or w.getnchannels() != 1 or w.getsampwidth() != 2:
            raise ValueError(f"{path} must be 16 kHz mono 16-bit PCM WAV")
        return w.readframes(w.getnframes())


class _FakeStdin:
    def __init__(self, buf: io.BytesIO) -> None:
        self.buffer = buf


def run_streaming_benchmark(mod, recognizer, raw_pcm: bytes, model_dir: Path) -> dict:
    frames = bytearray()
    step = mod.FRAME_BYTES
    for offset in range(0, len(raw_pcm), step):
        chunk = raw_pcm[offset:offset + step]
        frames.extend(struct.pack("<I", len(chunk)) + chunk)
    frames.extend(struct.pack("<I", 0))

    orig_worker = mod.worker
    orig_decode_raw = mod.decode_raw
    orig_stdin = sys.stdin

    decode_times: list[float] = []
    decode_audio_secs: list[float] = []

    def timed_decode_raw(rec, pcm, sample_rate=RATE):
        t0 = time.perf_counter()
        out = orig_decode_raw(rec, pcm, sample_rate=sample_rate)
        dt = time.perf_counter() - t0
        decode_times.append(dt)
        decode_audio_secs.append(len(pcm) / BYTES_PER_SECOND)
        return out

    mod.worker = lambda _m: recognizer
    mod.decode_raw = timed_decode_raw
    sys.stdin = _FakeStdin(io.BytesIO(frames))
    stdout = io.StringIO()
    try:
        with contextlib.redirect_stdout(stdout):
            mod.streaming(model_dir)
    finally:
        mod.worker = orig_worker
        mod.decode_raw = orig_decode_raw
        sys.stdin = orig_stdin

    lines = [json.loads(line) for line in stdout.getvalue().splitlines() if line.strip()]
    committed_pieces = [ln["committed"] for ln in lines if ln.get("committed")]
    transcript = " ".join(committed_pieces)
    audio_secs = len(raw_pcm) / BYTES_PER_SECOND
    total_decode = sum(decode_times)
    return {
        "audio_secs": round(audio_secs, 2),
        "commits": len(committed_pieces),
        "decode_calls": len(decode_times),
        "total_decode_secs": round(total_decode, 3),
        "decode_ms_per_audio_sec": round((total_decode / audio_secs) * 1000.0, 1) if audio_secs else 0.0,
        "rtf": round(total_decode / audio_secs, 4) if audio_secs else 0.0,
        "max_single_decode_secs": round(max(decode_times) if decode_times else 0.0, 3),
        "mean_decoded_window_secs": round(
            sum(decode_audio_secs) / len(decode_audio_secs), 2
        ) if decode_audio_secs else 0.0,
        "committed_pieces": committed_pieces,
        "transcript": transcript,
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="Benchmark Parakeet streaming word seams before vs after.")
    parser.add_argument("--model", required=True, type=Path, help="Path to installed Parakeet v3 model directory")
    parser.add_argument("--rubin-wav", type=Path, default=None, help="Path to Rubin speech-60s-ru.wav")
    parser.add_argument("--baseline-ref", default="5ceaf27", help="Git ref for baseline 0.5.3 parakeet.py")
    parser.add_argument("--target-secs", type=float, default=65.0, help="Target duration per FLEURS language")
    parser.add_argument("--json-out", type=Path, default=None, help="Optional path to write full JSON results")
    args = parser.parse_args()

    repo_root = Path(__file__).resolve().parent.parent
    after_path = repo_root / "transcriber" / "runtime" / "parakeet.py"
    before_source = subprocess.check_output(
        ["git", "-C", str(repo_root), "show", f"{args.baseline_ref}:transcriber/runtime/parakeet.py"],
        text=True,
        encoding="utf-8",
    )
    after_source = after_path.read_text(encoding="utf-8")

    mod_before = load_module_from_source("parakeet_before", before_source)
    mod_after = load_module_from_source("parakeet_after", after_source)

    print(f"Loading Parakeet recognizer from {args.model} ...", flush=True)
    recognizer = mod_after.worker(args.model)

    cases: list[tuple[str, str, bytes, str, list[str]]] = []
    for lang, label in [("ru_ru", "FLEURS ru_ru (CC BY 4.0, fluent >=60s)"), ("en_us", "FLEURS en_us (CC BY 4.0, fluent >=60s)")]:
        print(f"Streaming {label} from Hugging Face google/fleurs ...", flush=True)
        pcm, ref, files = load_fleurs_fluent_stream(lang, target_secs=args.target_secs)
        cases.append((lang, label, pcm, ref, files))

    if args.rubin_wav is not None:
        cases.append((
            "rubin_ru",
            f"Rubin synthetic RU ({args.rubin_wav.name})",
            load_wav_pcm(args.rubin_wav),
            RUBIN_REFERENCE,
            [args.rubin_wav.name],
        ))

    report: dict[str, dict] = {}
    for key, label, pcm, ref, files in cases:
        print(f"\n=== {label} ({len(pcm) / BYTES_PER_SECOND:.2f}s, {len(files)} clip(s)) ===", flush=True)
        before_res = run_streaming_benchmark(mod_before, recognizer, pcm, args.model)
        after_res = run_streaming_benchmark(mod_after, recognizer, pcm, args.model)
        before_wer = word_error_rate(ref, before_res["transcript"])
        after_wer = word_error_rate(ref, after_res["transcript"])
        report[key] = {
            "label": label,
            "source_files": files,
            "reference": ref,
            "before_0_5_3": {**before_res, "wer": before_wer},
            "after_0_5_4": {**after_res, "wer": after_wer},
        }
        print(
            f"  BEFORE (0.5.3): WER={before_wer['wer_pct']:5.2f}% "
            f"(S={before_wer['substitutions']} D={before_wer['deletions']} I={before_wer['insertions']} / {before_wer['ref_words']}) | "
            f"decode={before_res['decode_ms_per_audio_sec']} ms/s (RTF={before_res['rtf']}) | "
            f"max_frame={before_res['max_single_decode_secs']}s | commits={before_res['commits']} calls={before_res['decode_calls']}"
        )
        print(
            f"  AFTER  (0.5.4): WER={after_wer['wer_pct']:5.2f}% "
            f"(S={after_wer['substitutions']} D={after_wer['deletions']} I={after_wer['insertions']} / {after_wer['ref_words']}) | "
            f"decode={after_res['decode_ms_per_audio_sec']} ms/s (RTF={after_res['rtf']}) | "
            f"max_frame={after_res['max_single_decode_secs']}s | commits={after_res['commits']} calls={after_res['decode_calls']}"
        )
        if key == "rubin_ru":
            print("  BEFORE transcript:", before_res["transcript"])
            print("  AFTER  transcript:", after_res["transcript"])

    if args.json_out is not None:
        args.json_out.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
        print(f"\nWrote detailed results to {args.json_out}")


if __name__ == "__main__":
    main()
