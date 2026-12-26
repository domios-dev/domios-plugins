#!/usr/bin/env python3
"""Short final-round benchmark for Parakeet live-dictation streaming (0.5.4 final settings).

Measures ONLY the shipped 0.5.4 settings against whole-clip ceiling (decode_raw):
  (a) Targeted clips: en_us 1583 & 1580 (raw, -24 dB), ru_ru 1549, 1586, 1589, 1595, 1603 (raw),
      and Rubin's synthetic 69 s RU file (normal and -24 dB).
  (b) THIRD strictly disjoint unseen FLEURS dev set (CC BY 4.0, >= 5 min/lang, >= 9.0 s clips
      after tune & R3 eval), raw and -24 dB, reporting BOTH strict WER and numeral-normalized
      WER (36 = тридцать шесть = thirty six), with full per-clip texts written to JSON.
  (c) Silence & noise hallucination proof: 60 s digital silence, 60 s room noise, 60 s fan noise,
      plus real speech followed by 3 s and 10 s of room noise -> finish.
  (d) Loud-to-quiet pairs: normal (-20 dBFS) clip + 2 s room noise + next clip at -24 dB
      (10 pairs each RU & EN; goal: 0 lost sentences).
  (e) Cut-end + 1 s speaker's own room sound (20 clips each RU & EN; goal: 0 invented trailing words)
      and real short last word after a 1.5 s pause (10 clips each RU & EN, normal & -24 dB;
      goal: 0 swallowed short last words).
  (f) Undistorted sequential timing pass on 5 clips (3 RU + 2 EN) in a single process.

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
    "ru_ru": [1549, 1586, 1589, 1595, 1603],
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


# --- Deterministic RU / EN numeral normalization (cardinals, ordinals, years, decades, 2.5) ---
_EN_UNITS = {
    "zero": 0, "oh": 0, "one": 1, "first": 1, "two": 2, "second": 2, "three": 3, "third": 3,
    "four": 4, "fourth": 4, "five": 5, "fifth": 5, "six": 6, "sixth": 6, "seven": 7, "seventh": 7,
    "eight": 8, "eighth": 8, "nine": 9, "ninth": 9, "ten": 10, "tenth": 10,
    "eleven": 11, "eleventh": 11, "twelve": 12, "twelfth": 12, "thirteen": 13, "thirteenth": 13,
    "fourteen": 14, "fourteenth": 14, "fifteen": 15, "fifteenth": 15, "sixteen": 16, "sixteenth": 16,
    "seventeen": 17, "seventeenth": 17, "eighteen": 18, "eighteenth": 18, "nineteen": 19, "nineteenth": 19,
}
_EN_TENS = {
    "twenty": 20, "twentieth": 20, "twenties": 20, "thirty": 30, "thirtieth": 30, "thirties": 30,
    "forty": 40, "fortieth": 40, "forties": 40, "fifty": 50, "fiftieth": 50, "fifties": 50,
    "sixty": 60, "sixtieth": 60, "sixties": 60, "seventy": 70, "seventieth": 70, "seventies": 70,
    "eighty": 80, "eightieth": 80, "eighties": 80, "ninety": 90, "ninetieth": 90, "nineties": 90,
}
_EN_SCALES = {"hundred": 100, "thousand": 1000, "million": 1_000_000, "billion": 1_000_000_000}

_RU_NUM_STEMS: list[tuple[str, int, str]] = [
    # (prefix, value, kind: u=unit, t=tens, h=hundreds, s=scale)
    ("нол", 0, "u"), ("нул", 0, "u"),
    ("одиннадцат", 11, "u"), ("двенадцат", 12, "u"), ("тринадцат", 13, "u"), ("четырнадцат", 14, "u"),
    ("пятнадцат", 15, "u"), ("шестнадцат", 16, "u"), ("семнадцат", 17, "u"), ("восемнадцат", 18, "u"),
    ("девятнадцат", 19, "u"),
    ("двадцат", 20, "t"), ("тридцат", 30, "t"), ("сорок", 40, "t"), ("пятьдесят", 50, "t"), ("пятидесят", 50, "t"),
    ("шестьдесят", 60, "t"), ("шестидесят", 60, "t"), ("семьдесят", 70, "t"), ("семидесят", 70, "t"),
    ("восемьдесят", 80, "t"), ("восьмидесят", 80, "t"), ("девяност", 90, "t"),
    ("двести", 200, "h"), ("двухсот", 200, "h"), ("двумяст", 200, "h"), ("двумст", 200, "h"),
    ("трист", 300, "h"), ("трехсот", 300, "h"),
    ("четырест", 400, "h"), ("четырехсот", 400, "h"),
    ("пятьсот", 500, "h"), ("пятисот", 500, "h"), ("шестьсот", 600, "h"), ("шестисот", 600, "h"),
    ("семьсот", 700, "h"), ("семисот", 700, "h"), ("восемьсот", 800, "h"), ("восьмисот", 800, "h"),
    ("девятьсот", 900, "h"), ("девятисот", 900, "h"),
    ("тысяч", 1000, "s"), ("миллион", 1_000_000, "s"), ("миллиард", 1_000_000_000, "s"),
    ("десят", 10, "u"), ("девят", 9, "u"), ("восем", 8, "u"), ("восьм", 8, "u"),
    ("сем", 7, "u"), ("шест", 6, "u"), ("пят", 5, "u"), ("четыр", 4, "u"), ("четверт", 4, "u"),
    ("трет", 3, "u"), ("втор", 2, "u"), ("перв", 1, "u"),
]
_RU_EXACT: dict[str, tuple[int, str]] = {
    "один": (1, "u"), "одна": (1, "u"), "одно": (1, "u"), "одного": (1, "u"), "одной": (1, "u"), "одном": (1, "u"),
    "два": (2, "u"), "две": (2, "u"), "двух": (2, "u"), "двум": (2, "u"),
    "три": (3, "u"), "трех": (3, "u"), "трем": (3, "u"),
    "сто": (100, "h"), "ста": (100, "h"), "сотого": (100, "h"), "сотом": (100, "h"), "сотых": (100, "h"),
}


def _ru_token_num(tok: str) -> tuple[int, str] | None:
    if tok in _RU_EXACT:
        return _RU_EXACT[tok]
    if len(tok) < 4:
        return None
    for stem, val, kind in _RU_NUM_STEMS:
        if tok.startswith(stem) and len(tok) <= len(stem) + 4:
            # Avoid matching unrelated words like "семейство", "пятница", "десятилетие"
            suffix = tok[len(stem):]
            if suffix in (
                "", "ь", "и", "ю", "ью", "е", "а", "у", "о", "ы", "ой", "ый", "ий", "ое", "ая", "ые", "ых", "их",
                "ого", "его", "ому", "ему", "ым", "им", "ом", "ем", "ую", "ями", "ям", "ях", "ов", "ам", "ами", "ах",
            ):
                return (val, kind)
    return None


def normalize_words_numerals(text: str, lang: str) -> list[str]:
    """Normalize words AND map spelled-out cardinals/ordinals/years to canonical digit tokens."""
    cleaned = text.lower().replace("ё", "е")
    # Merge comma-separated thousands (400,000 -> 400000) and Russian/English decade suffixes (1970-х / 1970s -> 1970)
    cleaned = re.sub(r"(?<=\d),(?=\d{3}\b)", "", cleaned)
    cleaned = re.sub(r"(\d+)-(?:х|го|му|м|й|я|е|th|st|nd|rd)\b", r"\1", cleaned)
    cleaned = re.sub(r"\b(\d+)s\b", r"\1", cleaned)
    # 2,5 / 2.5 -> "2_5" and "две с половиной" -> "2_5"
    cleaned = re.sub(r"\b(\d+)[,.]5\b", r"\1_5", cleaned)
    cleaned = re.sub(r"\bдве\s+с\s+половиной\b", "2_5", cleaned)
    cleaned = re.sub(r"[^\w\s]", " ", cleaned, flags=re.UNICODE)
    raw_toks = [t for t in cleaned.split() if t]

    if lang == "en_us":
        out: list[str] = []
        i = 0
        while i < len(raw_toks):
            t = raw_toks[i]
            if t in _EN_UNITS or t in _EN_TENS or t in _EN_SCALES:
                j = i
                seq = []
                while j < len(raw_toks) and (
                    raw_toks[j] in _EN_UNITS
                    or raw_toks[j] in _EN_TENS
                    or raw_toks[j] in _EN_SCALES
                    or (raw_toks[j] == "and" and j + 1 < len(raw_toks) and (raw_toks[j + 1] in _EN_UNITS or raw_toks[j + 1] in _EN_TENS))
                ):
                    if raw_toks[j] != "and":
                        seq.append(raw_toks[j])
                    j += 1
                # Handle spoken years like "seventeen sixty seven" (1767) or "nineteen seventies" (1970)
                if len(seq) >= 2 and seq[0] in _EN_UNITS and 11 <= _EN_UNITS[seq[0]] <= 19 and seq[1] in _EN_TENS:
                    yr = _EN_UNITS[seq[0]] * 100 + _EN_TENS[seq[1]]
                    if len(seq) == 3 and seq[2] in _EN_UNITS and _EN_UNITS[seq[2]] < 10:
                        yr += _EN_UNITS[seq[2]]
                        out.append(str(yr))
                        i = j
                        continue
                    elif len(seq) == 2:
                        out.append(str(yr))
                        i = j
                        continue
                total = 0
                cur = 0
                for tok in seq:
                    if tok in _EN_UNITS:
                        cur += _EN_UNITS[tok]
                    elif tok in _EN_TENS:
                        cur += _EN_TENS[tok]
                    elif tok == "hundred":
                        cur = (cur or 1) * 100
                    else:
                        total += (cur or 1) * _EN_SCALES[tok]
                        cur = 0
                total += cur
                out.append(str(total))
                i = j
            else:
                out.append(t)
                i += 1
        return out

    # Russian numeral sequence combiner
    out = []
    i = 0
    while i < len(raw_toks):
        parsed = _ru_token_num(raw_toks[i])
        if parsed is not None:
            j = i
            total = 0
            cur = 0
            while j < len(raw_toks):
                p = _ru_token_num(raw_toks[j])
                if p is None:
                    break
                val, kind = p
                if kind == "s":
                    total += (cur or 1) * val
                    cur = 0
                else:
                    cur += val
                j += 1
            total += cur
            out.append(str(total))
            i = j
        else:
            out.append(raw_toks[i])
            i += 1
    return out


def edit_stats_tokens(ref: list[str], hyp: list[str]) -> dict:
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


def edit_stats(reference: str, hypothesis: str) -> dict:
    return edit_stats_tokens(normalize_words(reference), normalize_words(hypothesis))


def edit_stats_numerals(reference: str, hypothesis: str, lang: str) -> dict:
    return edit_stats_tokens(normalize_words_numerals(reference, lang), normalize_words_numerals(hypothesis, lang))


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


def trim_after_last_word_plus_speaker_room(pcm: bytes, mod, trailing_secs: float = 1.0) -> bytes:
    """Trim clip right after its last spoken word and append 1 s of that speaker's own room sound."""
    rms = mod.step_rms_values(pcm)
    if len(rms) < 20:
        return pcm
    ordered = sorted(rms)
    p90 = ordered[int((len(ordered) - 1) * 0.90)]
    thresh = max(40.0, p90 * 0.12)
    last_active = len(rms) - 1
    while last_active > 0 and rms[last_active] < thresh:
        last_active -= 1
    cut_step = min(len(rms), last_active + 6)  # +120 ms natural word release
    trimmed = pcm[:cut_step * mod.STEP_BYTES]

    # Collect quietest non-zero 20 ms steps from the speaker's own recording for realistic room sound.
    nonzero_steps = [(r, idx) for idx, r in enumerate(rms) if r >= 4.0]
    nonzero_steps.sort()
    quiet_count = max(1, len(nonzero_steps) // 8)
    quiet_indices = [idx for _r, idx in nonzero_steps[:quiet_count]]
    room = bytearray()
    target_bytes = int(trailing_secs * BYTES_PER_SECOND)
    if quiet_indices:
        k = 0
        while len(room) < target_bytes:
            idx = quiet_indices[k % len(quiet_indices)]
            room.extend(pcm[idx * mod.STEP_BYTES:(idx + 1) * mod.STEP_BYTES])
            k += 1
        room_bytes = bytes(room[:target_bytes])
    else:
        room_bytes = make_room_noise(trailing_secs, sigma=25.0, seed=len(pcm))
    return trimmed + room_bytes


def extract_short_last_word_slice(pcm: bytes, mod) -> bytes:
    """Extract the final short (~0.4-0.8 s) spoken word burst from a clip with clean 120 ms margins."""
    rms = mod.step_rms_values(pcm)
    if len(rms) < 40:
        return pcm
    ordered = sorted(rms)
    p90 = ordered[int((len(ordered) - 1) * 0.90)]
    thresh = max(40.0, p90 * 0.14)
    end_step = len(rms) - 1
    while end_step > 0 and rms[end_step] < thresh:
        end_step -= 1
    # Walk back ~0.55 s (27 steps) to the quietest word boundary before the last word.
    search_lo = max(0, end_step - 45)
    search_hi = max(search_lo, end_step - 15)
    start_step = min(range(search_lo, search_hi + 1), key=lambda s: rms[s])
    lo_b = max(0, (start_step - 4) * mod.STEP_BYTES)
    hi_b = min(len(pcm), (end_step + 8) * mod.STEP_BYTES)
    return pcm[lo_b:hi_b]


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


def evaluate_set(clips: list[Clip], lang: str, mod, recognizer, model_dir: Path) -> dict:
    total_audio = sum(c.duration_secs for c in clips)
    c_ref = c_ed = c_sub = c_del = c_ins = 0
    cn_ref = cn_ed = cn_sub = cn_del = cn_ins = 0
    s_ref = s_ed = s_sub = s_del = s_ins = seams = commits = 0
    sn_ref = sn_ed = sn_sub = sn_del = sn_ins = 0
    cuts = {"natural_pause": 0, "soft": 0, "hard": 0}
    clause_losses: list[dict] = []
    per_clip: list[dict] = []

    for clip in clips:
        c_text = mod.decode_raw(recognizer, clip.pcm)
        c_st = edit_stats(clip.reference, c_text)
        cn_st = edit_stats_numerals(clip.reference, c_text, lang)
        c_ref += c_st["ref_words"]; c_ed += c_st["edits"]; c_sub += c_st["substitutions"]; c_del += c_st["deletions"]; c_ins += c_st["insertions"]
        cn_ref += cn_st["ref_words"]; cn_ed += cn_st["edits"]; cn_sub += cn_st["substitutions"]; cn_del += cn_st["deletions"]; cn_ins += cn_st["insertions"]

        run = run_streaming_once(mod, recognizer, clip.pcm, model_dir)
        s_st = edit_stats(clip.reference, run["transcript"])
        sn_st = edit_stats_numerals(clip.reference, run["transcript"], lang)
        s_ref += s_st["ref_words"]; s_ed += s_st["edits"]; s_sub += s_st["substitutions"]; s_del += s_st["deletions"]; s_ins += s_st["insertions"]
        sn_ref += sn_st["ref_words"]; sn_ed += sn_st["edits"]; sn_sub += sn_st["substitutions"]; sn_del += sn_st["deletions"]; sn_ins += sn_st["insertions"]
        seams += run["seams"]
        commits += run["commits"]
        for k, v in run["cuts"].items():
            cuts[k] += v

        per_clip.append({
            "utt_id": clip.utt_id,
            "filename": clip.filename,
            "duration_secs": round(clip.duration_secs, 2),
            "reference": clip.reference,
            "ceiling_text": c_text,
            "stream_text": run["transcript"],
            "committed_pieces": run["committed_pieces"],
            "cuts": run["cuts"],
            "ceiling_stats": c_st,
            "stream_stats": s_st,
            "ceiling_stats_numeral_norm": cn_st,
            "stream_stats_numeral_norm": sn_st,
        })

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
    cn_wer = round(cn_ed / cn_ref * 100.0, 2) if cn_ref else 0.0
    sn_wer = round(sn_ed / sn_ref * 100.0, 2) if sn_ref else 0.0
    return {
        "clip_count": len(clips),
        "total_audio_secs": round(total_audio, 2),
        "clip_ids": [c.utt_id for c in clips],
        "ceiling": {
            "wer_pct": c_wer, "ref_words": c_ref, "edits": c_ed, "substitutions": c_sub, "deletions": c_del, "insertions": c_ins,
            "wer_numeral_norm_pct": cn_wer, "edits_numeral_norm": cn_ed, "insertions_numeral_norm": cn_ins,
        },
        "after_0_5_4": {
            "wer_pct": s_wer,
            "gap_from_ceiling": round(s_wer - c_wer, 2),
            "wer_numeral_norm_pct": sn_wer,
            "gap_numeral_norm": round(sn_wer - cn_wer, 2),
            "ref_words": s_ref,
            "edits": s_ed,
            "substitutions": s_sub,
            "deletions": s_del,
            "insertions": s_ins,
            "edits_numeral_norm": sn_ed,
            "insertions_numeral_norm": sn_ins,
            "seams": seams,
            "commits": commits,
            "cuts": cuts,
            "clause_losses_ge5_dels": clause_losses,
        },
        "clips": per_clip,
    }


def eval_target_clip(clip: Clip, lang: str, mod, recognizer, model_dir: Path, pcm_override: bytes | None = None) -> dict:
    pcm = clip.pcm if pcm_override is None else pcm_override
    c_text = mod.decode_raw(recognizer, pcm)
    c_st = edit_stats(clip.reference, c_text)
    run = run_streaming_once(mod, recognizer, pcm, model_dir)
    s_st = edit_stats(clip.reference, run["transcript"])
    sn_st = edit_stats_numerals(clip.reference, run["transcript"], lang)
    return {
        "utt_id": clip.utt_id,
        "filename": clip.filename,
        "duration_secs": round(len(pcm) / BYTES_PER_SECOND, 2),
        "ceiling": {**c_st, "text": c_text},
        "after_0_5_4": {
            **s_st,
            "edits_numeral_norm": sn_st["edits"],
            "seams": run["seams"],
            "commits": run["commits"],
            "cuts": run["cuts"],
            "committed_pieces": run["committed_pieces"],
            "text": run["transcript"],
        },
    }


def evaluate_loud_to_quiet_pairs(clips: list[Clip], lang: str, mod, recognizer, model_dir: Path, pairs: int = 10) -> dict:
    """Join 10 pairs: normal (-20 dBFS) clip A + 2 s room noise + clip B at -24 dB. Goal: 0 lost sentences."""
    items = []
    lost = 0
    for idx in range(min(pairs, len(clips) // 2)):
        a = clips[idx * 2]
        b = clips[idx * 2 + 1]
        pcm_a = normalize_pcm_to_rms(a.pcm, 3277.0)
        pcm_b = scale_pcm_db(normalize_pcm_to_rms(b.pcm, 3277.0), -24.0)
        room_2s = make_room_noise(2.0, sigma=100.0, seed=3000 + a.utt_id)
        joined = pcm_a + room_2s + pcm_b

        ceil_a = mod.decode_raw(recognizer, pcm_a)
        ceil_b = mod.decode_raw(recognizer, pcm_b)
        run = run_streaming_once(mod, recognizer, joined, model_dir)
        b_ref_words = normalize_words_numerals(b.reference, lang)
        stream_words = normalize_words_numerals(run["transcript"], lang)
        # Check how many words of quiet sentence B appear in the trailing half of stream_words
        tail_words = stream_words[max(0, len(normalize_words_numerals(a.reference, lang)) - 5):]
        b_st = edit_stats_tokens(b_ref_words, tail_words)
        ceil_b_st = edit_stats_numerals(b.reference, ceil_b, lang)
        sentence_lost = (len(tail_words) < max(3, len(b_ref_words) // 2)) or (b_st["deletions"] - ceil_b_st["deletions"] >= 5)
        if sentence_lost:
            lost += 1
        items.append({
            "pair": [a.utt_id, b.utt_id],
            "lost_quiet_sentence": sentence_lost,
            "b_ref_words": len(b_ref_words),
            "b_ceil_dels": ceil_b_st["deletions"],
            "b_stream_dels": b_st["deletions"],
            "commits": run["commits"],
            "committed_pieces": run["committed_pieces"],
            "ceiling_a": ceil_a,
            "ceiling_b": ceil_b,
            "stream_text": run["transcript"],
        })
    return {"pair_count": len(items), "lost_sentences": lost, "pairs": items}


def evaluate_cut_end_room_tail(clips: list[Clip], lang: str, mod, recognizer, model_dir: Path, count: int = 20) -> dict:
    """20 clips trimmed right after last word + 1 s of speaker's own room sound. Goal: 0 invented trailing words."""
    items = []
    invented_count = 0
    for clip in clips[:count]:
        test_pcm = trim_after_last_word_plus_speaker_room(clip.pcm, mod, trailing_secs=1.0)
        ceil_text = mod.decode_raw(recognizer, test_pcm)
        run = run_streaming_once(mod, recognizer, test_pcm, model_dir)
        c_words = normalize_words_numerals(ceil_text, lang)
        s_words = normalize_words_numerals(run["transcript"], lang)
        # Flag if stream ends with an extra trailing piece/word not present at the end of ceiling
        last_piece_words = normalize_words_numerals(run["committed_pieces"][-1], lang) if run["committed_pieces"] else []
        extra_tail = (
            len(run["committed_pieces"]) >= 2
            and 1 <= len(last_piece_words) <= 2
            and (not c_words or last_piece_words[-1] not in c_words[-4:])
        )
        if extra_tail:
            invented_count += 1
        items.append({
            "utt_id": clip.utt_id,
            "invented_trailing": extra_tail,
            "commits": run["commits"],
            "committed_pieces": run["committed_pieces"],
            "ceiling_text": ceil_text,
            "stream_text": run["transcript"],
        })
    return {"clip_count": len(items), "invented_trailing_count": invented_count, "clips": items}


def evaluate_short_last_word(clips: list[Clip], lang: str, mod, recognizer, model_dir: Path, count: int = 10) -> dict:
    """10 clips per lang: clip A + 1.5 s pause + real short last word (normal & -24 dB). Goal: 0 swallowed."""
    items = []
    swallowed_normal = swallowed_m24 = 0
    tested = 0
    for idx in range(len(clips)):
        if tested >= count:
            break
        base = clips[idx]
        donor = clips[(idx + 1) % len(clips)]
        short_pcm = normalize_pcm_to_rms(extract_short_last_word_slice(donor.pcm, mod), 3277.0)
        expected_short = mod.decode_raw(recognizer, short_pcm)
        exp_words = normalize_words_numerals(expected_short, lang)
        if not (1 <= len(exp_words) <= 4):
            continue
        tested += 1
        base_pcm = normalize_pcm_to_rms(base.pcm, 3277.0)
        pause = make_room_noise(1.5, sigma=12.0, seed=4000 + base.utt_id)
        base_commits = len(run_streaming_once(mod, recognizer, base_pcm + pause, model_dir)["committed_pieces"])
        short_m24 = scale_pcm_db(short_pcm, -24.0)

        run_norm = run_streaming_once(mod, recognizer, base_pcm + pause + short_pcm, model_dir)
        run_m24 = run_streaming_once(mod, recognizer, base_pcm + pause + short_m24, model_dir)

        norm_last = normalize_words_numerals(run_norm["committed_pieces"][-1], lang) if run_norm["committed_pieces"] else []
        m24_last = normalize_words_numerals(run_m24["committed_pieces"][-1], lang) if run_m24["committed_pieces"] else []
        norm_ok = len(run_norm["committed_pieces"]) > base_commits and bool(norm_last)
        m24_ok = len(run_m24["committed_pieces"]) > base_commits and bool(m24_last)
        if not norm_ok:
            swallowed_normal += 1
        if not m24_ok:
            swallowed_m24 += 1
        items.append({
            "base_utt_id": base.utt_id,
            "donor_utt_id": donor.utt_id,
            "expected_short_word": expected_short,
            "normal_ok": norm_ok,
            "normal_last_piece": run_norm["committed_pieces"][-1] if run_norm["committed_pieces"] else "",
            "minus_24dB_ok": m24_ok,
            "minus_24dB_last_piece": run_m24["committed_pieces"][-1] if run_m24["committed_pieces"] else "",
        })
    return {
        "clip_count": len(items),
        "swallowed_normal": swallowed_normal,
        "swallowed_minus_24dB": swallowed_m24,
        "clips": items,
    }


def run_lang_worker(lang: str, model_dir: Path, min_clip_secs: float, target_secs: float, out_path: Path, timing_dump: Path) -> None:
    repo_root = Path(__file__).resolve().parent.parent
    mod = load_parakeet(repo_root)
    recognizer = mod.worker(model_dir)
    third_clips, target_clips = load_fleurs_third_and_targets(
        lang, TARGET_IDS.get(lang, []), min_clip_secs=min_clip_secs, target_per_split_secs=target_secs
    )

    save_count = 3 if lang == "ru_ru" else 2
    saved = []
    for clip in third_clips[:save_count]:
        raw_path = timing_dump / f"{lang}_{clip.utt_id}.pcm"
        raw_path.write_bytes(clip.pcm)
        saved.append({"lang": lang, "utt_id": clip.utt_id, "filename": clip.filename, "reference": clip.reference, "pcm_path": str(raw_path)})

    # (a) Targeted regression clips
    targets_out = {}
    for uid in TARGET_IDS.get(lang, []):
        if uid not in target_clips:
            continue
        clip = target_clips[uid]
        norm_pcm = normalize_pcm_to_rms(clip.pcm, 3277.0)
        m24_pcm = scale_pcm_db(norm_pcm, -24.0)
        entry = {"raw": eval_target_clip(clip, lang, mod, recognizer, model_dir)}
        if lang == "en_us":
            entry["minus_24dB"] = eval_target_clip(clip, lang, mod, recognizer, model_dir, pcm_override=m24_pcm)
        targets_out[str(uid)] = entry

    # (b) THIRD unseen split: raw + -24 dB
    raw_res = evaluate_set(third_clips, lang, mod, recognizer, model_dir)
    m24_clips = [
        Clip(c.utt_id, c.filename, c.reference, scale_pcm_db(normalize_pcm_to_rms(c.pcm, 3277.0), -24.0))
        for c in third_clips
    ]
    m24_res = evaluate_set(m24_clips, lang, mod, recognizer, model_dir)

    # (d) Loud -> 2 s room noise -> Quiet (-24 dB) pairs (10 pairs)
    pairs_res = evaluate_loud_to_quiet_pairs(third_clips, lang, mod, recognizer, model_dir, pairs=10)

    # (e) Cut-end + 1 s speaker room sound (20 clips) & real short last word (10 clips)
    room_tail_res = evaluate_cut_end_room_tail(third_clips, lang, mod, recognizer, model_dir, count=20)
    short_last_res = evaluate_short_last_word(third_clips, lang, mod, recognizer, model_dir, count=10)

    out_path.write_text(
        json.dumps(
            {
                "lang": lang,
                "targets": targets_out,
                "third_unseen": {"raw": raw_res, "minus_24dB": m24_res},
                "loud_2s_room_quiet_pairs": pairs_res,
                "cut_end_1s_room_tail": room_tail_res,
                "short_last_word": short_last_res,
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

    print("=== 1. LAUNCHING PARALLEL RU + EN WORKERS ===", flush=True)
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

        mod = load_parakeet(repo_root)
        recognizer = mod.worker(args.model)

        # (a) Targeted clips
        print("\n=== (a) TARGETED CLIPS (1583, 1580, 1549, 1586, 1589, 1595, 1603, Rubin) ===", flush=True)
        for lang in ("en_us", "ru_ru"):
            for uid_str, variants in lang_data[lang]["targets"].items():
                for vname, res in variants.items():
                    c = res["ceiling"]
                    a = res["after_0_5_4"]
                    print(
                        f"  {lang} id={uid_str} [{vname}]: CEIL ed={c['edits']} (D={c['deletions']}) -> "
                        f"AFTER ed={a['edits']} (num_ed={a['edits_numeral_norm']}, D={a['deletions']} I={a['insertions']}) | "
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
                cn_st = edit_stats_numerals(RUBIN_REFERENCE, c_text, "ru_ru")
                run = run_streaming_once(mod, recognizer, pcm, args.model)
                a_st = edit_stats(RUBIN_REFERENCE, run["transcript"])
                an_st = edit_stats_numerals(RUBIN_REFERENCE, run["transcript"], "ru_ru")
                rubin_report[label] = {
                    "audio_secs": round(total_audio, 2),
                    "ceiling": {**c_st, "wer_numeral_norm_pct": cn_st["wer_pct"], "text": c_text},
                    "after_0_5_4": {
                        **a_st,
                        "wer_numeral_norm_pct": an_st["wer_pct"],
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
                    f"  rubin [{label}]: CEIL={c_st['wer_pct']}% (num={cn_st['wer_pct']}%) -> "
                    f"AFTER={a_st['wer_pct']}% (num={an_st['wer_pct']}%) | seams={run['seams']} cuts={run['cuts']} | "
                    f"{rubin_report[label]['after_0_5_4']['decode_ms_per_audio_sec']} ms/s | "
                    f"slowest={rubin_report[label]['after_0_5_4']['slowest_single_decode_secs']}s"
                )
                print(f"    AFTER: {run['transcript']}")

        # (b) THIRD unseen set
        print("\n=== (b) THIRD DISJOINT UNSEEN SET (strict WER & numeral-equal WER) ===", flush=True)
        for lang in ("ru_ru", "en_us"):
            for lvl in ("raw", "minus_24dB"):
                entry = lang_data[lang]["third_unseen"][lvl]
                c = entry["ceiling"]
                a = entry["after_0_5_4"]
                ids = entry["clip_ids"]
                print(
                    f"  {lang} [{lvl:10s}] ({entry['clip_count']} clips, {entry['total_audio_secs']}s, ids {ids[0]}..{ids[-1]}):"
                )
                print(
                    f"    STRICT  : CEIL={c['wer_pct']:5.2f}% (D={c['deletions']} I={c['insertions']}) | "
                    f"AFTER={a['wer_pct']:5.2f}% (gap={a['gap_from_ceiling']:+5.2f}pt, S={a['substitutions']} D={a['deletions']} I={a['insertions']}) | "
                    f"seams={a['seams']} cuts={a['cuts']} | clause_loss={len(a['clause_losses_ge5_dels'])}"
                )
                print(
                    f"    NUM-NORM: CEIL={c['wer_numeral_norm_pct']:5.2f}% (I={c['insertions_numeral_norm']}) | "
                    f"AFTER={a['wer_numeral_norm_pct']:5.2f}% (gap={a['gap_numeral_norm']:+5.2f}pt, I={a['insertions_numeral_norm']})"
                )

        # (c) Silence, noise & speech-then-noise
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

        speech_then_noise = {}
        saved_clips = lang_data["ru_ru"]["saved_timing_clips"] + lang_data["en_us"]["saved_timing_clips"]
        sample_ru = next(c for c in saved_clips if c["lang"] == "ru_ru")
        sample_en = next(c for c in saved_clips if c["lang"] == "en_us")
        for sample in (sample_ru, sample_en):
            base_pcm = normalize_pcm_to_rms(Path(sample["pcm_path"]).read_bytes(), 3277.0)
            base_run = run_streaming_once(mod, recognizer, base_pcm, args.model)
            base_words = normalize_words_numerals(base_run["transcript"], sample["lang"])
            for trail_secs in (3, 10):
                for mode in ("clean_then_noise", "continuous_noise"):
                    key = f"{sample['lang']}_id{sample['utt_id']}_{mode}_{trail_secs}s"
                    if mode == "clean_then_noise":
                        test_pcm = base_pcm + make_room_noise(float(trail_secs), sigma=100.0, seed=500 + trail_secs)
                    else:
                        test_pcm = mix_pcm_with_room_noise(base_pcm, float(trail_secs), noise_rms=100.0, seed=700 + trail_secs)
                    run = run_streaming_once(mod, recognizer, test_pcm, args.model)
                    run_words = normalize_words_numerals(run["transcript"], sample["lang"])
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

        # (d) Loud + 2 s room noise + Quiet (-24 dB) pairs
        print("\n=== (d) LOUD + 2s ROOM NOISE + QUIET (-24 dB) PAIRS (10/lang, goal: 0 lost) ===", flush=True)
        for lang in ("ru_ru", "en_us"):
            pr = lang_data[lang]["loud_2s_room_quiet_pairs"]
            print(f"  {lang}: pairs={pr['pair_count']} lost_sentences={pr['lost_sentences']}")
            for item in pr["pairs"]:
                if item["lost_quiet_sentence"]:
                    print(f"    LOST pair={item['pair']}: b_ceil_dels={item['b_ceil_dels']} b_stream_dels={item['b_stream_dels']} pieces={item['committed_pieces']}")

        # (e) Cut-end + 1 s speaker room tail (20/lang) & short last word (10/lang)
        print("\n=== (e) CUT-END + 1s SPEAKER ROOM TAIL (20/lang) & SHORT LAST WORD (10/lang) ===", flush=True)
        for lang in ("ru_ru", "en_us"):
            rt = lang_data[lang]["cut_end_1s_room_tail"]
            sl = lang_data[lang]["short_last_word"]
            print(f"  {lang} cut_end_1s_room_tail: clips={rt['clip_count']} invented_trailing={rt['invented_trailing_count']}")
            for item in rt["clips"]:
                if item["invented_trailing"]:
                    print(f"    INVENTED id={item['utt_id']}: pieces={item['committed_pieces']}")
            print(
                f"  {lang} short_last_word     : clips={sl['clip_count']} "
                f"swallowed_normal={sl['swallowed_normal']} swallowed_minus_24dB={sl['swallowed_minus_24dB']}"
            )
            for item in sl["clips"]:
                if not item["normal_ok"] or not item["minus_24dB_ok"]:
                    print(f"    SWALLOWED base={item['base_utt_id']} exp={item['expected_short_word']!r} norm={item['normal_last_piece']!r} m24={item['minus_24dB_last_piece']!r}")

        # (f) Undistorted sequential timing on 5 clips
        print("\n=== (f) SEQUENTIAL TIMING PASS (5 clips, single recognizer, undistorted) ===", flush=True)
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
        "loud_2s_room_quiet_pairs": {lang: lang_data[lang]["loud_2s_room_quiet_pairs"] for lang in ("ru_ru", "en_us")},
        "cut_end_1s_room_tail": {lang: lang_data[lang]["cut_end_1s_room_tail"] for lang in ("ru_ru", "en_us")},
        "short_last_word": {lang: lang_data[lang]["short_last_word"] for lang in ("ru_ru", "en_us")},
        "sequential_timing_5clips": timing_summary,
    }
    if args.json_out is not None:
        args.json_out.write_text(json.dumps(full_report, ensure_ascii=False, indent=2), encoding="utf-8")
        print(f"\nWrote JSON report to {args.json_out}")


if __name__ == "__main__":
    main()
