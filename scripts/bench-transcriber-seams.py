#!/usr/bin/env python3
"""Fair tune/unseen-eval benchmark for Parakeet live-dictation streaming (0.5.3 vs 0.5.4).

Measures on Google FLEURS dev (CC BY 4.0, ru_ru & en_us, fixed sorted-ID selection, >= 9.0 s
natural unaltered clips):
  1. TUNE set (>= 5 min/lang, first sorted >= 9 s IDs):
     Compare baseline 0.5.3 vs 3 candidate 0.5.4 StreamingConfig variants (sequentially so
     ONNX CPU timings are never distorted).
  2. UNSEEN EVAL set (>= 5 min/lang, strictly disjoint next sorted >= 9 s IDs):
     - Raw unaltered single utterances (ceiling vs 0.5.3 vs best/default 0.5.4; goal: <= 3 pt from ceiling, 0 lost clauses)
     - Joined 0 ms gap stream (0.5.3 vs 0.5.4)
     - Loudness ladder on the same unseen clips: normal (-20 dBFS), -12 dB (-32 dBFS),
       -24 dB (-44 dBFS), and light background noise (SNR ~16 dB)
  3. 60-second silence/noise hallucination gate proof:
     - Digital silence (60 s), stationary room noise (60 s), stationary fan noise (60 s) -> 0 text.
  4. Optional Rubin synthetic 69 s Russian file (--rubin-wav).

Audio is streamed in memory and never committed to git.
"""
from __future__ import annotations

import argparse
import array
import contextlib
from dataclasses import asdict, dataclass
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


@dataclass
class Clip:
    utt_id: int
    filename: str
    reference: str
    pcm: bytes

    @property
    def duration_secs(self) -> float:
        return len(self.pcm) / BYTES_PER_SECOND


def load_module_from_source(name: str, source: str):
    with tempfile.NamedTemporaryFile("w", suffix=".py", encoding="utf-8", delete=False) as tmp:
        tmp.write(source)
        tmp_path = Path(tmp.name)
    try:
        spec = importlib.util.spec_from_file_location(name, tmp_path)
        assert spec and spec.loader
        mod = importlib.util.module_from_spec(spec)
        sys.modules[name] = mod
        spec.loader.exec_module(mod)
        return mod
    finally:
        tmp_path.unlink(missing_ok=True)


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


def load_fleurs_tune_and_eval(
    lang: str,
    min_clip_secs: float = 9.0,
    target_per_split_secs: float = 300.0,
) -> tuple[list[Clip], list[Clip]]:
    """Deterministically load two disjoint >= 5 min sets (tune, unseen eval) from Google FLEURS dev (CC BY 4.0)."""
    tsv_url = f"{FLEURS_BASE}/{lang}/dev.tsv"
    req = urllib.request.Request(tsv_url, headers={"User-Agent": "Domios-Transcriber-Bench"})
    with urllib.request.urlopen(req, timeout=30) as r:
        lines = r.read().decode("utf-8").splitlines()

    by_id: dict[int, list[tuple[str, str, float]]] = {}
    for line in lines:
        parts = line.split("\t")
        if len(parts) < 6 or not parts[0].isdigit() or not parts[5].isdigit():
            continue
        uid = int(parts[0])
        fname = parts[1].strip()
        raw_text = parts[2].strip()
        dur = int(parts[5]) / float(RATE)
        if dur >= min_clip_secs and fname and raw_text:
            by_id.setdefault(uid, []).append((fname, raw_text, dur))

    tune_meta: list[tuple[int, str, str]] = []
    eval_meta: list[tuple[int, str, str]] = []
    tune_secs = 0.0
    eval_secs = 0.0
    for uid in sorted(by_id):
        fname, raw_text, dur = sorted(by_id[uid], key=lambda item: item[0])[0]
        if tune_secs < target_per_split_secs:
            tune_meta.append((uid, fname, raw_text))
            tune_secs += dur
        elif eval_secs < target_per_split_secs:
            eval_meta.append((uid, fname, raw_text))
            eval_secs += dur
        else:
            break

    needed = {fname: (uid, raw_text) for uid, fname, raw_text in (tune_meta + eval_meta)}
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

    tune_clips = [collected[f] for _u, f, _t in tune_meta if f in collected]
    eval_clips = [collected[f] for _u, f, _t in eval_meta if f in collected]
    if sum(c.duration_secs for c in tune_clips) < target_per_split_secs * 0.98:
        raise RuntimeError(f"{lang} tune set short: {sum(c.duration_secs for c in tune_clips):.1f}s")
    if sum(c.duration_secs for c in eval_clips) < target_per_split_secs * 0.98:
        raise RuntimeError(f"{lang} eval set short: {sum(c.duration_secs for c in eval_clips):.1f}s")
    return tune_clips, eval_clips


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


def add_light_background_noise(pcm: bytes, noise_rms: float = 180.0, seed: int = 1234) -> bytes:
    """Add stationary low-pass room noise (~180 RMS, ~25 dB below -20 dBFS speech) with 0.5 s lead-in."""
    vals = array.array("h")
    vals.frombytes(pcm)
    if sys.byteorder == "big":
        vals.byteswap()
    rng = random.Random(seed)
    lead = RATE // 2
    total = lead + len(vals)
    state = 0.0
    noise = []
    for _ in range(total):
        state = 0.65 * state + 0.35 * rng.gauss(0.0, 1.0)
        noise.append(state)
    actual_rms = math.sqrt(sum(x * x for x in noise) / len(noise)) or 1.0
    gain = noise_rms / actual_rms
    out = array.array("h")
    for i in range(total):
        sig = vals[i - lead] if i >= lead else 0
        out.append(max(-32768, min(32767, int(round(sig + noise[i] * gain)))))
    if sys.byteorder == "big":
        out.byteswap()
    return out.tobytes()


def make_noise_test_clips() -> list[tuple[str, bytes]]:
    n_samples = RATE * 60
    digital_silence = b"\x00" * (n_samples * 2)

    rng1 = random.Random(42)
    room_vals = [max(-32768, min(32767, int(rng1.gauss(0.0, 100.0)))) for _ in range(n_samples)]
    room_noise = struct.pack(f"<{n_samples}h", *room_vals)

    rng2 = random.Random(99)
    fan_vals = []
    state = 0.0
    for i in range(n_samples):
        state = 0.80 * state + 0.20 * rng2.gauss(0.0, 750.0)
        hum = 70.0 * math.sin(2.0 * math.pi * 120.0 * i / RATE)
        fan_vals.append(max(-32768, min(32767, int(state + hum))))
    fan_noise = struct.pack(f"<{n_samples}h", *fan_vals)
    return [("digital_silence_60s", digital_silence), ("room_noise_60s", room_noise), ("fan_noise_60s", fan_noise)]


class _FakeStdin:
    def __init__(self, buf: io.BytesIO) -> None:
        self.buffer = buf


def _classify_after_cut(mod, pcm: bytes | bytearray, session_floor, config, result) -> str | None:
    if result is None:
        return None
    cut_bytes, forced = result
    if not forced:
        return "natural_pause"
    hard_bytes = int(config.hard_window_secs * BYTES_PER_SECOND)
    if len(pcm) < hard_bytes:
        return "soft"
    rms_steps = mod.step_rms_values(pcm)
    total_steps = len(rms_steps)
    floor_hint = session_floor if session_floor is not None else min(rms_steps)
    speech_ref = mod.speech_reference_rms(rms_steps, floor_hint)
    _, soft_gap_rms = mod.adaptive_thresholds(rms_steps, speech_ref, session_floor)
    tail_steps = mod.KEEP_TAIL_BYTES // mod.STEP_BYTES
    min_soft_steps = int(config.min_soft_commit_secs * 1000) // mod.STEP_MS
    soft_lookback_steps = int(config.soft_lookback_secs * 1000) // mod.STEP_MS
    lo = max(min_soft_steps, total_steps - tail_steps - soft_lookback_steps)
    hi = total_steps - tail_steps - mod.SOFT_GAP_STEPS
    found = mod._find_quietest_span(rms_steps, lo, hi, mod.SOFT_GAP_STEPS)
    if found is not None and found[1] <= soft_gap_rms and found[0] * mod.STEP_BYTES == cut_bytes:
        return "soft"
    return "hard"


def run_streaming_once(mod, recognizer, raw_pcm: bytes, model_dir: Path, config=None) -> dict:
    frames = bytearray()
    step = mod.FRAME_BYTES
    for offset in range(0, len(raw_pcm), step):
        chunk = raw_pcm[offset:offset + step]
        frames.extend(struct.pack("<I", len(chunk)) + chunk)
    frames.extend(struct.pack("<I", 0))

    orig_worker = mod.worker
    orig_decode_raw = mod.decode_raw
    orig_find_cut = getattr(mod, "find_segment_cut", None)
    orig_stdin = sys.stdin

    decode_times: list[float] = []
    cut_counts = {"natural_pause": 0, "soft": 0, "hard": 0}
    has_config = config is not None and orig_find_cut is not None

    def timed_decode_raw(rec, pcm, sample_rate=RATE, **kwargs):
        t0 = time.perf_counter()
        out = orig_decode_raw(rec, pcm, sample_rate=sample_rate, **kwargs)
        decode_times.append(time.perf_counter() - t0)
        return out

    def tracked_find_cut(pcm, session_floor=None, cfg=None):
        active_cfg = cfg if cfg is not None else config
        res = orig_find_cut(pcm, session_floor, active_cfg)
        kind = _classify_after_cut(mod, pcm, session_floor, active_cfg, res)
        if kind is not None:
            cut_counts[kind] += 1
        return res

    mod.worker = lambda _m: recognizer
    mod.decode_raw = timed_decode_raw
    if has_config:
        mod.find_segment_cut = tracked_find_cut
    sys.stdin = _FakeStdin(io.BytesIO(frames))
    stdout = io.StringIO()
    try:
        with contextlib.redirect_stdout(stdout):
            if has_config:
                mod.streaming(model_dir, (), config)
            else:
                mod.streaming(model_dir)
    finally:
        mod.worker = orig_worker
        mod.decode_raw = orig_decode_raw
        if orig_find_cut is not None:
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
        "cuts": cut_counts if has_config else None,
        "decode_calls": len(decode_times),
        "total_decode_secs": total_decode,
        "max_single_decode_secs": max(decode_times) if decode_times else 0.0,
        "committed_pieces": committed_pieces,
        "provisional_count": len(provisional_pieces),
        "transcript": transcript,
    }


def evaluate_ceiling(clips: list[Clip], mod_after, recognizer) -> tuple[dict, list[tuple[str, dict]]]:
    total_audio = sum(c.duration_secs for c in clips)
    ref_tot = edits = subs = dels = ins = 0
    dec_tot = max_dec = 0.0
    per_clip: list[tuple[str, dict]] = []
    for clip in clips:
        t0 = time.perf_counter()
        text = mod_after.decode_raw(recognizer, clip.pcm)
        dt = time.perf_counter() - t0
        st = edit_stats(clip.reference, text)
        per_clip.append((text, st))
        ref_tot += st["ref_words"]
        edits += st["edits"]
        subs += st["substitutions"]
        dels += st["deletions"]
        ins += st["insertions"]
        dec_tot += dt
        max_dec = max(max_dec, dt)
    summary = {
        "wer_pct": round((edits / ref_tot * 100.0), 2) if ref_tot else 0.0,
        "ref_words": ref_tot,
        "edits": edits,
        "substitutions": subs,
        "deletions": dels,
        "insertions": ins,
        "total_decode_secs": round(dec_tot, 3),
        "decode_ms_per_audio_sec": round((dec_tot / total_audio) * 1000.0, 1),
        "rtf": round(dec_tot / total_audio, 4),
        "slowest_single_decode_secs": round(max_dec, 3),
    }
    return summary, per_clip


def evaluate_single_variant(
    clips: list[Clip],
    mod,
    recognizer,
    model_dir: Path,
    config=None,
    baseline_per_clip: list[tuple[str, dict]] | None = None,
    ceiling_per_clip: list[tuple[str, dict]] | None = None,
) -> tuple[dict, list[tuple[str, dict]]]:
    total_audio = sum(c.duration_secs for c in clips)
    ref_tot = edits = subs = dels = ins = seams = commits = calls = 0
    dec_tot = max_dec = 0.0
    cuts = {"natural_pause": 0, "soft": 0, "hard": 0}
    per_clip: list[tuple[str, dict]] = []
    better = worse = same = 0
    worse_clips: list[dict] = []
    clause_loss_clips: list[dict] = []

    for idx, clip in enumerate(clips):
        run = run_streaming_once(mod, recognizer, clip.pcm, model_dir, config=config)
        st = edit_stats(clip.reference, run["transcript"])
        per_clip.append((run["transcript"], st))
        ref_tot += st["ref_words"]
        edits += st["edits"]
        subs += st["substitutions"]
        dels += st["deletions"]
        ins += st["insertions"]
        seams += run["seams"]
        commits += run["commits"]
        calls += run["decode_calls"]
        dec_tot += run["total_decode_secs"]
        max_dec = max(max_dec, run["max_single_decode_secs"])
        if run["cuts"]:
            for k, v in run["cuts"].items():
                cuts[k] += v

        if ceiling_per_clip is not None:
            c_text, c_st = ceiling_per_clip[idx]
            if st["deletions"] - c_st["deletions"] >= 5:
                clause_loss_clips.append({
                    "utt_id": clip.utt_id,
                    "filename": clip.filename,
                    "ceiling_deletions": c_st["deletions"],
                    "stream_deletions": st["deletions"],
                    "reference": clip.reference,
                    "ceiling_text": c_text,
                    "stream_text": run["transcript"],
                })

        if baseline_per_clip is not None:
            b_text, b_st = baseline_per_clip[idx]
            if st["edits"] < b_st["edits"]:
                better += 1
            elif st["edits"] > b_st["edits"]:
                worse += 1
                c_ed = ceiling_per_clip[idx][1]["edits"] if ceiling_per_clip else None
                worse_clips.append({
                    "utt_id": clip.utt_id,
                    "filename": clip.filename,
                    "duration_secs": round(clip.duration_secs, 2),
                    "ceiling_edits": c_ed,
                    "before_edits": b_st["edits"],
                    "after_edits": st["edits"],
                    "cuts": run["cuts"],
                    "reference": clip.reference,
                    "before_text": b_text,
                    "after_text": run["transcript"],
                })
            else:
                same += 1

    summary = {
        "wer_pct": round((edits / ref_tot * 100.0), 2) if ref_tot else 0.0,
        "ref_words": ref_tot,
        "edits": edits,
        "substitutions": subs,
        "deletions": dels,
        "insertions": ins,
        "seams": seams,
        "commits": commits,
        "cuts": cuts if config is not None else None,
        "decode_calls": calls,
        "total_decode_secs": round(dec_tot, 3),
        "decode_ms_per_audio_sec": round((dec_tot / total_audio) * 1000.0, 1),
        "rtf": round(dec_tot / total_audio, 4),
        "slowest_single_decode_secs": round(max_dec, 3),
        "clause_losses_ge5_dels": clause_loss_clips,
    }
    if baseline_per_clip is not None:
        summary["clip_deltas"] = {"better": better, "worse": worse, "same": same}
        summary["worse_clips"] = worse_clips
    return summary, per_clip


def evaluate_joined_zero_gap(clips: list[Clip], mod_before, mod_after, recognizer, model_dir: Path, config) -> dict:
    joined_pcm = b"".join(c.pcm for c in clips)
    joined_ref = " ".join(c.reference for c in clips)
    total_audio = len(joined_pcm) / BYTES_PER_SECOND
    b_run = run_streaming_once(mod_before, recognizer, joined_pcm, model_dir, config=None)
    a_run = run_streaming_once(mod_after, recognizer, joined_pcm, model_dir, config=config)
    b_st = edit_stats(joined_ref, b_run["transcript"])
    a_st = edit_stats(joined_ref, a_run["transcript"])
    return {
        "clip_count": len(clips),
        "total_audio_secs": round(total_audio, 2),
        "before_0_5_3": {
            **b_st,
            "seams": b_run["seams"],
            "decode_ms_per_audio_sec": round((b_run["total_decode_secs"] / total_audio) * 1000.0, 1),
            "slowest_single_decode_secs": round(b_run["max_single_decode_secs"], 3),
        },
        "after_0_5_4": {
            **a_st,
            "seams": a_run["seams"],
            "cuts": a_run["cuts"],
            "decode_ms_per_audio_sec": round((a_run["total_decode_secs"] / total_audio) * 1000.0, 1),
            "slowest_single_decode_secs": round(a_run["max_single_decode_secs"], 3),
        },
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="Fair tune + unseen-eval Parakeet streaming benchmark.")
    parser.add_argument("--model", required=True, type=Path, help="Path to installed Parakeet v3 model dir")
    parser.add_argument("--rubin-wav", type=Path, default=None, help="Path to Rubin speech-60s-ru.wav")
    parser.add_argument("--baseline-ref", default="5ceaf27", help="Git ref for baseline 0.5.3 parakeet.py")
    parser.add_argument("--min-clip-secs", type=float, default=9.0, help="Min natural utterance length (s)")
    parser.add_argument("--target-secs", type=float, default=300.0, help="Min duration per language per split (s)")
    parser.add_argument("--json-out", type=Path, default=None, help="Optional JSON report path")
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

    # 1. Silence / room noise / fan noise hallucination proof (60 s each)
    print("\n=== 1. SILENCE / NOISE HALLUCINATION PROOF (60 s each) ===", flush=True)
    noise_results = {}
    for name, pcm in make_noise_test_clips():
        res = run_streaming_once(mod_after, recognizer, pcm, args.model, config=mod_after.DEFAULT_STREAM_CONFIG)
        ok = res["transcript"] == "" and res["provisional_count"] == 0 and res["decode_calls"] == 0
        noise_results[name] = {
            "pass": ok,
            "decode_calls": res["decode_calls"],
            "committed_chars": len(res["transcript"]),
            "provisional_nonempty": res["provisional_count"],
        }
        print(f"  {name}: PASS={ok} (decodes={res['decode_calls']}, committed={res['transcript']!r}, prov={res['provisional_count']})")

    # Load disjoint TUNE and UNSEEN EVAL sets for RU and EN
    splits: dict[str, tuple[list[Clip], list[Clip]]] = {}
    for lang in ["ru_ru", "en_us"]:
        print(f"\nFetching Google FLEURS {lang} dev (CC BY 4.0, disjoint tune + unseen eval >= {args.target_secs}s each) ...", flush=True)
        splits[lang] = load_fleurs_tune_and_eval(lang, min_clip_secs=args.min_clip_secs, target_per_split_secs=args.target_secs)
        t_clips, e_clips = splits[lang]
        print(
            f"  {lang}: tune={len(t_clips)} clips ({sum(c.duration_secs for c in t_clips):.1f}s, ids {t_clips[0].utt_id}..{t_clips[-1].utt_id}) | "
            f"eval={len(e_clips)} clips ({sum(c.duration_secs for c in e_clips):.1f}s, ids {e_clips[0].utt_id}..{e_clips[-1].utt_id})"
        )

    # 2. Compare 3 candidate StreamingConfig variants on TUNE set
    variants = [
        ("v1_default_med6_soft10_hard14", mod_after.DEFAULT_STREAM_CONFIG),
        ("v2_longer_med8_soft11_hard15", mod_after.StreamingConfig(
            min_pause_commit_secs=8.0, medium_pause_ms=700, long_pause_ms=1200,
            soft_window_secs=11.0, hard_window_secs=15.0, min_soft_commit_secs=6.0, min_hard_commit_secs=8.0,
        )),
        ("v3_shorter_med5_soft9_hard13", mod_after.StreamingConfig(
            min_pause_commit_secs=5.0, medium_pause_ms=600, long_pause_ms=1000,
            soft_window_secs=9.0, hard_window_secs=13.0, min_soft_commit_secs=4.5, min_hard_commit_secs=6.5,
        )),
    ]

    print("\n=== 2. TUNE SET VARIANT COMPARISON (single >=9s natural unaltered clips) ===", flush=True)
    tune_report: dict[str, dict] = {}
    variant_scores: dict[str, list[float]] = {name: [] for name, _ in variants}
    variant_slowest: dict[str, float] = {name: 0.0 for name, _ in variants}
    for lang in ["ru_ru", "en_us"]:
        t_clips = splits[lang][0]
        c_sum, c_per = evaluate_ceiling(t_clips, mod_after, recognizer)
        b_sum, b_per = evaluate_single_variant(t_clips, mod_before, recognizer, args.model, config=None, ceiling_per_clip=c_per)
        print(f"\n  [{lang} TUNE] CEILING WER={c_sum['wer_pct']}% | BEFORE (0.5.3) WER={b_sum['wer_pct']}% (D={b_sum['deletions']}, seams={b_sum['seams']})")
        lang_vars = {}
        for vname, cfg in variants:
            v_sum, _ = evaluate_single_variant(t_clips, mod_after, recognizer, args.model, config=cfg, baseline_per_clip=b_per, ceiling_per_clip=c_per)
            gap = round(v_sum["wer_pct"] - c_sum["wer_pct"], 2)
            variant_scores[vname].append(v_sum["wer_pct"])
            variant_slowest[vname] = max(variant_slowest[vname], v_sum["slowest_single_decode_secs"])
            lang_vars[vname] = {"config": asdict(cfg), "gap_from_ceiling": gap, **v_sum}
            print(
                f"    {vname:30s}: WER={v_sum['wer_pct']:5.2f}% (gap={gap:+5.2f}pt, D={v_sum['deletions']}) | "
                f"seams={v_sum['seams']} cuts={v_sum['cuts']} | {v_sum['decode_ms_per_audio_sec']} ms/s | "
                f"slowest={v_sum['slowest_single_decode_secs']}s | clause_loss={len(v_sum['clause_losses_ge5_dels'])}"
            )
        tune_report[lang] = {"ceiling": c_sum, "before_0_5_3": b_sum, "variants": lang_vars}

    eligible = [(sum(variant_scores[n]) / len(variant_scores[n]), variant_slowest[n], n, cfg) for n, cfg in variants]
    under_budget = [x for x in eligible if x[1] <= 1.5]
    best_entry = min(under_budget or eligible, key=lambda x: (x[0], x[1]))
    winner_name, winner_cfg = best_entry[2], best_entry[3]
    print(f"\n  >> Selected on TUNE: {winner_name} (mean RU+EN WER={best_entry[0]:.2f}%, slowest={best_entry[1]}s)", flush=True)

    # 3. UNSEEN EVAL set (raw + 0 ms joined + loudness ladder: normal, -12 dB, -24 dB, light noise)
    print(f"\n=== 3. UNSEEN EVAL SET ({winner_name}, disjoint sorted IDs >= 5 min/lang) ===", flush=True)
    eval_report: dict[str, dict] = {}
    for lang in ["ru_ru", "en_us"]:
        e_clips = splits[lang][1]
        c_sum, c_per = evaluate_ceiling(e_clips, mod_after, recognizer)
        b_sum, b_per = evaluate_single_variant(e_clips, mod_before, recognizer, args.model, config=None, ceiling_per_clip=c_per)
        a_sum, _ = evaluate_single_variant(e_clips, mod_after, recognizer, args.model, config=winner_cfg, baseline_per_clip=b_per, ceiling_per_clip=c_per)
        gap_raw = round(a_sum["wer_pct"] - c_sum["wer_pct"], 2)
        print(f"\n  [{lang} UNSEEN RAW] ({len(e_clips)} clips, {sum(c.duration_secs for c in e_clips):.1f}s)")
        print(f"    CEILING      : WER={c_sum['wer_pct']:5.2f}% (S={c_sum['substitutions']} D={c_sum['deletions']} I={c_sum['insertions']} / {c_sum['ref_words']}) | slowest={c_sum['slowest_single_decode_secs']}s")
        print(f"    BEFORE 0.5.3 : WER={b_sum['wer_pct']:5.2f}% (S={b_sum['substitutions']} D={b_sum['deletions']} I={b_sum['insertions']}) | seams={b_sum['seams']} | {b_sum['decode_ms_per_audio_sec']} ms/s | slowest={b_sum['slowest_single_decode_secs']}s")
        print(f"    AFTER  0.5.4 : WER={a_sum['wer_pct']:5.2f}% (gap={gap_raw:+5.2f}pt, S={a_sum['substitutions']} D={a_sum['deletions']} I={a_sum['insertions']}) | seams={a_sum['seams']} cuts={a_sum['cuts']} | {a_sum['decode_ms_per_audio_sec']} ms/s | slowest={a_sum['slowest_single_decode_secs']}s")
        print(f"    Deltas: {a_sum['clip_deltas']} | clause_losses(>=5 dels vs ceiling)={len(a_sum['clause_losses_ge5_dels'])}")
        for item in a_sum["worse_clips"]:
            print(f"      WORSE id={item['utt_id']} ({item['duration_secs']}s) ceiling={item['ceiling_edits']} before={item['before_edits']} -> after={item['after_edits']} cuts={item['cuts']}")
            print(f"        REF   : {item['reference']}")
            print(f"        BEFORE: {item['before_text']}")
            print(f"        AFTER : {item['after_text']}")

        joined = evaluate_joined_zero_gap(e_clips, mod_before, mod_after, recognizer, args.model, winner_cfg)
        print(
            f"    JOINED 0ms   : BEFORE {joined['before_0_5_3']['wer_pct']}% (seams={joined['before_0_5_3']['seams']}) -> "
            f"AFTER {joined['after_0_5_4']['wer_pct']}% (seams={joined['after_0_5_4']['seams']}, cuts={joined['after_0_5_4']['cuts']}, "
            f"{joined['after_0_5_4']['decode_ms_per_audio_sec']} ms/s, slowest={joined['after_0_5_4']['slowest_single_decode_secs']}s)"
        )

        # Loudness & light noise ladder on the same unseen eval clips
        norm_clips = [Clip(c.utt_id, c.filename, c.reference, normalize_pcm_to_rms(c.pcm, 3277.0)) for c in e_clips]
        m12_clips = [Clip(c.utt_id, c.filename, c.reference, scale_pcm_db(c.pcm, -12.0)) for c in norm_clips]
        m24_clips = [Clip(c.utt_id, c.filename, c.reference, scale_pcm_db(c.pcm, -24.0)) for c in norm_clips]
        noisy_clips = [Clip(c.utt_id, c.filename, c.reference, add_light_background_noise(c.pcm, 180.0, seed=1000 + c.utt_id)) for c in norm_clips]

        ladder = {}
        for lname, lclips, run_before in [
            ("normal_m20dbfs", norm_clips, False),
            ("minus_12dB", m12_clips, False),
            ("minus_24dB", m24_clips, True),
            ("light_noise", noisy_clips, False),
        ]:
            lc_sum, lc_per = evaluate_ceiling(lclips, mod_after, recognizer)
            la_sum, _ = evaluate_single_variant(lclips, mod_after, recognizer, args.model, config=winner_cfg, ceiling_per_clip=lc_per)
            lgap = round(la_sum["wer_pct"] - lc_sum["wer_pct"], 2)
            entry = {"ceiling": lc_sum, "after_0_5_4": la_sum, "gap_from_ceiling": lgap}
            extra = ""
            if run_before:
                lb_sum, _ = evaluate_single_variant(lclips, mod_before, recognizer, args.model, config=None, ceiling_per_clip=lc_per)
                entry["before_0_5_3"] = lb_sum
                extra = f" | BEFORE 0.5.3={lb_sum['wer_pct']}% (D={lb_sum['deletions']})"
            ladder[lname] = entry
            print(
                f"    LOUDNESS {lname:14s}: CEILING={lc_sum['wer_pct']:5.2f}% | AFTER={la_sum['wer_pct']:5.2f}% "
                f"(gap={lgap:+5.2f}pt, D={la_sum['deletions']}, clause_loss={len(la_sum['clause_losses_ge5_dels'])}, "
                f"slowest={la_sum['slowest_single_decode_secs']}s){extra}"
            )

        eval_report[lang] = {
            "clip_ids": [c.utt_id for c in e_clips],
            "raw_single": {"ceiling": c_sum, "before_0_5_3": b_sum, "after_0_5_4": a_sum, "gap_from_ceiling": gap_raw},
            "joined_0ms_gap": joined,
            "loudness_ladder": ladder,
        }

    # 4. Rubin synthetic RU file
    rubin_report = None
    if args.rubin_wav is not None:
        pcm = read_wav_pcm16(args.rubin_wav.read_bytes())
        total_audio = len(pcm) / BYTES_PER_SECOND
        whole_text = mod_after.decode_raw(recognizer, pcm)
        b_run = run_streaming_once(mod_before, recognizer, pcm, args.model, config=None)
        a_run = run_streaming_once(mod_after, recognizer, pcm, args.model, config=winner_cfg)
        c_st = edit_stats(RUBIN_REFERENCE, whole_text)
        b_st = edit_stats(RUBIN_REFERENCE, b_run["transcript"])
        a_st = edit_stats(RUBIN_REFERENCE, a_run["transcript"])
        rubin_report = {
            "file": args.rubin_wav.name,
            "total_audio_secs": round(total_audio, 2),
            "ceiling": {**c_st, "transcript": whole_text},
            "before_0_5_3": {**b_st, "seams": b_run["seams"], "decode_ms_per_audio_sec": round(b_run["total_decode_secs"] / total_audio * 1000.0, 1), "slowest_single_decode_secs": round(b_run["max_single_decode_secs"], 3), "transcript": b_run["transcript"]},
            "after_0_5_4": {**a_st, "seams": a_run["seams"], "cuts": a_run["cuts"], "decode_ms_per_audio_sec": round(a_run["total_decode_secs"] / total_audio * 1000.0, 1), "slowest_single_decode_secs": round(a_run["max_single_decode_secs"], 3), "transcript": a_run["transcript"]},
        }
        print(f"\n=== 4. RUBIN SYNTHETIC RU ({args.rubin_wav.name}, {total_audio:.2f}s) ===")
        print(f"  CEILING      : WER={c_st['wer_pct']}% ({c_st['edits']}/{c_st['ref_words']})")
        print(f"  BEFORE 0.5.3 : WER={b_st['wer_pct']}% | seams={b_run['seams']} | {rubin_report['before_0_5_3']['decode_ms_per_audio_sec']} ms/s")
        print(f"  AFTER  0.5.4 : WER={a_st['wer_pct']}% | seams={a_run['seams']} cuts={a_run['cuts']} | {rubin_report['after_0_5_4']['decode_ms_per_audio_sec']} ms/s | slowest={rubin_report['after_0_5_4']['slowest_single_decode_secs']}s")
        print("  AFTER transcript:", a_run["transcript"])

    full_report = {
        "baseline_ref": args.baseline_ref,
        "dataset": "google/fleurs (dev split, CC BY 4.0, natural >=9.0s clips)",
        "winner_on_tune": {"name": winner_name, "config": asdict(winner_cfg)},
        "silence_noise_60s": noise_results,
        "tune": tune_report,
        "unseen_eval": eval_report,
        "rubin_ru": rubin_report,
    }
    if args.json_out is not None:
        args.json_out.write_text(json.dumps(full_report, ensure_ascii=False, indent=2), encoding="utf-8")
        print(f"\nWrote detailed JSON results to {args.json_out}")


if __name__ == "__main__":
    main()
