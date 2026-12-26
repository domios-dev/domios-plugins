#!/usr/bin/env python3
"""Fair benchmark of Parakeet live-dictation streaming word seams (before 0.5.3 vs after 0.5.4).

Measures Word Error Rate (WER), whole-clip ceiling WER, seam/cut counts, per-clip
better/worse/same counts, slowest single decode, and total decode time per second of audio on:

  1. Main measurement (per language, >= 5 minutes each, fixed deterministic sorted-ID selection):
     Single natural utterances >= 9.0 s from Google FLEURS dev (CC BY 4.0: ru_ru and en_us),
     each streamed ALONE as raw unaltered 16 kHz mono PCM16 WAV (nothing trimmed, nothing inserted).
  2. Secondary measurement (per language):
     The exact same selected utterances concatenated with 0 ms gap (no inserted silence).
  3. Optional synthetic Rubin 69 s Russian file (--rubin-wav).

Audio is streamed into memory (never committed to git).
Run on ROG using the Transcriber private runtime Python (with sherpa_onnx installed):

    <runtime_python> scripts/bench-transcriber-seams.py \
        --model <path/to/parakeet-tdt-0.6b-v3-int8-a42a35d6e5fb> \
        --rubin-wav <path/to/speech-60s-ru.wav> \
        --json-out bench-word-seams.json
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
RUBIN_SENTENCES = [
    "Первое предложение проверки длинной диктовки на русском языке.",
    "Второе предложение идет после спокойной паузы в две с половиной секунды.",
    "Третье предложение проверяет, что ранние слова не стираются при продолжении речи.",
    "Четвертое предложение рассказывает про сборку приложения на телефоне и проверку связи.",
    "Пятое предложение должно спокойно дождаться конца следующей длинной паузы.",
    "Шестое предложение подтверждает, что все шесть фрагментов соединились в один черновик.",
    "Седьмое предложение завершает минутную запись и ни одно слово не должно пропасть.",
]
RUBIN_REFERENCE = " ".join(RUBIN_SENTENCES)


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
    fmt_tag = None
    channels = None
    sample_rate = None
    bits = None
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


def load_fleurs_clips(
    lang: str,
    min_clip_secs: float = 9.0,
    target_total_secs: float = 300.0,
) -> list[Clip]:
    """Deterministically select natural >= min_clip_secs utterances from Google FLEURS dev (CC BY 4.0).

    Selection rule: sorted by numeric utterance ID ascending, first sorted filename per ID,
    until cumulative duration reaches >= target_total_secs. Raw WAV audio is kept unaltered.
    """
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

    selected_meta: list[tuple[int, str, str]] = []
    planned_secs = 0.0
    for uid in sorted(by_id):
        fname, raw_text, dur = sorted(by_id[uid], key=lambda item: item[0])[0]
        selected_meta.append((uid, fname, raw_text))
        planned_secs += dur
        if planned_secs >= target_total_secs:
            break

    needed = {fname: (uid, raw_text) for uid, fname, raw_text in selected_meta}
    collected: dict[str, Clip] = {}
    tar_url = f"{FLEURS_BASE}/{lang}/audio/dev.tar.gz"
    req_tar = urllib.request.Request(tar_url, headers={"User-Agent": "Domios-Transcriber-Bench"})
    with urllib.request.urlopen(req_tar, timeout=120) as resp:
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

    ordered = [collected[fname] for _uid, fname, _txt in selected_meta if fname in collected]
    if sum(c.duration_secs for c in ordered) < target_total_secs * 0.98:
        raise RuntimeError(
            f"{lang}: collected only {sum(c.duration_secs for c in ordered):.1f}s (< {target_total_secs}s)"
        )
    return ordered


def load_wav_pcm(path: Path) -> bytes:
    return read_wav_pcm16(path.read_bytes())


class _FakeStdin:
    def __init__(self, buf: io.BytesIO) -> None:
        self.buffer = buf


def _classify_after_cut(mod, pcm: bytes | bytearray, result) -> str | None:
    if result is None:
        return None
    cut_bytes, forced = result
    if not forced:
        return "natural_pause"
    if len(pcm) < mod.HARD_WINDOW_BYTES:
        return "soft"
    rms_steps = mod.step_rms_values(pcm)
    total_steps = len(rms_steps)
    speech_ref = mod.speech_reference_rms(rms_steps)
    _, soft_gap_rms = mod.adaptive_thresholds(speech_ref)
    tail_steps = mod.KEEP_TAIL_BYTES // mod.STEP_BYTES
    lo = max(mod.MIN_SOFT_COMMIT_BYTES // mod.STEP_BYTES, total_steps - tail_steps - mod.SOFT_LOOKBACK_STEPS)
    hi = total_steps - tail_steps - mod.SOFT_GAP_STEPS
    found = mod._find_quietest_span(rms_steps, lo, hi, mod.SOFT_GAP_STEPS)
    if found is not None and found[1] <= soft_gap_rms and found[0] * mod.STEP_BYTES == cut_bytes:
        return "soft"
    return "hard"


def run_streaming_once(mod, recognizer, raw_pcm: bytes, model_dir: Path, track_cut_kinds: bool = False) -> dict:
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

    def timed_decode_raw(rec, pcm, sample_rate=RATE):
        t0 = time.perf_counter()
        out = orig_decode_raw(rec, pcm, sample_rate=sample_rate)
        decode_times.append(time.perf_counter() - t0)
        return out

    def tracked_find_cut(pcm):
        res = orig_find_cut(pcm)
        kind = _classify_after_cut(mod, pcm, res)
        if kind is not None:
            cut_counts[kind] += 1
        return res

    mod.worker = lambda _m: recognizer
    mod.decode_raw = timed_decode_raw
    if track_cut_kinds and orig_find_cut is not None:
        mod.find_segment_cut = tracked_find_cut
    sys.stdin = _FakeStdin(io.BytesIO(frames))
    stdout = io.StringIO()
    try:
        with contextlib.redirect_stdout(stdout):
            mod.streaming(model_dir)
    finally:
        mod.worker = orig_worker
        mod.decode_raw = orig_decode_raw
        if orig_find_cut is not None:
            mod.find_segment_cut = orig_find_cut
        sys.stdin = orig_stdin

    lines = [json.loads(line) for line in stdout.getvalue().splitlines() if line.strip()]
    committed_pieces = [ln["committed"] for ln in lines if ln.get("committed")]
    transcript = " ".join(committed_pieces)
    audio_secs = len(raw_pcm) / BYTES_PER_SECOND
    total_decode = sum(decode_times)
    return {
        "audio_secs": audio_secs,
        "commits": len(committed_pieces),
        "seams": max(0, len(committed_pieces) - 1),
        "cuts": cut_counts if track_cut_kinds else None,
        "decode_calls": len(decode_times),
        "total_decode_secs": total_decode,
        "max_single_decode_secs": max(decode_times) if decode_times else 0.0,
        "committed_pieces": committed_pieces,
        "transcript": transcript,
    }


def evaluate_single_clips(
    lang: str,
    clips: list[Clip],
    mod_before,
    mod_after,
    recognizer,
    model_dir: Path,
) -> dict:
    total_audio = sum(c.duration_secs for c in clips)
    agg = {
        "ceiling": {"ref": 0, "edits": 0, "subs": 0, "dels": 0, "ins": 0, "decode_secs": 0.0, "max_decode": 0.0},
        "before": {
            "ref": 0, "edits": 0, "subs": 0, "dels": 0, "ins": 0,
            "seams": 0, "commits": 0, "decode_calls": 0, "decode_secs": 0.0, "max_decode": 0.0,
        },
        "after": {
            "ref": 0, "edits": 0, "subs": 0, "dels": 0, "ins": 0,
            "seams": 0, "commits": 0, "decode_calls": 0, "decode_secs": 0.0, "max_decode": 0.0,
            "cuts": {"natural_pause": 0, "soft": 0, "hard": 0},
        },
    }
    better = 0
    worse = 0
    same = 0
    worse_clips: list[dict] = []

    for clip in clips:
        t0 = time.perf_counter()
        ceiling_text = mod_after.decode_raw(recognizer, clip.pcm)
        ceiling_dt = time.perf_counter() - t0
        c_stat = edit_stats(clip.reference, ceiling_text)

        b_run = run_streaming_once(mod_before, recognizer, clip.pcm, model_dir, track_cut_kinds=False)
        b_stat = edit_stats(clip.reference, b_run["transcript"])

        a_run = run_streaming_once(mod_after, recognizer, clip.pcm, model_dir, track_cut_kinds=True)
        a_stat = edit_stats(clip.reference, a_run["transcript"])

        agg["ceiling"]["ref"] += c_stat["ref_words"]
        agg["ceiling"]["edits"] += c_stat["edits"]
        agg["ceiling"]["subs"] += c_stat["substitutions"]
        agg["ceiling"]["dels"] += c_stat["deletions"]
        agg["ceiling"]["ins"] += c_stat["insertions"]
        agg["ceiling"]["decode_secs"] += ceiling_dt
        agg["ceiling"]["max_decode"] = max(agg["ceiling"]["max_decode"], ceiling_dt)

        for key, run, st in [("before", b_run, b_stat), ("after", a_run, a_stat)]:
            agg[key]["ref"] += st["ref_words"]
            agg[key]["edits"] += st["edits"]
            agg[key]["subs"] += st["substitutions"]
            agg[key]["dels"] += st["deletions"]
            agg[key]["ins"] += st["insertions"]
            agg[key]["seams"] += run["seams"]
            agg[key]["commits"] += run["commits"]
            agg[key]["decode_calls"] += run["decode_calls"]
            agg[key]["decode_secs"] += run["total_decode_secs"]
            agg[key]["max_decode"] = max(agg[key]["max_decode"], run["max_single_decode_secs"])
        for kind, count in a_run["cuts"].items():
            agg["after"]["cuts"][kind] += count

        if a_stat["edits"] < b_stat["edits"]:
            better += 1
        elif a_stat["edits"] > b_stat["edits"]:
            worse += 1
            worse_clips.append({
                "utt_id": clip.utt_id,
                "filename": clip.filename,
                "duration_secs": round(clip.duration_secs, 2),
                "reference": clip.reference,
                "ceiling_text": ceiling_text,
                "ceiling_edits": c_stat["edits"],
                "before_text": b_run["transcript"],
                "before_edits": b_stat["edits"],
                "after_text": a_run["transcript"],
                "after_edits": a_stat["edits"],
                "after_cuts": a_run["cuts"],
            })
        else:
            same += 1

    def summarize(bucket: dict, include_stream: bool) -> dict:
        wer_pct = round((bucket["edits"] / bucket["ref"] * 100.0), 2) if bucket["ref"] else 0.0
        out = {
            "wer_pct": wer_pct,
            "ref_words": bucket["ref"],
            "edits": bucket["edits"],
            "substitutions": bucket["subs"],
            "deletions": bucket["dels"],
            "insertions": bucket["ins"],
            "total_decode_secs": round(bucket["decode_secs"], 3),
            "decode_ms_per_audio_sec": round((bucket["decode_secs"] / total_audio) * 1000.0, 1),
            "rtf": round(bucket["decode_secs"] / total_audio, 4),
            "slowest_single_decode_secs": round(bucket["max_decode"], 3),
        }
        if include_stream:
            out["seams"] = bucket["seams"]
            out["commits"] = bucket["commits"]
            out["decode_calls"] = bucket["decode_calls"]
            if "cuts" in bucket:
                out["cuts"] = bucket["cuts"]
        return out

    return {
        "lang": lang,
        "dataset": "google/fleurs (dev split, CC BY 4.0, natural >=9.0s clips, raw unaltered)",
        "clip_count": len(clips),
        "total_audio_secs": round(total_audio, 2),
        "clip_ids": [c.utt_id for c in clips],
        "ceiling_whole_clip": summarize(agg["ceiling"], include_stream=False),
        "before_0_5_3": summarize(agg["before"], include_stream=True),
        "after_0_5_4": summarize(agg["after"], include_stream=True),
        "clip_deltas": {"better": better, "worse": worse, "same": same},
        "worse_clips": worse_clips,
    }


def evaluate_joined_zero_gap(
    lang: str,
    clips: list[Clip],
    mod_before,
    mod_after,
    recognizer,
    model_dir: Path,
) -> dict:
    joined_pcm = b"".join(c.pcm for c in clips)
    joined_ref = " ".join(c.reference for c in clips)
    total_audio = len(joined_pcm) / BYTES_PER_SECOND
    b_run = run_streaming_once(mod_before, recognizer, joined_pcm, model_dir, track_cut_kinds=False)
    a_run = run_streaming_once(mod_after, recognizer, joined_pcm, model_dir, track_cut_kinds=True)
    b_stat = edit_stats(joined_ref, b_run["transcript"])
    a_stat = edit_stats(joined_ref, a_run["transcript"])
    return {
        "lang": lang,
        "mode": "joined_0ms_gap",
        "clip_count": len(clips),
        "total_audio_secs": round(total_audio, 2),
        "before_0_5_3": {
            **b_stat,
            "seams": b_run["seams"],
            "commits": b_run["commits"],
            "decode_calls": b_run["decode_calls"],
            "total_decode_secs": round(b_run["total_decode_secs"], 3),
            "decode_ms_per_audio_sec": round((b_run["total_decode_secs"] / total_audio) * 1000.0, 1),
            "rtf": round(b_run["total_decode_secs"] / total_audio, 4),
            "slowest_single_decode_secs": round(b_run["max_single_decode_secs"], 3),
        },
        "after_0_5_4": {
            **a_stat,
            "seams": a_run["seams"],
            "commits": a_run["commits"],
            "cuts": a_run["cuts"],
            "decode_calls": a_run["decode_calls"],
            "total_decode_secs": round(a_run["total_decode_secs"], 3),
            "decode_ms_per_audio_sec": round((a_run["total_decode_secs"] / total_audio) * 1000.0, 1),
            "rtf": round(a_run["total_decode_secs"] / total_audio, 4),
            "slowest_single_decode_secs": round(a_run["max_single_decode_secs"], 3),
        },
    }


def evaluate_rubin_wav(
    wav_path: Path,
    mod_before,
    mod_after,
    recognizer,
    model_dir: Path,
) -> dict:
    pcm = load_wav_pcm(wav_path)
    total_audio = len(pcm) / BYTES_PER_SECOND
    t0 = time.perf_counter()
    whole_text = mod_after.decode_raw(recognizer, pcm)
    whole_dt = time.perf_counter() - t0
    whole_stat = edit_stats(RUBIN_REFERENCE, whole_text)

    b_run = run_streaming_once(mod_before, recognizer, pcm, model_dir, track_cut_kinds=False)
    a_run = run_streaming_once(mod_after, recognizer, pcm, model_dir, track_cut_kinds=True)
    b_stat = edit_stats(RUBIN_REFERENCE, b_run["transcript"])
    a_stat = edit_stats(RUBIN_REFERENCE, a_run["transcript"])
    return {
        "file": wav_path.name,
        "total_audio_secs": round(total_audio, 2),
        "reference": RUBIN_REFERENCE,
        "ceiling_whole_clip": {
            **whole_stat,
            "total_decode_secs": round(whole_dt, 3),
            "transcript": whole_text,
        },
        "before_0_5_3": {
            **b_stat,
            "seams": b_run["seams"],
            "commits": b_run["commits"],
            "decode_calls": b_run["decode_calls"],
            "total_decode_secs": round(b_run["total_decode_secs"], 3),
            "decode_ms_per_audio_sec": round((b_run["total_decode_secs"] / total_audio) * 1000.0, 1),
            "rtf": round(b_run["total_decode_secs"] / total_audio, 4),
            "slowest_single_decode_secs": round(b_run["max_single_decode_secs"], 3),
            "transcript": b_run["transcript"],
        },
        "after_0_5_4": {
            **a_stat,
            "seams": a_run["seams"],
            "commits": a_run["commits"],
            "cuts": a_run["cuts"],
            "decode_calls": a_run["decode_calls"],
            "total_decode_secs": round(a_run["total_decode_secs"], 3),
            "decode_ms_per_audio_sec": round((a_run["total_decode_secs"] / total_audio) * 1000.0, 1),
            "rtf": round(a_run["total_decode_secs"] / total_audio, 4),
            "slowest_single_decode_secs": round(a_run["max_single_decode_secs"], 3),
            "transcript": a_run["transcript"],
        },
    }


def print_single_report(res: dict) -> None:
    c = res["ceiling_whole_clip"]
    b = res["before_0_5_3"]
    a = res["after_0_5_4"]
    d = res["clip_deltas"]
    print(f"\n=== MAIN: {res['lang']} single >=9s natural utterances ({res['clip_count']} clips, {res['total_audio_secs']}s) ===")
    print(f"  Source: {res['dataset']}")
    print(
        f"  CEILING (whole clip): WER={c['wer_pct']:5.2f}% (S={c['substitutions']} D={c['deletions']} I={c['insertions']} / {c['ref_words']}) | "
        f"decode={c['decode_ms_per_audio_sec']} ms/s | slowest={c['slowest_single_decode_secs']}s"
    )
    print(
        f"  BEFORE  (0.5.3)     : WER={b['wer_pct']:5.2f}% (S={b['substitutions']} D={b['deletions']} I={b['insertions']} / {b['ref_words']}) | "
        f"seams={b['seams']} | decode={b['decode_ms_per_audio_sec']} ms/s (RTF={b['rtf']}) | slowest={b['slowest_single_decode_secs']}s"
    )
    print(
        f"  AFTER   (0.5.4)     : WER={a['wer_pct']:5.2f}% (S={a['substitutions']} D={a['deletions']} I={a['insertions']} / {a['ref_words']}) | "
        f"seams={a['seams']} | cuts={a['cuts']} | decode={a['decode_ms_per_audio_sec']} ms/s (RTF={a['rtf']}) | slowest={a['slowest_single_decode_secs']}s"
    )
    print(f"  Per-clip deltas: better={d['better']}, worse={d['worse']}, same={d['same']}")
    if res["worse_clips"]:
        print("  Clips that got WORSE:")
        for item in res["worse_clips"]:
            print(
                f"    - id={item['utt_id']} ({item['filename']}, {item['duration_secs']}s) "
                f"edits: ceiling={item['ceiling_edits']} before={item['before_edits']} -> after={item['after_edits']} cuts={item['after_cuts']}"
            )
            print(f"      REF    : {item['reference']}")
            print(f"      BEFORE : {item['before_text']}")
            print(f"      AFTER  : {item['after_text']}")


def print_joined_report(res: dict) -> None:
    b = res["before_0_5_3"]
    a = res["after_0_5_4"]
    print(f"\n--- SECONDARY: {res['lang']} joined 0 ms gap ({res['clip_count']} clips, {res['total_audio_secs']}s) ---")
    print(
        f"  BEFORE (0.5.3): WER={b['wer_pct']:5.2f}% (S={b['substitutions']} D={b['deletions']} I={b['insertions']} / {b['ref_words']}) | "
        f"seams={b['seams']} | decode={b['decode_ms_per_audio_sec']} ms/s (RTF={b['rtf']}) | slowest={b['slowest_single_decode_secs']}s"
    )
    print(
        f"  AFTER  (0.5.4): WER={a['wer_pct']:5.2f}% (S={a['substitutions']} D={a['deletions']} I={a['insertions']} / {a['ref_words']}) | "
        f"seams={a['seams']} | cuts={a['cuts']} | decode={a['decode_ms_per_audio_sec']} ms/s (RTF={a['rtf']}) | slowest={a['slowest_single_decode_secs']}s"
    )


def main() -> None:
    parser = argparse.ArgumentParser(description="Fair before/after Parakeet streaming word-seam benchmark.")
    parser.add_argument("--model", required=True, type=Path, help="Path to installed Parakeet v3 model directory")
    parser.add_argument("--rubin-wav", type=Path, default=None, help="Path to Rubin speech-60s-ru.wav")
    parser.add_argument("--baseline-ref", default="5ceaf27", help="Git ref for baseline 0.5.3 parakeet.py")
    parser.add_argument("--min-clip-secs", type=float, default=9.0, help="Minimum natural utterance duration (s)")
    parser.add_argument("--target-secs", type=float, default=300.0, help="Minimum total duration per language (s)")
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

    full_report: dict[str, object] = {
        "baseline_ref": args.baseline_ref,
        "min_clip_secs": args.min_clip_secs,
        "target_secs": args.target_secs,
        "languages": {},
    }

    for lang in ["ru_ru", "en_us"]:
        print(
            f"\nFetching Google FLEURS {lang} dev (CC BY 4.0, sorted IDs, >= {args.min_clip_secs}s clips, >= {args.target_secs}s total) ...",
            flush=True,
        )
        clips = load_fleurs_clips(lang, min_clip_secs=args.min_clip_secs, target_total_secs=args.target_secs)
        single = evaluate_single_clips(lang, clips, mod_before, mod_after, recognizer, args.model)
        print_single_report(single)
        joined = evaluate_joined_zero_gap(lang, clips, mod_before, mod_after, recognizer, args.model)
        print_joined_report(joined)
        full_report["languages"][lang] = {"single_utterances": single, "joined_0ms_gap": joined}

    if args.rubin_wav is not None:
        rubin = evaluate_rubin_wav(args.rubin_wav, mod_before, mod_after, recognizer, args.model)
        full_report["rubin_ru"] = rubin
        c = rubin["ceiling_whole_clip"]
        b = rubin["before_0_5_3"]
        a = rubin["after_0_5_4"]
        print(f"\n=== RUBIN SYNTHETIC RU ({rubin['file']}, {rubin['total_audio_secs']}s) ===")
        print(f"  CEILING (whole): WER={c['wer_pct']:5.2f}% (edits={c['edits']}/{c['ref_words']})")
        print(
            f"  BEFORE  (0.5.3): WER={b['wer_pct']:5.2f}% (S={b['substitutions']} D={b['deletions']} I={b['insertions']} / {b['ref_words']}) | "
            f"seams={b['seams']} | decode={b['decode_ms_per_audio_sec']} ms/s (RTF={b['rtf']}) | slowest={b['slowest_single_decode_secs']}s"
        )
        print(
            f"  AFTER   (0.5.4): WER={a['wer_pct']:5.2f}% (S={a['substitutions']} D={a['deletions']} I={a['insertions']} / {a['ref_words']}) | "
            f"seams={a['seams']} | cuts={a['cuts']} | decode={a['decode_ms_per_audio_sec']} ms/s (RTF={a['rtf']}) | slowest={a['slowest_single_decode_secs']}s"
        )
        print("  BEFORE transcript:", b["transcript"])
        print("  AFTER  transcript:", a["transcript"])

    if args.json_out is not None:
        args.json_out.write_text(json.dumps(full_report, ensure_ascii=False, indent=2), encoding="utf-8")
        print(f"\nWrote detailed results to {args.json_out}")


if __name__ == "__main__":
    main()
