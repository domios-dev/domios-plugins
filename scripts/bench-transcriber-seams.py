#!/usr/bin/env python3
"""Short final-round benchmark for Parakeet live-dictation streaming (0.5.4 final settings).

Measures ONLY the shipped 0.5.4 settings against whole-clip ceiling (decode_raw):
  (a) Targeted regression clips: en_us 1583 (raw, -24 dB), en_us 1580 (raw, -24 dB),
      ru_ru 1549 (raw), and Rubin's synthetic 69 s RU file (normal and -24 dB).
  (b) THIRD strictly disjoint unseen FLEURS dev set (CC BY 4.0, >= 5 min/lang, >= 9.0 s
      unaltered clips AFTER the tune and R3 eval splits), raw and -24 dB, RU and EN
      evaluated side by side in separate worker processes.
  (c) Silence & noise hallucination proof: 60 s digital silence, 60 s room noise,
      60 s fan noise, plus real speech followed by 3 s and 10 s of room noise -> finish.
  (d) Undistorted sequential timing pass on 5 clips (3 RU + 2 EN) in a single process.

Audio is streamed in memory and never committed to git.
"""
from __future__ import annotations

import argparse
import array
import contextlib
from dataclasses import dataclass
import importlib.util
import io
import json
import math
from pathlib import Path
import random
import re
import struct
import subprocess
import sys
import tarfile
import tempfile
import time
import urllib.request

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
TARGET_IDS = {
    "en_us": [1580, 1583],
    "ru_ru": [1549],
}


@dataclass
class Clip:
    utt_id: int
    filename: str
    reference: str
    pcm: bytes

    @property
    def duration_secs(self) -> float:
        return len(self.pcm) / BYTES_PER_SECOND


def load_parakeet(repo_root: Path):
    path = repo_root / "transcriber" / "runtime" / "parakeet.py"
    spec = importlib.util.spec_from_file_location("parakeet_final", path)
    assert spec and spec.loader
    mod = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = mod
    spec.loader.exec_module(mod)
    return mod


def normalize_words(text: str) -> list[str]:
    cleaned = text.lower().replace("ё", "е")
    cleaned = re.sub(r"[^\w\s]", " ", cleaned, flags=re.UNICODE)
    return [tok for tok in cleaned.split() if tok]


def edit_stats(reference: str, hypothesis: str) -> dict:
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


def read_wav_pcm16(raw: bytes) -> bytes:
    """Decode 16 kHz mono WAV (PCM16 tag=1 or IEEE float32/64 tag=3, incl. extensible) to PCM16 LE bytes."""
    if len(raw) < 12 or raw[:4] != b"RIFF" or raw[8:12] != b"WAVE":
        raise ValueError("Not a RIFF/WAVE file")
    pos = 12
    fmt_tag = channels = sample_rate = bits = None
    data = None
    while pos + 8 <= len(raw):
        cid = raw[pos:pos + 4]
        csize = struct.unpack_from("<I", raw, pos + 4)[0]
        body_start = pos + 8
        body_end = min(len(raw), body_start + csize)
        if cid == b"fmt " and body_end - body_start >= 16:
            fmt_tag, channels, sample_rate, _, _, bits = struct.unpack_from("<HHIIHH", raw, body_start)
            if fmt_tag == 0xFFFE and body_end - body_start >= 40:
                fmt_tag = struct.unpack_from("<H", raw, body_start + 24)[0]
        elif cid == b"data":
            data = raw[body_start:body_end]
        pos = body_start + csize + (csize & 1)
    if data is None or sample_rate != RATE or channels != 1:
        raise ValueError(f"Unsupported WAV stream (rate={sample_rate}, ch={channels}, fmt={fmt_tag}, bits={bits})")
    if fmt_tag == 1 and bits == 16:
        return data[:len(data) - (len(data) % 2)]
    if fmt_tag == 3 and bits in (32, 64):
        elem_size = bits // 8
        vals = array.array("f" if bits == 32 else "d")
        vals.frombytes(data[:len(data) - (len(data) % elem_size)])
        if sys.byteorder == "big":
            vals.byteswap()
        out = array.array(
            "h",
            (
                0
                if not math.isfinite(x)
                else max(-32768, min(32767, int(round(max(-1.0, min(1.0, x)) * 32767.0))))
                for x in vals
            ),
        )
        if sys.byteorder == "big":
            out.byteswap()
        return out.tobytes()
    raise ValueError(f"Unsupported WAV encoding (fmt={fmt_tag}, bits={bits})")


def load_fleurs_third_and_targets(
    lang: str,
    target_ids: list[int],
    min_clip_secs: float = 9.0,
    target_per_split_secs: float = 300.0,
) -> tuple[list[Clip], dict[int, Clip]]:
    """Skip split 1 (tune) and split 2 (R3 eval); load split 3 (>=5 min) plus targeted IDs in one pass."""
    tsv_url = f"{FLEURS_BASE}/{lang}/dev.tsv"
    req = urllib.request.Request(tsv_url, headers={"User-Agent": "Domios-Transcriber-Bench"})
    with urllib.request.urlopen(req, timeout=30) as r:
        lines = r.read().decode("utf-8").splitlines()

    by_id: dict[int, list[tuple[str, str, float]]] = {}
    all_by_id: dict[int, list[tuple[str, str, float]]] = {}
    for line in lines:
        parts = line.split("\t")
        if len(parts) < 6 or not parts[0].isdigit() or not parts[5].isdigit():
            continue
        uid = int(parts[0])
        fname = parts[1].strip()
        raw_text = parts[2].strip()
        dur = int(parts[5]) / float(RATE)
        if fname and raw_text:
            all_by_id.setdefault(uid, []).append((fname, raw_text, dur))
            if dur >= min_clip_secs:
                by_id.setdefault(uid, []).append((fname, raw_text, dur))

    split1_secs = split2_secs = split3_secs = 0.0
    third_meta: list[tuple[int, str, str]] = []
    for uid in sorted(by_id):
        fname, raw_text, dur = sorted(by_id[uid], key=lambda item: item[0])[0]
        if split1_secs < target_per_split_secs:
            split1_secs += dur
        elif split2_secs < target_per_split_secs:
            split2_secs += dur
        elif split3_secs < target_per_split_secs:
            third_meta.append((uid, fname, raw_text))
            split3_secs += dur
        else:
            break

    target_meta: list[tuple[int, str, str]] = []
    for uid in target_ids:
        if uid in all_by_id:
            fname, raw_text, _dur = sorted(all_by_id[uid], key=lambda item: item[0])[0]
            target_meta.append((uid, fname, raw_text))

    needed = {fname: (uid, raw_text) for uid, fname, raw_text in (third_meta + target_meta)}
    collected: dict[str, Clip] = {}
    tar_url = f"{FLEURS_BASE}/{lang}/audio/dev.tar.gz"
    req_tar = urllib.request.Request(tar_url, headers={"User-Agent": "Domios-Transcriber-Bench"})
    with urllib.request.urlopen(req_tar, timeout=180) as resp:
        with tarfile.open(fileobj=resp, mode="r|gz") as tf:
            for member in tf:
                if not member.isfile() or not member.name.endswith(".wav"):
                    continue
                fname = Path(member.name).name
                if fname not in needed:
                    continue
                extracted = tf.extractfile(member)
                if extracted is None:
                    continue
                try:
                    pcm = read_wav_pcm16(extracted.read())
                except ValueError:
                    continue
                uid, raw_text = needed[fname]
                collected[fname] = Clip(utt_id=uid, filename=fname, reference=raw_text, pcm=pcm)
                if len(collected) == len(needed):
                    break

    third_clips = [collected[f] for _u, f, _t in third_meta if f in collected]
    target_clips = {u: collected[f] for u, f, _t in target_meta if f in collected}
    if sum(c.duration_secs for c in third_clips) < target_per_split_secs * 0.98:
        raise RuntimeError(f"{lang} third unseen set short: {sum(c.duration_secs for c in third_clips):.1f}s")
    return third_clips, target_clips


def normalize_pcm_to_rms(pcm: bytes, target_rms: float = 3277.0) -> bytes:
    """Scale active speech RMS to target_rms (-20 dBFS = 3277) without clipping peaks."""
    vals = array.array("h")
    vals.frombytes(pcm)
    if sys.byteorder == "big":
        vals.byteswap()
    step = 320
    rms_list = [
        math.sqrt(sum(v * v for v in vals[i:i + step]) / step)
        for i in range(0, len(vals) - step + 1, step)
    ]
    if not rms_list:
        return pcm
    srms = sorted(rms_list)
    active_rms = srms[int((len(srms) - 1) * 0.80)]
    peak = max(abs(min(vals)), abs(max(vals)))
    if active_rms <= 0 or peak == 0:
        return pcm
    scale = min(target_rms / active_rms, 28000.0 / peak)
    out = array.array("h", (max(-32768, min(32767, int(round(v * scale)))) for v in vals))
    if sys.byteorder == "big":
        out.byteswap()
    return out.tobytes()


def scale_pcm_db(pcm: bytes, db: float) -> bytes:
    factor = 10.0 ** (db / 20.0)
    vals = array.array("h")
    vals.frombytes(pcm)
    if sys.byteorder == "big":
        vals.byteswap()
    out = array.array("h", (max(-32768, min(32767, int(round(v * factor)))) for v in vals))
    if sys.byteorder == "big":
        out.byteswap()
    return out.tobytes()


def make_room_noise(seconds: float, sigma: float = 100.0, seed: int = 42) -> bytes:
    n_samples = int(RATE * seconds)
    rng = random.Random(seed)
    vals = [max(-32768, min(32767, int(rng.gauss(0.0, sigma)))) for _ in range(n_samples)]
    return struct.pack(f"<{n_samples}h", *vals)


def make_noise_test_clips() -> list[tuple[str, bytes]]:
    n_samples = RATE * 60
    digital_silence = b"\x00" * (n_samples * 2)
    room_noise = make_room_noise(60.0, sigma=100.0, seed=42)

    rng2 = random.Random(99)
    fan_vals = []
    state = 0.0
    for i in range(n_samples):
        state = 0.80 * state + 0.20 * rng2.gauss(0.0, 750.0)
        hum = 70.0 * math.sin(2.0 * math.pi * 120.0 * i / RATE)
        fan_vals.append(max(-32768, min(32767, int(state + hum))))
    fan_noise = struct.pack(f"<{n_samples}h", *fan_vals)
    return [("digital_silence_60s", digital_silence), ("room_noise_60s", room_noise), ("fan_noise_60s", fan_noise)]


def mix_pcm_with_room_noise(speech_pcm: bytes, trailing_secs: float, noise_rms: float = 100.0, seed: int = 2026) -> bytes:
    """Place speech over continuous stationary room noise (0.5 s lead + speech + trailing_secs room noise)."""
    vals = array.array("h")
    vals.frombytes(speech_pcm)
    if sys.byteorder == "big":
        vals.byteswap()
    lead = RATE // 2
    tail = int(RATE * trailing_secs)
    total = lead + len(vals) + tail
    rng = random.Random(seed)
    out = array.array("h")
    for i in range(total):
        sig = vals[i - lead] if lead <= i < lead + len(vals) else 0
        out.append(max(-32768, min(32767, int(round(sig + rng.gauss(0.0, noise_rms))))))
    if sys.byteorder == "big":
        out.byteswap()
    return out.tobytes()


class _FakeStdin:
    def __init__(self, buf: io.BytesIO) -> None:
        self.buffer = buf


def _classify_cut(mod, pcm: bytes | bytearray, session_floor, result) -> str | None:
    if result is None:
        return None
    cut_bytes, forced = result
    if not forced:
        return "natural_pause"
    if len(pcm) < mod.HARD_WINDOW_BYTES:
        return "soft"
    rms_steps = mod.step_rms_values(pcm)
    total_steps = len(rms_steps)
    floor_hint = session_floor if session_floor is not None else min(rms_steps)
    speech_ref = mod.speech_reference_rms(rms_steps, floor_hint)
    _, soft_gap_rms = mod.adaptive_thresholds(rms_steps, speech_ref, session_floor)
    tail_steps = mod.KEEP_TAIL_BYTES // mod.STEP_BYTES
    min_soft_steps = mod.MIN_SOFT_COMMIT_BYTES // mod.STEP_BYTES
    lo = max(min_soft_steps, total_steps - tail_steps - mod.SOFT_LOOKBACK_STEPS)
    hi = total_steps - tail_steps - mod.SOFT_GAP_STEPS
    found = mod._find_quietest_span(rms_steps, lo, hi, mod.SOFT_GAP_STEPS)
    if found is not None and found[1] <= soft_gap_rms and found[0] * mod.STEP_BYTES == cut_bytes:
        return "soft"
    return "hard"


def run_streaming_once(mod, recognizer, raw_pcm: bytes, model_dir: Path) -> dict:
    frames = bytearray()
    step = mod.FRAME_BYTES
    for offset in range(0, len(raw_pcm), step):
        chunk = raw_pcm[offset:offset + step]
        frames.extend(struct.pack("<I", len(chunk)) + chunk)
    frames.extend(struct.pack("<I", 0))

    orig_worker = mod.worker
    orig_decode_raw = mod.decode_raw
    orig_find_cut = mod.find_segment_cut
    orig_stdin = sys.stdin

    decode_times: list[float] = []
    cut_counts = {"natural_pause": 0, "soft": 0, "hard": 0}

    def timed_decode_raw(rec, pcm, sample_rate=RATE):
        t0 = time.perf_counter()
        out = orig_decode_raw(rec, pcm, sample_rate=sample_rate)
        decode_times.append(time.perf_counter() - t0)
        return out

    def tracked_find_cut(pcm, session_floor=None):
        res = orig_find_cut(pcm, session_floor)
        kind = _classify_cut(mod, pcm, session_floor, res)
        if kind is not None:
            cut_counts[kind] += 1
        return res

    mod.worker = lambda _m: recognizer
    mod.decode_raw = timed_decode_raw
    mod.find_segment_cut = tracked_find_cut
    sys.stdin = _FakeStdin(io.BytesIO(frames))
    stdout = io.StringIO()
    try:
        with contextlib.redirect_stdout(stdout):
            mod.streaming(model_dir)
    finally:
        mod.worker = orig_worker
        mod.decode_raw = orig_decode_raw
        mod.find_segment_cut = orig_find_cut
        sys.stdin = orig_stdin

    lines = [json.loads(line) for line in stdout.getvalue().splitlines() if line.strip()]
    committed_pieces = [ln["committed"] for ln in lines if ln.get("committed")]
    provisional_pieces = [ln["provisional"] for ln in lines if ln.get("provisional")]
    transcript = " ".join(committed_pieces)
    audio_secs = len(raw_pcm) / BYTES_PER_SECOND
    total_decode = sum(decode_times)
    return {
        "audio_secs": audio_secs,
        "commits": len(committed_pieces),
        "seams": max(0, len(committed_pieces) - 1),
        "cuts": cut_counts,
        "decode_calls": len(decode_times),
        "total_decode_secs": total_decode,
        "max_single_decode_secs": max(decode_times) if decode_times else 0.0,
        "committed_pieces": committed_pieces,
        "provisional_count": len(provisional_pieces),
        "transcript": transcript,
    }


def evaluate_set(clips: list[Clip], mod, recognizer, model_dir: Path) -> dict:
    total_audio = sum(c.duration_secs for c in clips)
    c_ref = c_ed = c_sub = c_del = c_ins = 0
    s_ref = s_ed = s_sub = s_del = s_ins = seams = commits = 0
    cuts = {"natural_pause": 0, "soft": 0, "hard": 0}
    clause_losses: list[dict] = []

    for clip in clips:
        c_text = mod.decode_raw(recognizer, clip.pcm)
        c_st = edit_stats(clip.reference, c_text)
        c_ref += c_st["ref_words"]
        c_ed += c_st["edits"]
        c_sub += c_st["substitutions"]
        c_del += c_st["deletions"]
        c_ins += c_st["insertions"]

        run = run_streaming_once(mod, recognizer, clip.pcm, model_dir)
        s_st = edit_stats(clip.reference, run["transcript"])
        s_ref += s_st["ref_words"]
        s_ed += s_st["edits"]
        s_sub += s_st["substitutions"]
        s_del += s_st["deletions"]
        s_ins += s_st["insertions"]
        seams += run["seams"]
        commits += run["commits"]
        for k, v in run["cuts"].items():
            cuts[k] += v

        if s_st["deletions"] - c_st["deletions"] >= 5:
            clause_losses.append({
                "utt_id": clip.utt_id,
                "filename": clip.filename,
                "ceiling_deletions": c_st["deletions"],
                "stream_deletions": s_st["deletions"],
                "committed_pieces": run["committed_pieces"],
                "reference": clip.reference,
                "ceiling_text": c_text,
                "stream_text": run["transcript"],
            })

    c_wer = round(c_ed / c_ref * 100.0, 2) if c_ref else 0.0
    s_wer = round(s_ed / s_ref * 100.0, 2) if s_ref else 0.0
    return {
        "clip_count": len(clips),
        "total_audio_secs": round(total_audio, 2),
        "clip_ids": [c.utt_id for c in clips],
        "ceiling": {"wer_pct": c_wer, "ref_words": c_ref, "edits": c_ed, "substitutions": c_sub, "deletions": c_del, "insertions": c_ins},
        "after_0_5_4": {
            "wer_pct": s_wer,
            "gap_from_ceiling": round(s_wer - c_wer, 2),
            "ref_words": s_ref,
            "edits": s_ed,
            "substitutions": s_sub,
            "deletions": s_del,
            "insertions": s_ins,
            "seams": seams,
            "commits": commits,
            "cuts": cuts,
            "clause_losses_ge5_dels": clause_losses,
        },
    }


def eval_target_clip(clip: Clip, mod, recognizer, model_dir: Path, pcm_override: bytes | None = None) -> dict:
    pcm = clip.pcm if pcm_override is None else pcm_override
    c_text = mod.decode_raw(recognizer, pcm)
    c_st = edit_stats(clip.reference, c_text)
    run = run_streaming_once(mod, recognizer, pcm, model_dir)
    s_st = edit_stats(clip.reference, run["transcript"])
    return {
        "utt_id": clip.utt_id,
        "filename": clip.filename,
        "duration_secs": round(len(pcm) / BYTES_PER_SECOND, 2),
        "ceiling": {**c_st, "text": c_text},
        "after_0_5_4": {
            **s_st,
            "seams": run["seams"],
            "commits": run["commits"],
            "cuts": run["cuts"],
            "committed_pieces": run["committed_pieces"],
            "text": run["transcript"],
        },
    }


def run_lang_worker(lang: str, model_dir: Path, min_clip_secs: float, target_secs: float, out_path: Path, timing_dump: Path) -> None:
    repo_root = Path(__file__).resolve().parent.parent
    mod = load_parakeet(repo_root)
    recognizer = mod.worker(model_dir)
    third_clips, target_clips = load_fleurs_third_and_targets(
        lang, TARGET_IDS.get(lang, []), min_clip_secs=min_clip_secs, target_per_split_secs=target_secs
    )

    # Save first 3 (ru) or 2 (en) clips for the sequential timing pass + speech-then-noise test.
    save_count = 3 if lang == "ru_ru" else 2
    saved = []
    for clip in third_clips[:save_count]:
        raw_path = timing_dump / f"{lang}_{clip.utt_id}.pcm"
        raw_path.write_bytes(clip.pcm)
        saved.append({"lang": lang, "utt_id": clip.utt_id, "filename": clip.filename, "reference": clip.reference, "pcm_path": str(raw_path)})

    # Targeted regression clips
    targets_out = {}
    for uid in TARGET_IDS.get(lang, []):
        if uid not in target_clips:
            continue
        clip = target_clips[uid]
        norm_pcm = normalize_pcm_to_rms(clip.pcm, 3277.0)
        m24_pcm = scale_pcm_db(norm_pcm, -24.0)
        entry = {"raw": eval_target_clip(clip, mod, recognizer, model_dir)}
        if lang == "en_us":
            entry["minus_24dB"] = eval_target_clip(clip, mod, recognizer, model_dir, pcm_override=m24_pcm)
        targets_out[str(uid)] = entry

    # THIRD unseen split: raw + -24 dB
    raw_res = evaluate_set(third_clips, mod, recognizer, model_dir)
    m24_clips = [
        Clip(c.utt_id, c.filename, c.reference, scale_pcm_db(normalize_pcm_to_rms(c.pcm, 3277.0), -24.0))
        for c in third_clips
    ]
    m24_res = evaluate_set(m24_clips, mod, recognizer, model_dir)

    out_path.write_text(
        json.dumps(
            {
                "lang": lang,
                "targets": targets_out,
                "third_unseen": {"raw": raw_res, "minus_24dB": m24_res},
                "saved_timing_clips": saved,
            },
            ensure_ascii=False,
            indent=2,
        ),
        encoding="utf-8",
    )


def main() -> None:
    parser = argparse.ArgumentParser(description="Short final-round Parakeet 0.5.4 benchmark.")
    parser.add_argument("--model", required=True, type=Path, help="Path to installed Parakeet v3 model dir")
    parser.add_argument("--rubin-wav", type=Path, default=None, help="Path to Rubin speech-60s-ru.wav")
    parser.add_argument("--min-clip-secs", type=float, default=9.0, help="Min natural utterance length (s)")
    parser.add_argument("--target-secs", type=float, default=300.0, help="Min duration per language for 3rd unseen set (s)")
    parser.add_argument("--json-out", type=Path, default=None, help="Optional JSON report path")
    parser.add_argument("--worker-lang", choices=["ru_ru", "en_us"], default=None, help=argparse.SUPPRESS)
    parser.add_argument("--worker-out", type=Path, default=None, help=argparse.SUPPRESS)
    parser.add_argument("--timing-dump", type=Path, default=None, help=argparse.SUPPRESS)
    args = parser.parse_args()

    if args.worker_lang is not None:
        assert args.worker_out is not None and args.timing_dump is not None
        run_lang_worker(args.worker_lang, args.model, args.min_clip_secs, args.target_secs, args.worker_out, args.timing_dump)
        return

    t_start = time.perf_counter()
    repo_root = Path(__file__).resolve().parent.parent

    # 1. Run RU and EN accuracy side by side in separate processes (independent stdin/stdout + parallel ONNX).
    print("=== 1. LAUNCHING PARALLEL RU + EN WORKERS (targeted clips + 3rd unseen set raw & -24 dB) ===", flush=True)
    with tempfile.TemporaryDirectory(prefix="parakeet-bench-") as tmpdir:
        tmp = Path(tmpdir)
        procs: dict[str, tuple[subprocess.Popen, Path]] = {}
        for lang in ("ru_ru", "en_us"):
            out_file = tmp / f"{lang}.json"
            cmd = [
                sys.executable,
                "-B",
                str(Path(__file__).resolve()),
                "--model",
                str(args.model),
                "--min-clip-secs",
                str(args.min_clip_secs),
                "--target-secs",
                str(args.target_secs),
                "--worker-lang",
                lang,
                "--worker-out",
                str(out_file),
                "--timing-dump",
                str(tmp),
            ]
            procs[lang] = (subprocess.Popen(cmd), out_file)

        lang_data: dict[str, dict] = {}
        for lang, (proc, out_file) in procs.items():
            rc = proc.wait()
            if rc != 0:
                raise RuntimeError(f"Worker {lang} failed with exit code {rc}")
            lang_data[lang] = json.loads(out_file.read_text(encoding="utf-8"))

        # Load single recognizer in main process for undistorted sequential timing, silence/noise, and Rubin.
        mod = load_parakeet(repo_root)
        recognizer = mod.worker(args.model)

        # Print (a) Targeted regression clips
        print("\n=== (a) TARGETED REGRESSION CLIPS (1583, 1580, 1549, Rubin) ===", flush=True)
        for lang in ("en_us", "ru_ru"):
            for uid_str, variants in lang_data[lang]["targets"].items():
                for vname, res in variants.items():
                    c = res["ceiling"]
                    a = res["after_0_5_4"]
                    print(
                        f"  {lang} id={uid_str} [{vname}]: CEIL ed={c['edits']} (D={c['deletions']}) -> "
                        f"AFTER ed={a['edits']} (D={a['deletions']} I={a['insertions']}) | "
                        f"commits={a['commits']} cuts={a['cuts']}"
                    )
                    print(f"    PIECES: {a['committed_pieces']}")

        rubin_report = None
        if args.rubin_wav is not None:
            pcm_raw = read_wav_pcm16(args.rubin_wav.read_bytes())
            pcm_m24 = scale_pcm_db(normalize_pcm_to_rms(pcm_raw, 3277.0), -24.0)
            rubin_report = {}
            for label, pcm in [("normal", pcm_raw), ("minus_24dB", pcm_m24)]:
                total_audio = len(pcm) / BYTES_PER_SECOND
                c_text = mod.decode_raw(recognizer, pcm)
                c_st = edit_stats(RUBIN_REFERENCE, c_text)
                run = run_streaming_once(mod, recognizer, pcm, args.model)
                a_st = edit_stats(RUBIN_REFERENCE, run["transcript"])
                rubin_report[label] = {
                    "audio_secs": round(total_audio, 2),
                    "ceiling": {**c_st, "text": c_text},
                    "after_0_5_4": {
                        **a_st,
                        "seams": run["seams"],
                        "commits": run["commits"],
                        "cuts": run["cuts"],
                        "decode_ms_per_audio_sec": round(run["total_decode_secs"] / total_audio * 1000.0, 1),
                        "slowest_single_decode_secs": round(run["max_single_decode_secs"], 3),
                        "committed_pieces": run["committed_pieces"],
                        "text": run["transcript"],
                    },
                }
                print(
                    f"  rubin [{label}]: CEIL WER={c_st['wer_pct']}% ({c_st['edits']}/{c_st['ref_words']}) -> "
                    f"AFTER WER={a_st['wer_pct']}% ({a_st['edits']}/{a_st['ref_words']}) | "
                    f"seams={run['seams']} cuts={run['cuts']} | "
                    f"{rubin_report[label]['after_0_5_4']['decode_ms_per_audio_sec']} ms/s | "
                    f"slowest={rubin_report[label]['after_0_5_4']['slowest_single_decode_secs']}s"
                )
                print(f"    AFTER: {run['transcript']}")

        # Print (b) THIRD unseen set
        print("\n=== (b) THIRD DISJOINT UNSEEN SET (>= 5 min/lang, never used before) ===", flush=True)
        for lang in ("ru_ru", "en_us"):
            for lvl in ("raw", "minus_24dB"):
                entry = lang_data[lang]["third_unseen"][lvl]
                c = entry["ceiling"]
                a = entry["after_0_5_4"]
                ids = entry["clip_ids"]
                print(
                    f"  {lang} [{lvl:10s}] ({entry['clip_count']} clips, {entry['total_audio_secs']}s, ids {ids[0]}..{ids[-1]}): "
                    f"CEIL={c['wer_pct']:5.2f}% (D={c['deletions']}) | AFTER={a['wer_pct']:5.2f}% "
                    f"(gap={a['gap_from_ceiling']:+5.2f}pt, S={a['substitutions']} D={a['deletions']} I={a['insertions']}) | "
                    f"seams={a['seams']} cuts={a['cuts']} | clause_loss={len(a['clause_losses_ge5_dels'])}"
                )
                for cl in a["clause_losses_ge5_dels"]:
                    print(f"    CLAUSE LOSS id={cl['utt_id']}: ceil_dels={cl['ceiling_deletions']} stream_dels={cl['stream_deletions']}")
                    print(f"      PIECES: {cl['committed_pieces']}")

        # (c) Silence, noise, and speech followed by 3 s / 10 s room noise -> finish
        print("\n=== (c) SILENCE, NOISE & SPEECH-THEN-NOISE HALLUCINATION CHECKS ===", flush=True)
        noise_results = {}
        for name, pcm in make_noise_test_clips():
            res = run_streaming_once(mod, recognizer, pcm, args.model)
            ok = res["transcript"] == "" and res["provisional_count"] == 0 and res["decode_calls"] == 0
            noise_results[name] = {
                "pass": ok,
                "decode_calls": res["decode_calls"],
                "committed": res["transcript"],
                "provisional_nonempty": res["provisional_count"],
            }
            print(f"  {name:24s}: PASS={ok} (decodes={res['decode_calls']}, committed={res['transcript']!r}, prov={res['provisional_count']})")

        # Speech followed by 3 s and 10 s room noise (using 1st saved RU clip & 1st saved EN clip)
        speech_then_noise = {}
        saved_clips = lang_data["ru_ru"]["saved_timing_clips"] + lang_data["en_us"]["saved_timing_clips"]
        sample_ru = next(c for c in saved_clips if c["lang"] == "ru_ru")
        sample_en = next(c for c in saved_clips if c["lang"] == "en_us")
        for sample in (sample_ru, sample_en):
            base_pcm = normalize_pcm_to_rms(Path(sample["pcm_path"]).read_bytes(), 3277.0)
            base_run = run_streaming_once(mod, recognizer, base_pcm, args.model)
            base_words = normalize_words(base_run["transcript"])
            for trail_secs in (3, 10):
                for mode in ("clean_then_noise", "continuous_noise"):
                    key = f"{sample['lang']}_id{sample['utt_id']}_{mode}_{trail_secs}s"
                    if mode == "clean_then_noise":
                        test_pcm = base_pcm + make_room_noise(float(trail_secs), sigma=100.0, seed=500 + trail_secs)
                    else:
                        test_pcm = mix_pcm_with_room_noise(base_pcm, float(trail_secs), noise_rms=100.0, seed=700 + trail_secs)
                    run = run_streaming_once(mod, recognizer, test_pcm, args.model)
                    run_words = normalize_words(run["transcript"])
                    extra_words = max(0, len(run_words) - len(base_words))
                    ok = extra_words == 0
                    speech_then_noise[key] = {
                        "pass": ok,
                        "base_commits": len(base_run["committed_pieces"]),
                        "test_commits": len(run["committed_pieces"]),
                        "base_words": len(base_words),
                        "test_words": len(run_words),
                        "extra_words": extra_words,
                        "base_text": base_run["transcript"],
                        "test_text": run["transcript"],
                        "test_pieces": run["committed_pieces"],
                    }
                    print(
                        f"  {key:44s}: PASS={ok} (commits {len(base_run['committed_pieces'])}->{len(run['committed_pieces'])}, "
                        f"words {len(base_words)}->{len(run_words)}, extra={extra_words})"
                    )
                    if not ok:
                        print(f"    BASE: {base_run['transcript']}")
                        print(f"    TEST: {run['transcript']}")

        # (d) Undistorted sequential timing pass on 5 clips (3 RU + 2 EN)
        print("\n=== (d) SEQUENTIAL TIMING PASS (5 clips, single recognizer, undistorted) ===", flush=True)
        timing_items = []
        tot_audio = tot_dec = slowest = 0.0
        for item in saved_clips:
            pcm = Path(item["pcm_path"]).read_bytes()
            run = run_streaming_once(mod, recognizer, pcm, args.model)
            tot_audio += run["audio_secs"]
            tot_dec += run["total_decode_secs"]
            slowest = max(slowest, run["max_single_decode_secs"])
            timing_items.append({
                "lang": item["lang"],
                "utt_id": item["utt_id"],
                "audio_secs": round(run["audio_secs"], 2),
                "decode_calls": run["decode_calls"],
                "total_decode_secs": round(run["total_decode_secs"], 3),
                "decode_ms_per_audio_sec": round(run["total_decode_secs"] / run["audio_secs"] * 1000.0, 1),
                "slowest_single_decode_secs": round(run["max_single_decode_secs"], 3),
            })
            print(
                f"  {item['lang']} id={item['utt_id']} ({run['audio_secs']:.2f}s): "
                f"{timing_items[-1]['decode_ms_per_audio_sec']} ms/s | "
                f"slowest={timing_items[-1]['slowest_single_decode_secs']}s | calls={run['decode_calls']}"
            )
        timing_summary = {
            "clip_count": len(timing_items),
            "total_audio_secs": round(tot_audio, 2),
            "total_decode_secs": round(tot_dec, 3),
            "decode_ms_per_audio_sec": round(tot_dec / tot_audio * 1000.0, 1) if tot_audio else 0.0,
            "rtf": round(tot_dec / tot_audio, 4) if tot_audio else 0.0,
            "slowest_single_decode_secs": round(slowest, 3),
            "clips": timing_items,
        }
        print(
            f"  OVERALL 5-CLIP TIMING: {timing_summary['decode_ms_per_audio_sec']} ms/s "
            f"(RTF={timing_summary['rtf']}), slowest={timing_summary['slowest_single_decode_secs']}s | "
            f"wall={time.perf_counter() - t_start:.1f}s",
            flush=True,
        )

    full_report = {
        "dataset": "google/fleurs (dev split, CC BY 4.0, natural >=9.0s clips, 3rd disjoint unseen split)",
        "wall_secs": round(time.perf_counter() - t_start, 1),
        "targets": {lang: lang_data[lang]["targets"] for lang in ("en_us", "ru_ru")},
        "rubin_ru": rubin_report,
        "third_unseen": {lang: lang_data[lang]["third_unseen"] for lang in ("ru_ru", "en_us")},
        "silence_noise_60s": noise_results,
        "speech_then_room_noise": speech_then_noise,
        "sequential_timing_5clips": timing_summary,
    }
    if args.json_out is not None:
        args.json_out.write_text(json.dumps(full_report, ensure_ascii=False, indent=2), encoding="utf-8")
        print(f"\nWrote JSON report to {args.json_out}")


if __name__ == "__main__":
    main()
