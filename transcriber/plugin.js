"use strict";
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

// transcriber/src/plugin.ts
var plugin_exports = {};
__export(plugin_exports, {
  default: () => plugin_default
});
module.exports = __toCommonJS(plugin_exports);

// transcriber/src/dictionary.ts
var MAX_DICTIONARY_RULES = 200;
var MAX_RULE_CHARS = 128;
function isWordChar(ch) {
  if (!ch) return false;
  if (ch >= "0" && ch <= "9" || ch === "_") return true;
  return ch.toLowerCase() !== ch.toUpperCase();
}
function alignedLower(text) {
  const lower = text.toLowerCase();
  if (lower.length === text.length) return lower;
  let out = "";
  for (let i = 0; i < text.length; i++) {
    const mapped = text[i].toLowerCase();
    out += mapped.length === 1 ? mapped : text[i];
  }
  return out;
}
function addRule(byKey, wrongRaw, rightRaw, order) {
  const wrong = wrongRaw.trim();
  const right = rightRaw.trim();
  if (!wrong || !right || wrong.length > MAX_RULE_CHARS || right.length > MAX_RULE_CHARS) {
    return order;
  }
  const key = alignedLower(wrong);
  if (!byKey.has(key) && byKey.size >= MAX_DICTIONARY_RULES) {
    return order;
  }
  byKey.set(key, { order, wrong: key, right });
  return order + 1;
}
function parseDictionary(raw) {
  const byKey = /* @__PURE__ */ new Map();
  let order = 0;
  if (Array.isArray(raw)) {
    for (let i = 0; i < raw.length; i++) {
      const item = raw[i];
      if (!item || typeof item !== "object" || Array.isArray(item)) continue;
      const entry = item;
      if (typeof entry.from !== "string" || typeof entry.to !== "string") continue;
      order = addRule(byKey, entry.from, entry.to, order);
    }
  } else if (typeof raw === "string" && raw.trim()) {
    const entries = raw.split(/\r\n|\n|\r|;/);
    for (let i = 0; i < entries.length; i++) {
      const line = entries[i].trim();
      if (!line) continue;
      let sep = line.indexOf("=>");
      if (sep < 0) sep = line.indexOf("->");
      if (sep < 0) continue;
      order = addRule(byKey, line.slice(0, sep), line.slice(sep + 2), order);
    }
  } else {
    return [];
  }
  const rules = Array.from(byKey.values());
  rules.sort((a, b) => b.wrong.length - a.wrong.length || a.order - b.order);
  return rules.map((r) => [r.wrong, r.right]);
}
function applyDictionary(text, rules) {
  if (!text || !rules.length) return text;
  const lower = alignedLower(text);
  let out = "";
  let i = 0;
  while (i < text.length) {
    let matched = null;
    for (let r = 0; r < rules.length; r++) {
      const rule = rules[r];
      const wrong = rule[0];
      if (!wrong || !lower.startsWith(wrong, i)) continue;
      const end = i + wrong.length;
      if (isWordChar(wrong[0]) && i > 0 && isWordChar(text[i - 1])) continue;
      if (isWordChar(wrong[wrong.length - 1]) && end < text.length && isWordChar(text[end])) continue;
      matched = rule;
      break;
    }
    if (matched) {
      out += matched[1];
      i += matched[0].length;
    } else {
      out += text[i];
      i += 1;
    }
  }
  return out;
}
function configuredDictionaryRules() {
  try {
    const parsed = JSON.parse(host.settingsJson());
    return parseDictionary(parsed?.dictionary);
  } catch {
    return [];
  }
}

// transcriber/src/models.ts
var HUGGINGFACE_BASE = "https://huggingface.co/";
var WORKER = "runtime/parakeet.py";
var RUNTIME = "runtime-py312-sherpa-2.0.2";
var INSTALL_TIMEOUT_MS = 9e5;
var TEST_TIMEOUT_MS = 2e4;
var RUNTIME_DISK_ESTIMATE = "~1.5 GB";
var RUNTIME_PYTHON_REQUIREMENT = "64-bit Python 3.12";
var REQUIRED_MODEL_FILES = [
  "encoder.int8.onnx",
  "decoder.int8.onnx",
  "joiner.int8.onnx",
  "tokens.txt"
];
var root = () => host.dataDir() + "/transcriber/live-dictation";
var selectionPath = () => root() + "/selected";
var dictionaryPath = () => root() + "/dictionary.json";
var python = () => host.path.isWindows ? "python.exe" : "python3.12";
var runtimePython = () => root() + "/" + RUNTIME + (host.path.isWindows ? "/Scripts/python.exe" : "/bin/python3.12");
var MODELS = [
  {
    id: "parakeet-tdt-0.6b-v3-int8",
    label: "Parakeet TDT 0.6B v3",
    languages: "25 European languages, including Russian and English",
    size: "671 MB",
    bytes: 670761392,
    repo: "csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8",
    revision: "ed5d745623472f97cfc2e6c2916ee248798fc5a8",
    sha256: "a42a35d6e5fb2cc498f1721053dcabfd8b5eea2da7a233fcf39379fe7e1bd8ff",
    legacySha256: "1495e91b59d7fc53ddca91f3431758ec99f8fa253fdb0e1e851be0f72b14b0f9",
    sample: "en.wav",
    files: [
      {
        remote: "encoder.int8.onnx",
        local: "encoder.int8.onnx",
        bytes: 652282294,
        sha256: "1afbe69c1ffdabee94755f42e4daf1d93549131a3da11356bda84fcef0f2c479"
      },
      {
        remote: "decoder.int8.onnx",
        local: "decoder.int8.onnx",
        bytes: 11845274,
        sha256: "0222a86147299d4dee90edf95b6d13827edb42ad8b7c9cf0b2582f030937c0b5"
      },
      {
        remote: "joiner.int8.onnx",
        local: "joiner.int8.onnx",
        bytes: 6355277,
        sha256: "cbd02f3696e9944970111fb439d9c3fd365a80374565f13f2b9c7007d253fc98"
      },
      {
        remote: "tokens.txt",
        local: "tokens.txt",
        bytes: 93939,
        sha256: "d58544679ea4bc6ac563d1f545eb7d474bd6cfa467f0a6e2c1dc1c7d37e3c35d"
      },
      {
        remote: "test_wavs/en.wav",
        local: "en.wav",
        bytes: 184608,
        sha256: "148b936b43ce7c546a866e64da059f0458aee2d65e617f16e9d94f06e8d99ed6"
      }
    ]
  },
  {
    id: "parakeet-tdt-0.6b-v2-int8",
    label: "Parakeet TDT 0.6B v2",
    languages: "English",
    size: "662 MB",
    bytes: 661526490,
    repo: "csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v2-int8",
    revision: "84b478d541cdbf0c296a7ab5f1e20a6f8f998114",
    sha256: "e092279f04ad46a9ed5a1dd1bb3b74b1b695425946ec349a12ffd838870451c4",
    legacySha256: "6fc4426b54aa549a0019b8a75b8dea59164e71790a37ac56a045ad57f915f714",
    sample: "0.wav",
    files: [
      {
        remote: "encoder.int8.onnx",
        local: "encoder.int8.onnx",
        bytes: 652282309,
        sha256: "92a10bd9c23936ea0566c29f963bc57c2a5df4261b6a8921c39abea66557ca8b"
      },
      {
        remote: "decoder.int8.onnx",
        local: "decoder.int8.onnx",
        bytes: 7257753,
        sha256: "4d097bae3bac5c96018d5293ba39f1b657296102b142affda40378f38b020f41"
      },
      {
        remote: "joiner.int8.onnx",
        local: "joiner.int8.onnx",
        bytes: 1739080,
        sha256: "77a29f3e5ac7d37074e0af465391b80f314015d5b97f0f90c6c7767f1d56f428"
      },
      {
        remote: "tokens.txt",
        local: "tokens.txt",
        bytes: 9384,
        sha256: "ec182b70dd42113aff6c5372c75cac58c952443eb22322f57bbd7f53977d497d"
      },
      {
        remote: "test_wavs/0.wav",
        local: "0.wav",
        bytes: 237964,
        sha256: "5fceacff0315d49cb59fcc505bcecf1ed5f2f35c2897b1e65a59f30e5d922150"
      }
    ]
  }
];
var DEFAULT_MODEL = MODELS[0];
var DEFAULT_MODEL_ID = MODELS[0].id;
function findModel(id) {
  return MODELS.find((model) => model.id === id);
}
var modelSourceBaseUrl = (model) => HUGGINGFACE_BASE + model.repo + "/resolve/" + model.revision;
var modelPath = (model) => root() + "/" + model.id + "-" + model.sha256.slice(0, 12);
var legacyModelPath = (model) => root() + "/" + model.id + "-" + model.legacySha256.slice(0, 12);
function* hasExplicitSelection() {
  const selected = (yield* host.io.fs.readFile(selectionPath()))?.trim();
  return Boolean(selected && findModel(selected));
}
function* selectedModel() {
  const selected = (yield* host.io.fs.readFile(selectionPath()))?.trim();
  return (selected ? findModel(selected) : void 0) ?? DEFAULT_MODEL;
}
function* hasRuntime() {
  return yield* host.io.fs.fileExists(runtimePython());
}
function* isVerifiedModelDir(path, expectedSha256) {
  if ((yield* host.io.fs.readFile(path + "/.verified"))?.trim() !== expectedSha256) return false;
  for (const file of REQUIRED_MODEL_FILES) {
    if (!(yield* host.io.fs.fileExists(path + "/" + file))) return false;
  }
  return true;
}
function* installedModelPath(model) {
  const current = modelPath(model);
  if (yield* isVerifiedModelDir(current, model.sha256)) return current;
  const legacy = legacyModelPath(model);
  if (yield* isVerifiedModelDir(legacy, model.legacySha256)) return legacy;
  return null;
}
function* hasModel(model) {
  return (yield* installedModelPath(model)) !== null;
}

// transcriber/runtime/parakeet.py
var parakeet_default = `from __future__ import annotations\r
\r
import array\r
import contextlib\r
import hashlib\r
import json\r
import math\r
import os\r
from pathlib import Path\r
import platform\r
import re\r
import shutil\r
import struct\r
import subprocess\r
import sys\r
import threading\r
import time\r
import urllib.error\r
import urllib.parse\r
import urllib.request\r
import venv\r
import wave\r
\r
RATE = 16000\r
BYTES_PER_SAMPLE = 2\r
BYTES_PER_SECOND = RATE * BYTES_PER_SAMPLE\r
STEP_MS = 20\r
STEP_SAMPLES = RATE * STEP_MS // 1000\r
STEP_BYTES = STEP_SAMPLES * BYTES_PER_SAMPLE\r
MIN_TEST_RATE = 8000\r
MAX_TEST_RATE = 48000\r
FRAME_BYTES = RATE\r
MIN_BYTES = BYTES_PER_SECOND\r
LEAD_IN_BYTES = STEP_BYTES * 15\r
SOFT_WINDOW_BYTES = BYTES_PER_SECOND * 11\r
HARD_WINDOW_BYTES = BYTES_PER_SECOND * 15\r
WINDOW_BYTES = HARD_WINDOW_BYTES\r
MIN_SOFT_COMMIT_BYTES = BYTES_PER_SECOND * 6\r
MIN_HARD_COMMIT_BYTES = BYTES_PER_SECOND * 8\r
KEEP_TAIL_BYTES = STEP_BYTES * 15\r
MIN_PAUSE_COMMIT_BYTES = BYTES_PER_SECOND * 8\r
MEDIUM_PAUSE_STEPS = 35\r
LONG_PAUSE_STEPS = 60\r
SENTENCE_PAUSE_STEPS = 20\r
NATURAL_PAUSE_STEPS = MEDIUM_PAUSE_STEPS\r
PAUSE_LEAD_IN_STEPS = 2\r
SOFT_GAP_STEPS = 10\r
HARD_GAP_STEPS = 8\r
SOFT_LOOKBACK_STEPS = 225\r
MIN_VOICED_STEPS = 5\r
MAX_JSON_BYTES = 7800\r
FILE_CHUNK_SECONDS = 30\r
MAX_FILE_SECONDS = 30 * 60\r
SPEECH_RMS = 180\r
ABSOLUTE_FLOOR_RMS = 8.0\r
LOUD_SPEECH_RMS = 600.0\r
MAX_DECODE_GAIN = 32.0\r
SPEECH_SLICE_SAMPLES = RATE // 10\r
MAX_DICTIONARY_RULES = 200\r
MAX_RULE_CHARS = 128\r
_KEEP_PERIOD_ABBREVS = frozenset({\r
    "mr", "mrs", "ms", "dr", "prof", "sr", "jr", "st", "vs", "etc", "fig", "no", "inc", "ltd",\r
    "\u0433", "\u0434", "\u043A\u0432", "\u0443\u043B", "\u043F\u0440", "\u0441\u0442\u0440", "\u0440\u0438\u0441", "\u0441\u043C", "\u0441\u0440", "\u0438\u043C", "\u0434\u0440", "\u043F\u0440\u043E\u0444", "\u0430\u043A\u0430\u0434", "\u0442\u0435\u043B",\r
    "\u0442\u044B\u0441", "\u043C\u043B\u043D", "\u043C\u043B\u0440\u0434",\r
})\r
FILES = {"encoder.int8.onnx", "decoder.int8.onnx", "joiner.int8.onnx", "tokens.txt"}\r
CHUNK_BYTES = 256 * 1024\r
MIN_FREE_DISK_BYTES = 1_500_000_000\r
MAX_MODEL_BYTES = 825 * 1024 * 1024\r
SOURCE_HOST = "huggingface.co"\r
SOURCE_BASE_RE = re.compile(\r
    r"^/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0\\.6b-v[23]-int8/resolve/[0-9a-f]{40}$"\r
)\r
SHA256_RE = re.compile(r"^[0-9a-f]{64}$")\r
ALLOWED_REMOTE_RE = re.compile(\r
    r"^(?:encoder\\.int8\\.onnx|decoder\\.int8\\.onnx|joiner\\.int8\\.onnx|tokens\\.txt|test_wavs/(?:en|0)\\.wav)$"\r
)\r
ALLOWED_LOCAL_RE = re.compile(\r
    r"^(?:encoder\\.int8\\.onnx|decoder\\.int8\\.onnx|joiner\\.int8\\.onnx|tokens\\.txt|(?:en|0)\\.wav)$"\r
)\r
SOURCE_CHANGED_MESSAGE = (\r
    "The upstream model source has changed and no longer matches the pinned verification data. "\r
    "Dictation installation will work again after updating the Transcriber plugin."\r
)\r
\r
\r
class Cancelled(Exception):\r
    pass\r
\r
\r
class NeedsConvert(Exception):\r
    pass\r
\r
\r
def is_allowed_download_host(hostname):\r
    if not hostname:\r
        return False\r
    host = hostname.lower().rstrip(".")\r
    return (\r
        host == "huggingface.co"\r
        or host.endswith(".huggingface.co")\r
        or host == "hf.co"\r
        or host.endswith(".hf.co")\r
    )\r
\r
\r
class OwnerRedirects(urllib.request.HTTPRedirectHandler):\r
    def redirect_request(self, req, fp, code, msg, headers, newurl):\r
        dest = urllib.parse.urlsplit(newurl)\r
        if (\r
            dest.scheme != "https"\r
            or not is_allowed_download_host(dest.hostname)\r
            or dest.port not in (None, 443)\r
            or dest.username\r
            or dest.password\r
        ):\r
            raise ValueError("The model download redirected outside the supported model hosts.")\r
        return super().redirect_request(req, fp, code, msg, headers, newurl)\r
\r
\r
def python_supported():\r
    machine = platform.machine().lower()\r
    return (sys.version_info[:2] == (3, 12) and sys.maxsize > 2**32\r
            and (sys.platform != "win32" and machine in {"aarch64", "arm64", "amd64", "x86_64"}\r
                 or sys.platform == "win32" and machine in {"amd64", "x86_64"})\r
            and sys.platform in {"win32", "darwin", "linux"})\r
\r
\r
def worker(model):\r
    os.environ.setdefault("OMP_NUM_THREADS", "4")\r
    import sherpa_onnx\r
    return sherpa_onnx.OfflineRecognizer.from_transducer(\r
        encoder=str(model / "encoder.int8.onnx"),\r
        decoder=str(model / "decoder.int8.onnx"),\r
        joiner=str(model / "joiner.int8.onnx"),\r
        tokens=str(model / "tokens.txt"),\r
        sample_rate=RATE, model_type="nemo_transducer", num_threads=min(4, os.cpu_count() or 1),\r
        provider="cpu",\r
    )\r
\r
\r
def samples(pcm):\r
    values = array.array("h")\r
    values.frombytes(pcm)\r
    if sys.byteorder == "big":\r
        values.byteswap()\r
    return values\r
\r
\r
def heard(pcm):\r
    values = samples(pcm)\r
    if not values:\r
        return False\r
    threshold = SPEECH_RMS * SPEECH_RMS\r
    step = min(len(values), SPEECH_SLICE_SAMPLES)\r
    for start in range(0, len(values), step):\r
        chunk = values[start:start + step]\r
        if sum(value * value for value in chunk) >= len(chunk) * threshold:\r
            return True\r
    return False\r
\r
\r
def _clean_decoded_text(text):\r
    if "<unk>" in text:\r
        text = text.replace("<unk>", " ")\r
    return re.sub(r"\\s+", " ", text).strip()\r
\r
\r
def decode_raw(recognizer, pcm, sample_rate=RATE):\r
    waveform = samples(pcm)\r
    if not waveform:\r
        return ""\r
    peak = max(abs(min(waveform)), abs(max(waveform)))\r
    if peak == 0:\r
        return ""\r
    gain = min(MAX_DECODE_GAIN, max(1.0, 9000 / peak)) / 32768\r
    scaled = [value * gain for value in waveform]\r
    stream = recognizer.create_stream()\r
    stream.accept_waveform(sample_rate, scaled)\r
    recognizer.decode_stream(stream)\r
    text = _clean_decoded_text(stream.result.text)\r
    if not text and len(scaled) >= sample_rate // 2:\r
        pad = [0.0] * (sample_rate // 2)\r
        stream = recognizer.create_stream()\r
        stream.accept_waveform(sample_rate, pad + scaled + pad)\r
        recognizer.decode_stream(stream)\r
        text = _clean_decoded_text(stream.result.text)\r
    return text\r
\r
\r
def decode(recognizer, pcm, sample_rate=RATE):\r
    return decode_raw(recognizer, pcm, sample_rate=sample_rate)[:768]\r
\r
\r
def _json_line_bytes(committed, provisional):\r
    return (\r
        json.dumps({"committed": committed, "provisional": provisional}, ensure_ascii=False) + "\\n"\r
    ).encode("utf-8")\r
\r
\r
def _write_json_line(payload):\r
    raw = (json.dumps(payload, ensure_ascii=False) + "\\n").encode("utf-8")\r
    buf = getattr(sys.stdout, "buffer", None)\r
    if buf is not None:\r
        buf.write(raw)\r
        buf.flush()\r
    else:\r
        sys.stdout.write(raw.decode("utf-8"))\r
        sys.stdout.flush()\r
\r
\r
def result(committed="", provisional=""):\r
    if provisional and len(_json_line_bytes(committed, provisional)) > MAX_JSON_BYTES:\r
        provisional = ""\r
    assert len(_json_line_bytes(committed, provisional)) <= MAX_JSON_BYTES\r
    _write_json_line({"committed": committed, "provisional": provisional})\r
\r
\r
def step_rms_values(pcm):\r
    values = samples(pcm)\r
    count = len(values) // STEP_SAMPLES\r
    out = []\r
    for i in range(count):\r
        start = i * STEP_SAMPLES\r
        chunk = values[start:start + STEP_SAMPLES]\r
        out.append(math.sqrt(sum(v * v for v in chunk) / STEP_SAMPLES))\r
    return out\r
\r
\r
def speech_reference_rms(rms_steps, noise_floor=0.0):\r
    min_active = max(ABSOLUTE_FLOOR_RMS, noise_floor * 2.0, noise_floor + 8.0)\r
    active = sorted(r for r in rms_steps if r >= min_active)\r
    if not active:\r
        active = sorted(rms_steps)\r
    if not active:\r
        return ABSOLUTE_FLOOR_RMS\r
    return active[int((len(active) - 1) * 0.75)]\r
\r
\r
def adaptive_thresholds(rms_steps, speech_ref, session_floor=None):\r
    ordered = sorted(rms_steps)\r
    win_floor = ordered[max(0, int((len(ordered) - 1) * 0.02))] if ordered else 0.0\r
    floor = win_floor if session_floor is None else max(win_floor, session_floor)\r
    pause_rms = max(\r
        ABSOLUTE_FLOOR_RMS,\r
        min(speech_ref * 0.10, max(speech_ref * 0.04, floor * 2.2 + 6.0, floor + 10.0)),\r
    )\r
    soft_gap_rms = max(\r
        ABSOLUTE_FLOOR_RMS * 1.25,\r
        min(speech_ref * 0.14, max(speech_ref * 0.07, floor * 2.8 + 10.0, floor + 16.0)),\r
    )\r
    if session_floor is not None and session_floor > 0.0:\r
        pause_rms = max(pause_rms, min(speech_ref * 0.30, session_floor * 1.6 + 6.0))\r
        soft_gap_rms = max(soft_gap_rms, min(speech_ref * 0.35, session_floor * 1.9 + 10.0))\r
    return pause_rms, soft_gap_rms\r
\r
\r
class NoiseTracker:\r
    """Adaptive background-noise tracker for gain-independent speech detection."""\r
\r
    def __init__(self):\r
        self.floor = None\r
        self._flat_run = 0\r
\r
    def analyze_frame(self, pcm, window_active=False):\r
        rms = step_rms_values(pcm)\r
        if not rms:\r
            vals = samples(pcm)\r
            if not vals:\r
                return False\r
            frame_rms = math.sqrt(sum(v * v for v in vals) / len(vals))\r
            if frame_rms < ABSOLUTE_FLOOR_RMS:\r
                self._flat_run = 0\r
                self.floor = frame_rms if self.floor is None else min(self.floor, frame_rms)\r
                return False\r
            if self.floor is None:\r
                if frame_rms < LOUD_SPEECH_RMS:\r
                    self.floor = frame_rms\r
                    return False\r
                self.floor = 0.0\r
                return True\r
            thresh = max(ABSOLUTE_FLOOR_RMS, self.floor * 2.2, self.floor + 10.0)\r
            return frame_rms >= thresh\r
\r
        ordered = sorted(rms)\r
        n = len(ordered)\r
        p10 = ordered[max(0, int((n - 1) * 0.10))]\r
        p20 = ordered[max(0, int((n - 1) * 0.20))]\r
        p90 = ordered[min(n - 1, int((n - 1) * 0.90))]\r
        peak_step = ordered[-1]\r
\r
        if peak_step < ABSOLUTE_FLOOR_RMS:\r
            self._flat_run = 0\r
            self.floor = p20 if self.floor is None else min(self.floor, p20)\r
            return False\r
\r
        # Ignore leading digital-zero padding when estimating flatness or initial floor.\r
        nonzero = [r for r in ordered if r > 0.0]\r
        if p10 == 0.0 and len(nonzero) >= 5:\r
            nz_p10 = nonzero[max(0, int((len(nonzero) - 1) * 0.10))]\r
            nz_p20 = nonzero[max(0, int((len(nonzero) - 1) * 0.20))]\r
            nz_p90 = nonzero[min(len(nonzero) - 1, int((len(nonzero) - 1) * 0.90))]\r
            is_flat = (nz_p90 / nz_p10) < 2.0 and (peak_step / max(nz_p10, 1.0)) < 2.4\r
            floor_sample = nz_p20\r
        else:\r
            is_flat = p10 > 0.0 and (p90 / p10) < 1.65 and (peak_step / max(p10, 1.0)) < 2.1\r
            floor_sample = p20\r
\r
        if self.floor is None:\r
            if is_flat and peak_step < LOUD_SPEECH_RMS:\r
                self.floor = floor_sample\r
                self._flat_run = 1\r
                return False\r
            self.floor = 0.0 if (is_flat and peak_step >= LOUD_SPEECH_RMS) else min(p10, floor_sample)\r
            self._flat_run = 0\r
            return True\r
\r
        # If ambient floor drops sharply (e.g. quiet speech after louder room noise), lower floor\r
        # immediately before thresholding so quiet utterances are never missed.\r
        if not is_flat and p10 < self.floor * 0.5:\r
            self.floor = p10\r
\r
        speech_thresh = max(ABSOLUTE_FLOOR_RMS, self.floor * 2.2, self.floor + 10.0)\r
        is_speech = peak_step >= speech_thresh and (\r
            not is_flat or peak_step >= max(LOUD_SPEECH_RMS, self.floor * 2.8)\r
        )\r
\r
        if is_speech:\r
            self._flat_run = 0\r
            if p10 < self.floor:\r
                self.floor = 0.7 * self.floor + 0.3 * p10\r
            return True\r
\r
        if is_flat:\r
            self._flat_run += 1\r
            if not window_active:\r
                if self.floor < ABSOLUTE_FLOOR_RMS or floor_sample < self.floor * 0.5:\r
                    self.floor = floor_sample\r
                else:\r
                    self.floor = 0.85 * self.floor + 0.15 * floor_sample\r
            elif self._flat_run >= 4 and peak_step < LOUD_SPEECH_RMS:\r
                self.floor = max(self.floor, floor_sample)\r
        else:\r
            self._flat_run = 0\r
            if not window_active:\r
                if p10 < self.floor:\r
                    self.floor = 0.7 * self.floor + 0.3 * p10\r
                elif p20 < self.floor * 1.5:\r
                    self.floor = 0.92 * self.floor + 0.08 * p20\r
        return False\r
\r
    def is_only_background_noise(self, pcm):\r
        rms = step_rms_values(pcm)\r
        if not rms:\r
            vals = samples(pcm)\r
            if not vals:\r
                return True\r
            frame_rms = math.sqrt(sum(v * v for v in vals) / len(vals))\r
            floor = self.floor or 0.0\r
            return frame_rms < max(ABSOLUTE_FLOOR_RMS, floor * 2.2, floor + 10.0)\r
        ordered = sorted(rms)\r
        n = len(ordered)\r
        p10 = ordered[max(0, int((n - 1) * 0.10))]\r
        p90 = ordered[min(n - 1, int((n - 1) * 0.90))]\r
        peak_step = ordered[-1]\r
        if peak_step < ABSOLUTE_FLOOR_RMS:\r
            return True\r
        # Stationary unmodulated room/fan/breath noise (not loud speech).\r
        if p10 > 0.0 and (p90 / p10) < 2.2 and (peak_step / p10) < 2.6 and peak_step < LOUD_SPEECH_RMS:\r
            return True\r
        floor = self.floor if self.floor is not None else p10\r
        thresh = max(ABSOLUTE_FLOOR_RMS, floor * 2.2, floor + 10.0)\r
        min_voiced = min(MIN_VOICED_STEPS, n)\r
        return sum(1 for r in rms if r >= thresh) < min_voiced\r
\r
    def has_speech(self, pcm):\r
        return not self.is_only_background_noise(pcm)\r
\r
\r
def _find_quietest_span(rms_steps, lo, hi, span_steps):\r
    if hi < lo:\r
        return None\r
    sq = [r * r for r in rms_steps]\r
    window_sum = sum(sq[lo:lo + span_steps])\r
    sums = [window_sum]\r
    for start in range(lo + 1, hi + 1):\r
        window_sum += sq[start + span_steps - 1] - sq[start - 1]\r
        sums.append(window_sum)\r
    min_sum = min(sums)\r
    tie_cap = min_sum * 1.10\r
    best_offset = 0\r
    for offset, value in enumerate(sums):\r
        if value <= tie_cap:\r
            best_offset = offset\r
    best_start = lo + best_offset\r
    center = best_start + span_steps // 2\r
    return center, math.sqrt(max(0.0, sums[best_offset]) / span_steps)\r
\r
\r
def find_segment_cut(pcm, session_floor=None):\r
    """Decide whether to cut \`pcm\` now. Returns \`(cut_bytes, forced)\` or \`None\`."""\r
    nbytes = len(pcm)\r
    if nbytes < MIN_BYTES:\r
        return None\r
    rms_steps = step_rms_values(pcm)\r
    total_steps = len(rms_steps)\r
    if total_steps < MEDIUM_PAUSE_STEPS:\r
        return None\r
\r
    floor_hint = session_floor if session_floor is not None else min(rms_steps)\r
    speech_ref = speech_reference_rms(rms_steps, floor_hint)\r
    pause_rms, soft_gap_rms = adaptive_thresholds(rms_steps, speech_ref, session_floor)\r
    active_thresh = max(ABSOLUTE_FLOOR_RMS, pause_rms * 1.5)\r
\r
    min_pause_commit_steps = MIN_PAUSE_COMMIT_BYTES // STEP_BYTES\r
    min_soft_commit_steps = MIN_SOFT_COMMIT_BYTES // STEP_BYTES\r
    min_hard_commit_steps = MIN_HARD_COMMIT_BYTES // STEP_BYTES\r
\r
    # 1a. Natural trailing pause:\r
    # - Long pause (>= 1.2 s) commits any window >= 1.0 s.\r
    # - Medium pause (>= 0.7 s) commits once speech before the pause is substantial (>= 8.0 s),\r
    #   avoiding short chopped fragments that hurt model context.\r
    trailing_quiet = 0\r
    for r in reversed(rms_steps):\r
        if r <= pause_rms:\r
            trailing_quiet += 1\r
        else:\r
            break\r
    speech_end = total_steps - trailing_quiet\r
    if (\r
        speech_end > 0\r
        and any(r >= active_thresh for r in rms_steps[:speech_end])\r
        and (\r
            trailing_quiet >= LONG_PAUSE_STEPS\r
            or (trailing_quiet >= MEDIUM_PAUSE_STEPS and speech_end >= min_pause_commit_steps)\r
        )\r
    ):\r
        return (nbytes, False)\r
\r
    # 1b. Natural pause straddling the latest frame boundary (quiet pause ended, new speech began).\r
    min_prefix_steps = MIN_BYTES // STEP_BYTES\r
    recent_limit = max(min_prefix_steps, total_steps - (BYTES_PER_SECOND // STEP_BYTES))\r
    run_len = 0\r
    best_pause = None\r
    for idx, r in enumerate(rms_steps):\r
        if r <= pause_rms:\r
            run_len += 1\r
            if (idx + 1) >= recent_limit:\r
                run_start = idx - run_len + 1\r
                qualifies = (\r
                    (run_len >= LONG_PAUSE_STEPS and run_start >= min_prefix_steps)\r
                    or (run_len >= MEDIUM_PAUSE_STEPS and run_start >= min_pause_commit_steps)\r
                )\r
                if qualifies and any(v >= active_thresh for v in rms_steps[:run_start]):\r
                    best_pause = (run_start, idx + 1)\r
        else:\r
            run_len = 0\r
    if best_pause is not None:\r
        run_start, run_end = best_pause\r
        if not any(v >= active_thresh for v in rms_steps[run_end:]):\r
            return (nbytes, False)\r
        cut_step = max(run_start + 1, run_end - PAUSE_LEAD_IN_STEPS)\r
        if cut_step < total_steps:\r
            return (cut_step * STEP_BYTES, False)\r
\r
    # 2. Soft limit (>= 11.0 s): look back for a genuinely quiet 200 ms word/phrase gap.\r
    if nbytes >= SOFT_WINDOW_BYTES:\r
        tail_steps = KEEP_TAIL_BYTES // STEP_BYTES\r
        lo = max(min_soft_commit_steps, total_steps - tail_steps - SOFT_LOOKBACK_STEPS)\r
        hi = total_steps - tail_steps - SOFT_GAP_STEPS\r
        found = _find_quietest_span(rms_steps, lo, hi, SOFT_GAP_STEPS)\r
        if found is not None:\r
            center_step, gap_rms = found\r
            if gap_rms <= soft_gap_rms:\r
                if not any(r > pause_rms for r in rms_steps[center_step:]):\r
                    return None\r
                q_left = center_step\r
                while q_left > 0 and rms_steps[q_left - 1] <= pause_rms:\r
                    q_left -= 1\r
                q_right = center_step\r
                while q_right < total_steps and rms_steps[q_right] <= pause_rms:\r
                    q_right += 1\r
                forced = (q_right - q_left) < SENTENCE_PAUSE_STEPS\r
                return (center_step * STEP_BYTES, forced)\r
\r
    # 3. Hard limit (>= 15.0 s): unbroken speech without a 200 ms pause; cut at the quietest\r
    # 160 ms stretch in [8.0 s, len - 0.3 s] so memory and preview latency stay bounded.\r
    if nbytes >= HARD_WINDOW_BYTES:\r
        tail_steps = KEEP_TAIL_BYTES // STEP_BYTES\r
        lo = min_hard_commit_steps\r
        hi = total_steps - tail_steps - HARD_GAP_STEPS\r
        found = _find_quietest_span(rms_steps, lo, hi, HARD_GAP_STEPS)\r
        if found is not None:\r
            center_step, _ = found\r
            if not any(r > pause_rms for r in rms_steps[center_step:]):\r
                return (nbytes, False)\r
            return (center_step * STEP_BYTES, True)\r
        return (nbytes, True)\r
\r
    return None\r
\r
\r
def preview_interval_bytes(window_bytes, last_decode_secs):\r
    if window_bytes <= BYTES_PER_SECOND * 6:\r
        base_secs = 1.0\r
    elif window_bytes <= BYTES_PER_SECOND * 10:\r
        base_secs = 2.0\r
    else:\r
        base_secs = 3.0\r
    paced_secs = min(4.0, max(base_secs, last_decode_secs * 2.5))\r
    return int(paced_secs * BYTES_PER_SECOND)\r
\r
\r
def strip_forced_cut_period(text):\r
    """Remove a single trailing full stop invented at a forced mid-speech cut.\r
\r
    Preserves '?', '!', ellipses ('...'), abbreviations, uppercase initials, and numbers.\r
    Never lower-cases the following piece so proper names and acronyms are not corrupted.\r
    """\r
    stripped = text.rstrip()\r
    if not stripped.endswith(".") or stripped.endswith(".."):\r
        return stripped\r
    stem = stripped[:-1]\r
    if not stem:\r
        return stripped\r
    parts = stem.split()\r
    if not parts:\r
        return stripped\r
    last_token = parts[-1].strip("\\"'()[]\xAB\xBB")\r
    if (\r
        not last_token\r
        or (len(last_token) == 1 and last_token.isupper())\r
        or "." in last_token\r
        or any(ch.isdigit() for ch in last_token)\r
        or last_token.lower() in _KEEP_PERIOD_ABBREVS\r
    ):\r
        return stripped\r
    return stem\r
\r
\r
def _is_word_char(ch):\r
    return bool(ch) and (ch.isalnum() or ch == "_")\r
\r
\r
def _aligned_lower(text):\r
    lower = text.lower()\r
    if len(lower) == len(text):\r
        return lower\r
    return "".join(ch.lower() if len(ch.lower()) == 1 else ch for ch in text)\r
\r
\r
def load_dictionary(path):\r
    if not path:\r
        return ()\r
    try:\r
        raw = json.loads(Path(path).read_text(encoding="utf-8"))\r
    except Exception:\r
        return ()\r
    if not isinstance(raw, list):\r
        return ()\r
    seen = {}\r
    order = 0\r
    for item in raw:\r
        if not isinstance(item, list) or len(item) != 2:\r
            continue\r
        wrong, right = item\r
        if not isinstance(wrong, str) or not isinstance(right, str):\r
            continue\r
        wrong = wrong.strip()\r
        right = right.strip()\r
        if not wrong or not right or len(wrong) > MAX_RULE_CHARS or len(right) > MAX_RULE_CHARS:\r
            continue\r
        key = _aligned_lower(wrong)\r
        if key not in seen and len(seen) >= MAX_DICTIONARY_RULES:\r
            continue\r
        seen[key] = (order, key, right)\r
        order += 1\r
    ordered = sorted(seen.values(), key=lambda entry: (-len(entry[1]), entry[0]))\r
    return tuple((wrong, right) for _, wrong, right in ordered)\r
\r
\r
def apply_dictionary(text, rules):\r
    if not text or not rules:\r
        return text\r
    lower = _aligned_lower(text)\r
    out = []\r
    i = 0\r
    length = len(text)\r
    while i < length:\r
        matched = None\r
        for wrong, right in rules:\r
            if not wrong or not lower.startswith(wrong, i):\r
                continue\r
            end = i + len(wrong)\r
            if _is_word_char(wrong[0]) and i > 0 and _is_word_char(text[i - 1]):\r
                continue\r
            if _is_word_char(wrong[-1]) and end < length and _is_word_char(text[end]):\r
                continue\r
            matched = (wrong, right)\r
            break\r
        if matched is not None:\r
            out.append(matched[1])\r
            i += len(matched[0])\r
        else:\r
            out.append(text[i])\r
            i += 1\r
    return "".join(out)\r
\r
\r
class _StreamLoader:\r
    def __init__(self, model):\r
        self._done = threading.Event()\r
        self._recognizer = None\r
        self._error = None\r
        self._thread = threading.Thread(\r
            target=self._run, args=(model,), name="parakeet-model-load", daemon=True\r
        )\r
        self._thread.start()\r
\r
    def _run(self, model):\r
        try:\r
            self._recognizer = worker(model)\r
        except Exception as failure:\r
            self._error = f"Could not load the local model: {failure}"[:420]\r
        finally:\r
            self._done.set()\r
\r
    def failed(self):\r
        return self._done.is_set() and self._error is not None\r
\r
    def get(self):\r
        self._done.wait()\r
        if self._error is not None:\r
            _write_json_line({"error": self._error})\r
            return None\r
        return self._recognizer\r
\r
\r
def streaming(model, rules=()):\r
    source = sys.stdin.buffer\r
    # Start loading immediately so model init overlaps mic setup and lead-in audio.\r
    loader = _StreamLoader(model)\r
    recognizer = None\r
    tracker = NoiseTracker()\r
    lead_in = bytearray()\r
    window = bytearray()\r
    window_has_speech = False\r
    ever_heard_speech = False\r
    last = ""\r
    since_preview = 0\r
    last_decode_secs = 0.0\r
\r
    def ensure_recognizer():\r
        nonlocal recognizer\r
        if recognizer is None:\r
            recognizer = loader.get()\r
        return recognizer\r
\r
    def decode_piece(active, pcm_bytes, forced=False):\r
        nonlocal last_decode_secs\r
        started = time.monotonic()\r
        decoded = decode(active, pcm_bytes)\r
        last_decode_secs = time.monotonic() - started\r
        replaced = apply_dictionary(decoded, rules)\r
        if forced:\r
            replaced = strip_forced_cut_period(replaced)\r
        if len(_json_line_bytes(replaced, "")) <= MAX_JSON_BYTES:\r
            return replaced\r
        plain = strip_forced_cut_period(decoded) if forced else decoded\r
        assert len(_json_line_bytes(plain, "")) <= MAX_JSON_BYTES\r
        return plain\r
\r
    while header := source.read(4):\r
        if len(header) != 4:\r
            raise ValueError("Incomplete microphone frame.")\r
        size, = struct.unpack("<I", header)\r
        if size > FRAME_BYTES or size % 2:\r
            raise ValueError("Invalid microphone frame.")\r
        if not size:\r
            if window and (window_has_speech or ever_heard_speech) and not tracker.is_only_background_noise(window):\r
                active = ensure_recognizer()\r
                if active is None:\r
                    return\r
                result(decode_piece(active, window, forced=False))\r
            else:\r
                result("")\r
            return\r
        pcm = source.read(size)\r
        if len(pcm) != size:\r
            raise ValueError("Incomplete microphone audio.")\r
        speech = tracker.analyze_frame(pcm, window_active=bool(window))\r
        if not window and not speech:\r
            if loader.failed():\r
                loader.get()\r
                return\r
            lead_in.extend(pcm)\r
            if len(lead_in) > LEAD_IN_BYTES:\r
                del lead_in[:len(lead_in) - LEAD_IN_BYTES]\r
            result()\r
            continue\r
        if loader.failed():\r
            loader.get()\r
            return\r
        if not window and lead_in:\r
            window.extend(lead_in)\r
            lead_in.clear()\r
        window.extend(pcm)\r
        if speech:\r
            window_has_speech = True\r
            ever_heard_speech = True\r
        since_preview += size\r
        cut = find_segment_cut(window, tracker.floor) if window_has_speech else None\r
        if cut is not None:\r
            cut_bytes, forced = cut\r
            prefix = bytes(window[:cut_bytes])\r
            del window[:cut_bytes]\r
            if not window:\r
                lead_in.clear()\r
                window_has_speech = False\r
            else:\r
                # Never clear or drop a quiet rest after a mid-session commit because of the gate alone.\r
                window_has_speech = True\r
            if not tracker.is_only_background_noise(prefix):\r
                active = ensure_recognizer()\r
                if active is None:\r
                    return\r
                committed = decode_piece(active, prefix, forced=forced)\r
            else:\r
                committed = ""\r
            last = ""\r
            since_preview = len(window)\r
            result(committed)\r
        else:\r
            if since_preview >= preview_interval_bytes(len(window), last_decode_secs):\r
                if not tracker.is_only_background_noise(window):\r
                    active = ensure_recognizer()\r
                    if active is None:\r
                        return\r
                    last = decode_piece(active, window, forced=False)\r
                since_preview = 0\r
            result(provisional=last)\r
\r
\r
def test_model(model, sample):\r
    with wave.open(str(model / sample), "rb") as clip:\r
        rate = clip.getframerate()\r
        if not (MIN_TEST_RATE <= rate <= MAX_TEST_RATE) or clip.getnchannels() != 1 or clip.getsampwidth() != 2:\r
            raise ValueError("This model's bundled test clip uses an unsupported format.")\r
        text = decode(worker(model), clip.readframes(rate * 12), sample_rate=rate)\r
    if not text:\r
        raise ValueError("The bundled test clip produced no transcript.")\r
    print("Bundled English test: " + text)\r
\r
\r
def read_pcm16_wav_chunks(wav_path):\r
    try:\r
        with wave.open(str(wav_path), "rb") as clip:\r
            rate = clip.getframerate()\r
            if rate != RATE or clip.getnchannels() != 1 or clip.getsampwidth() != 2:\r
                raise NeedsConvert("Audio must be 16kHz mono 16-bit PCM WAV.")\r
            chunk_frames = RATE * FILE_CHUNK_SECONDS\r
            remaining_frames = RATE * MAX_FILE_SECONDS\r
            chunks = []\r
            while remaining_frames > 0:\r
                pcm = clip.readframes(min(chunk_frames, remaining_frames))\r
                if not pcm:\r
                    break\r
                remaining_frames -= len(pcm) // 2\r
                if heard(pcm):\r
                    chunks.append(pcm)\r
            return chunks\r
    except wave.Error as err:\r
        raise NeedsConvert(f"Audio is not an uncompressed PCM WAV: {err}") from err\r
\r
\r
def transcribe_file(model, wav_path, rules=()):\r
    chunks = read_pcm16_wav_chunks(wav_path)\r
    if not chunks:\r
        _write_json_line({"text": ""})\r
        return\r
    with exclusive_job(model.parent, ".inference-lock"):\r
        recognizer = worker(model)\r
        parts = []\r
        for pcm in chunks:\r
            segment = decode_raw(recognizer, pcm, sample_rate=RATE)\r
            if segment:\r
                parts.append(segment)\r
    text = apply_dictionary(" ".join(parts).strip(), rules)\r
    _write_json_line({"text": text})\r
\r
\r
@contextlib.contextmanager\r
def exclusive_job(root, name):\r
    with (root / name).open("a+b") as lock:\r
        if sys.platform == "win32":\r
            import msvcrt\r
            if lock.tell() == 0:\r
                lock.write(b"0")\r
                lock.flush()\r
            lock.seek(0)\r
            msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)\r
        else:\r
            import fcntl\r
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)\r
        yield\r
\r
\r
def validate_source_base(base_url):\r
    source = urllib.parse.urlsplit(base_url)\r
    if (\r
        source.scheme != "https"\r
        or source.hostname != SOURCE_HOST\r
        or source.port not in (None, 443)\r
        or source.username\r
        or source.password\r
        or source.query\r
        or source.fragment\r
        or not SOURCE_BASE_RE.fullmatch(source.path)\r
    ):\r
        raise ValueError("The model is outside the supported immutable model source.")\r
    return base_url\r
\r
\r
def compute_manifest_sha256(entries):\r
    canonical = "".join(\r
        f"{local} {size} {digest}\\n" for local, size, digest in sorted(entries, key=lambda item: item[0])\r
    )\r
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()\r
\r
\r
def parse_file_manifest(files_json, expected_manifest_sha256):\r
    if not isinstance(expected_manifest_sha256, str) or not SHA256_RE.fullmatch(expected_manifest_sha256):\r
        raise ValueError("Invalid model verification manifest.")\r
    try:\r
        raw = json.loads(files_json)\r
    except Exception as err:\r
        raise ValueError("Invalid model verification manifest.") from err\r
    if not isinstance(raw, list) or not raw:\r
        raise ValueError("Invalid model verification manifest.")\r
    specs = []\r
    seen_local = set()\r
    total_bytes = 0\r
    for item in raw:\r
        if not isinstance(item, dict):\r
            raise ValueError("Invalid model verification manifest.")\r
        remote = item.get("remote")\r
        local = item.get("local")\r
        size = item.get("bytes")\r
        digest = item.get("sha256")\r
        if (\r
            not isinstance(remote, str)\r
            or not ALLOWED_REMOTE_RE.fullmatch(remote)\r
            or not isinstance(local, str)\r
            or not ALLOWED_LOCAL_RE.fullmatch(local)\r
            or local in seen_local\r
            or not isinstance(size, int)\r
            or isinstance(size, bool)\r
            or size <= 0\r
            or not isinstance(digest, str)\r
            or not SHA256_RE.fullmatch(digest)\r
        ):\r
            raise ValueError("Invalid model verification manifest.")\r
        seen_local.add(local)\r
        total_bytes += size\r
        specs.append({"remote": remote, "local": local, "bytes": size, "sha256": digest})\r
    if not FILES.issubset(seen_local) or not any(name.endswith(".wav") for name in seen_local):\r
        raise ValueError("The model manifest is missing required model files.")\r
    if total_bytes > MAX_MODEL_BYTES:\r
        raise ValueError("The model exceeds the installation bound.")\r
    if compute_manifest_sha256([(s["local"], s["bytes"], s["sha256"]) for s in specs]) != expected_manifest_sha256:\r
        raise ValueError("The model verification manifest does not match its pinned SHA-256.")\r
    return specs\r
\r
\r
def download_file(url, target, expected_bytes, expected_hash, checkpoint, progress_state):\r
    opener = urllib.request.build_opener(OwnerRedirects())\r
    request = urllib.request.Request(\r
        url,\r
        headers={"User-Agent": "Domios-Transcriber", "Accept-Encoding": "identity"},\r
    )\r
    digest = hashlib.sha256()\r
    received = 0\r
    content_length = None\r
    try:\r
        with opener.open(request, timeout=30) as response:\r
            raw_length = response.headers.get("Content-Length")\r
            if raw_length is not None:\r
                try:\r
                    content_length = int(raw_length.strip())\r
                except ValueError:\r
                    content_length = None\r
                if content_length is not None and content_length != expected_bytes:\r
                    raise ValueError(SOURCE_CHANGED_MESSAGE)\r
            with target.open("xb") as output:\r
                while True:\r
                    checkpoint()\r
                    chunk = response.read(CHUNK_BYTES)\r
                    if not chunk:\r
                        break\r
                    received += len(chunk)\r
                    if received > expected_bytes:\r
                        raise ValueError(SOURCE_CHANGED_MESSAGE)\r
                    digest.update(chunk)\r
                    output.write(chunk)\r
                    progress_state["received"] += len(chunk)\r
                    if progress_state["received"] >= progress_state["next_progress"]:\r
                        total = progress_state["total"]\r
                        checkpoint(\r
                            f"Downloading model: {progress_state['received'] // 1000000} / {math.ceil(total / 1000000)} MB"\r
                        )\r
                        progress_state["next_progress"] = progress_state["received"] + 4 * 1024 * 1024\r
    except urllib.error.HTTPError as err:\r
        if err.code in {404, 410}:\r
            raise ValueError(SOURCE_CHANGED_MESSAGE) from err\r
        raise\r
    if received != expected_bytes:\r
        if content_length is not None and content_length == expected_bytes:\r
            raise ValueError(\r
                "The model download ended early due to an interrupted connection. Check your connection and try again."\r
            )\r
        raise ValueError(SOURCE_CHANGED_MESSAGE)\r
    actual_hash = digest.hexdigest()\r
    if actual_hash != expected_hash:\r
        raise ValueError(SOURCE_CHANGED_MESSAGE)\r
    return (received, actual_hash)\r
\r
\r
def download_model_files(base_url, target_dir, specs, expected_manifest_sha256, checkpoint):\r
    validate_source_base(base_url)\r
    target_dir.mkdir()\r
    total_bytes = sum(spec["bytes"] for spec in specs)\r
    progress_state = {"received": 0, "total": total_bytes, "next_progress": 0}\r
    verified_entries = []\r
    for spec in specs:\r
        url = f"{base_url}/{spec['remote']}"\r
        actual_bytes, actual_hash = download_file(\r
            url,\r
            target_dir / spec["local"],\r
            spec["bytes"],\r
            spec["sha256"],\r
            checkpoint,\r
            progress_state,\r
        )\r
        verified_entries.append((spec["local"], actual_bytes, actual_hash))\r
    checkpoint("Verifying model files\u2026")\r
    actual_manifest_sha256 = compute_manifest_sha256(verified_entries)\r
    if actual_manifest_sha256 != expected_manifest_sha256:\r
        raise ValueError(SOURCE_CHANGED_MESSAGE)\r
    (target_dir / ".verified").write_text(actual_manifest_sha256, encoding="utf-8")\r
\r
\r
def install_runtime(target):\r
    venv.EnvBuilder(with_pip=True, symlinks=False).create(target)\r
    binary = target / ("Scripts/python.exe" if sys.platform == "win32" else "bin/python3.12")\r
    requirements = Path(__file__).with_name("requirements.txt")\r
    environment = os.environ.copy()\r
    environment["PIP_CONFIG_FILE"] = os.devnull\r
    subprocess.run(\r
        [str(binary), "-I", "-m", "pip", "--isolated", "--disable-pip-version-check",\r
         "install", "--no-input", "--no-cache-dir", "--no-deps", "--only-binary=:all:",\r
         "--index-url", "https://pypi.org/simple", "--timeout", "15", "--retries", "0",\r
         "--require-hashes", "-r", str(requirements)],\r
        env=environment, check=True, timeout=180,\r
    )\r
    subprocess.run([str(binary), "-I", "-c", "import sherpa_onnx"], check=True, timeout=20)\r
\r
\r
def install(root, runtime, destination, base_url, files_json, manifest_sha256, nonce):\r
    if not python_supported():\r
        raise ValueError("Install a supported 64-bit Python 3.12 to use local CPU dictation.")\r
    if (not nonce or not all(ch.isascii() and (ch.isalnum() or ch == "-") for ch in nonce)\r
            or destination.parent != root or Path(runtime).name != runtime):\r
        raise ValueError("Invalid installation destination.")\r
    validate_source_base(base_url)\r
    specs = parse_file_manifest(files_json, manifest_sha256)\r
    total_bytes = sum(spec["bytes"] for spec in specs)\r
    required_free = max(MIN_FREE_DISK_BYTES, total_bytes * 2)\r
    root.mkdir(exist_ok=True, parents=True)\r
    progress = root / f".progress-{nonce}"\r
    cancelling = root / f".cancel-{nonce}"\r
    expires = time.monotonic() + 850\r
\r
    def checkpoint(message=None):\r
        if cancelling.exists():\r
            raise Cancelled()\r
        if time.monotonic() > expires:\r
            raise TimeoutError("The installation reached its time limit.")\r
        if message:\r
            progress.write_text(message, encoding="utf-8")\r
\r
    try:\r
        with exclusive_job(root, ".install-lock"):\r
            stage = root / ".owned-install-stage"\r
            marker = stage / ".transcriber-install"\r
            if stage.exists():\r
                if stage.is_symlink() or not marker.is_file():\r
                    raise ValueError("The model staging path is occupied.")\r
                shutil.rmtree(stage)\r
            stage.mkdir()\r
            marker.touch(exist_ok=False)\r
            try:\r
                runtime_path = root / runtime\r
                if shutil.disk_usage(root).free < required_free:\r
                    raise ValueError("Free at least 1.5 GB in the instance data directory to install this model.")\r
                if not runtime_path.exists():\r
                    checkpoint("Installing the pinned local CPU runtime\u2026")\r
                    install_runtime(stage / "runtime")\r
                if not destination.exists():\r
                    download_model_files(base_url, stage / "model", specs, manifest_sha256, checkpoint)\r
                checkpoint()\r
                if (stage / "runtime").exists():\r
                    (stage / "runtime").rename(runtime_path)\r
                if (stage / "model").exists():\r
                    checkpoint()\r
                    (stage / "model").rename(destination)\r
            finally:\r
                shutil.rmtree(stage)\r
    finally:\r
        progress.unlink(missing_ok=True)\r
        cancelling.unlink(missing_ok=True)\r
\r
\r
def main():\r
    mode, *args = sys.argv[1:]\r
    if mode in {"stream", "test"}:\r
        model = Path(args[0])\r
        with exclusive_job(model.parent, ".inference-lock"):\r
            if mode == "stream":\r
                dict_path = args[1] if len(args) > 1 and args[1] else None\r
                streaming(model, load_dictionary(dict_path))\r
            else:\r
                test_model(model, args[1])\r
    elif mode == "transcribe-file":\r
        if len(args) < 2:\r
            raise ValueError("Usage: parakeet.py transcribe-file <model> <wav> [dictionary.json]")\r
        model = Path(args[0])\r
        wav_path = Path(args[1])\r
        dict_path = args[2] if len(args) > 2 and args[2] else None\r
        transcribe_file(model, wav_path, load_dictionary(dict_path))\r
    elif mode == "--transcribe-file":\r
        if not args:\r
            raise ValueError("Usage: parakeet.py --transcribe-file <wav> <model> [dictionary.json]")\r
        wav_path = Path(args[0])\r
        model = None\r
        dict_path = None\r
        i = 1\r
        while i < len(args):\r
            if args[i] == "--model" and i + 1 < len(args):\r
                model = Path(args[i + 1])\r
                i += 2\r
            elif args[i] == "--dictionary" and i + 1 < len(args):\r
                dict_path = args[i + 1]\r
                i += 2\r
            elif model is None:\r
                model = Path(args[i])\r
                i += 1\r
            elif dict_path is None:\r
                dict_path = args[i]\r
                i += 1\r
            else:\r
                i += 1\r
        if model is None:\r
            raise ValueError("Missing model directory for --transcribe-file.")\r
        transcribe_file(model, wav_path, load_dictionary(dict_path))\r
    elif mode == "install":\r
        root, runtime, path, base_url, files_json, manifest_sha256, nonce = args\r
        install(Path(root), runtime, Path(path), base_url, files_json, manifest_sha256, nonce)\r
    else:\r
        raise ValueError("Unknown dictation worker mode.")\r
\r
\r
if __name__ == "__main__":\r
    try:\r
        main()\r
    except Cancelled:\r
        sys.exit(3)\r
    except NeedsConvert as notice:\r
        print(json.dumps({"needs_convert": True, "reason": str(notice)}, ensure_ascii=True), flush=True)\r
        sys.exit(4)\r
    except Exception as error:\r
        message = (str(error) or type(error).__name__)[:420]\r
        if len(sys.argv) > 1 and sys.argv[1] in {"stream", "transcribe-file", "--transcribe-file"}:\r
            print(json.dumps({"error": message}, ensure_ascii=True), flush=True)\r
        else:\r
            print(message, file=sys.stderr, flush=True)\r
        sys.exit(1)\r
`;

// transcriber/runtime/requirements.txt
var requirements_default = "sherpa-onnx==2.0.2 \\\r\n    --hash=sha256:afc9f22ffc99d95855f8d281f17151674ecc1f9c4ec7deac15977fc8dbf3892c \\\r\n    --hash=sha256:fded4d4b7976208b5fefd29848d2c9dd8d32ddf4d8896176a2d41550906b7d4b \\\r\n    --hash=sha256:ed4696a1d97ef8f87b1a1cf2c6df0487b4bb7225540156916520a9a2a1e037a6 \\\r\n    --hash=sha256:1f3b170df13a279dfa1f9151e76b98d06df297fa0621364bec7ebbfc2c81c80a \\\r\n    --hash=sha256:47375cbb646f9514fb352c0c68154d787d7d4a3cefd4a90c3bc2918a35eba8fb \\\r\n    --hash=sha256:c54caa5c3ef56c630946382a8effbad87bc61a9e04378b667c1b92280cb26423\r\nsherpa-onnx-core==2.0.2 \\\r\n    --hash=sha256:5b2944fc8fc82ba7d2209b5637e296db01c40652abc343c9973ad45146662cd1 \\\r\n    --hash=sha256:481844a574e30ad2942bb78aae27d679e8e34fa11dbeea6e093126101f9367f7 \\\r\n    --hash=sha256:bce087ab2562ce216829490b1f87c37f5a3f18b773e088f6a0ddaf530c31c020 \\\r\n    --hash=sha256:11e7f94346ae6b812a4eb9371c1ffd0da36a49d33ab79c411a42085e80b565ec \\\r\n    --hash=sha256:ce8ebd70fa5fe887991bccaacaa86fc21ae64c843b7db4e76c7950695265895e \\\r\n    --hash=sha256:41df86dec3e321b0e40d8d6970aff294006eb65f6d3a4410aaddd8c9a42fc85a\r\n";

// transcriber/src/setup.ts
var MAX_PROGRESS_CHARS = 180;
var MAX_OUTPUT_CHARS = 360;
var MAX_ERROR_CHARS = 400;
var WORKER_VERSION = "0.5.4";
function fnv1aHex(input) {
  let hash = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}
var WORKER_TAG = WORKER_VERSION + "-" + fnv1aHex(parakeet_default + "\0" + requirements_default);
var fs = () => host.io.fs;
var activeJob = null;
var lastJob = null;
var starting = false;
var glanceNotice = null;
var nonceCounter = 0;
function boundText(value, maxChars) {
  return String(value || "").replace(/\r\n/g, "\n").trim().slice(0, maxChars);
}
function makeNonce() {
  nonceCounter = (nonceCounter + 1) % 1e6;
  return host.unixNowMs().toString(36) + "-" + nonceCounter.toString(36) + "-" + Math.random().toString(36).slice(2, 10);
}
function isSetupStarting() {
  return starting;
}
function currentGlanceNotice() {
  return glanceNotice;
}
function stagedWorkerDir() {
  return root() + "/.worker-" + WORKER_TAG;
}
function classifyFailure(rawMessage, exitCode, mode) {
  const message = boundText(rawMessage, MAX_ERROR_CHARS) || "The local dictation runtime returned an error.";
  const lower = message.toLowerCase();
  let code = "runtime_error";
  if (lower.includes("denied") || lower.includes("not in subprocess.allow") || lower.includes("permission denied") || lower.includes("not allowed") || lower.includes("refused by host") || lower.includes("agent_commands")) {
    code = "host_refused";
  } else if (lower.includes("64-bit python 3.12") || lower.includes("supported 64-bit python")) {
    code = "python_unsupported";
  } else if (lower.includes("executable not found") || lower.includes("enoent") || lower.includes("cannot find the file") || lower.includes("no such file or directory") || lower.includes("not found") && (lower.includes("python") || exitCode === void 0)) {
    code = "python_missing";
  } else if (lower.includes("free at least 1.5 gb") || lower.includes("no space left")) {
    code = "disk_space";
  } else if (lower.includes("sha-256") || lower.includes("pinned length") || lower.includes("pinned verification") || lower.includes("source has changed") || lower.includes("verification manifest") || lower.includes("supported immutable model source") || lower.includes("invalid model archive") || lower.includes("missing required model files") || lower.includes("installation bound") || lower.includes("staging path is occupied") || lower.includes("without producing a verified")) {
    code = "verification_failed";
  } else if (lower.includes("install-lock") || lower.includes("inference-lock") || lower.includes("resource temporarily unavailable") || lower.includes("permissionerror")) {
    code = "lock_busy";
  } else if (lower.includes("time limit") || lower.includes("timed out") || lower.includes("timeout")) {
    code = "timeout";
  } else if (lower.includes("redirected outside") || lower.includes("urlerror") || lower.includes("httperror") || lower.includes("connection") || lower.includes("ssl") || lower.includes("pypi") || lower.includes("huggingface.co") || lower.includes("hf.co") || lower.includes("github.com")) {
    code = "network_error";
  } else if (mode === "test" && lower.includes("unsupported format")) {
    code = "test_unsupported_sample";
  } else if (mode === "test" && lower.includes("no transcript")) {
    code = "test_no_speech";
  }
  return exitCode !== void 0 ? { code, message, exitCode } : { code, message };
}
function parseInstallProgress(raw, cancelled) {
  if (cancelled) {
    return { stage: "cancelling", message: "Cancelling installation\u2026" };
  }
  const text = boundText(raw || "", MAX_PROGRESS_CHARS);
  if (!text) {
    return { stage: "starting", message: "Preparing installation\u2026" };
  }
  const downloadMatch = text.match(/^Downloading model:\s*(\d+)\s*\/\s*(\d+)\s*MB\b/i);
  if (downloadMatch) {
    return {
      stage: "downloading_model",
      message: text,
      downloadedMb: Number(downloadMatch[1]),
      totalMb: Number(downloadMatch[2])
    };
  }
  if (/runtime/i.test(text)) {
    return { stage: "installing_runtime", message: text };
  }
  if (/verify|unpack/i.test(text)) {
    return { stage: "verifying_and_unpacking", message: text };
  }
  return { stage: "starting", message: text };
}
function* snapshotActiveJob(current) {
  let progress2;
  if (current.mode === "test") {
    progress2 = {
      stage: "testing_model",
      message: "Loading the model and recognizing its English test sample\u2026"
    };
  } else {
    const raw = current.cancelled ? null : yield* fs().readFile(root() + "/.progress-" + current.nonce);
    progress2 = parseInstallProgress(raw, current.cancelled);
  }
  return {
    jobId: current.id,
    mode: current.mode,
    modelId: current.model.id,
    modelLabel: current.model.label,
    origin: current.origin,
    state: current.cancelled ? "cancelling" : "running",
    startedAtMs: current.startedAtMs,
    progress: progress2
  };
}
function noticeFromTerminalJob(snapshot) {
  if (snapshot.state === "cancelled") {
    return { kind: "note", body: "Installation cancelled." };
  }
  if (snapshot.state === "failed") {
    return {
      kind: "note",
      level: "error",
      body: snapshot.failure?.message || "The local dictation runtime returned an error."
    };
  }
  if (snapshot.mode === "test") {
    return { kind: "note", body: snapshot.output || "The test produced no speech." };
  }
  return { kind: "note", body: snapshot.modelLabel + " installed." };
}
function* cleanupInstallMarkers(nonce) {
  yield* fs().removeFile(root() + "/.cancel-" + nonce);
  yield* fs().removeFile(root() + "/.progress-" + nonce);
}
function* collectJob() {
  if (!activeJob) return;
  const current = activeJob;
  const status = yield { op: "execPoll", job: current.id };
  if (activeJob !== current) return;
  if (!status) {
    const failure = {
      code: "job_lost",
      message: "The host no longer tracks this background job. Check dictation-status before retrying."
    };
    const terminal2 = {
      jobId: current.id,
      mode: current.mode,
      modelId: current.model.id,
      modelLabel: current.model.label,
      origin: current.origin,
      state: "failed",
      startedAtMs: current.startedAtMs,
      finishedAtMs: host.unixNowMs(),
      progress: { stage: "failed", message: failure.message },
      failure
    };
    lastJob = terminal2;
    glanceNotice = noticeFromTerminalJob(terminal2);
    activeJob = null;
    yield { op: "execClose", job: current.id };
    if (current.mode === "install") yield* cleanupInstallMarkers(current.nonce);
    return;
  }
  if (status.done === false) return;
  if (status.done !== true) {
    if (typeof status.error === "string" && status.error.trim().length > 0) {
      const failure = classifyFailure(status.error, status.code, current.mode);
      const terminal2 = {
        jobId: current.id,
        mode: current.mode,
        modelId: current.model.id,
        modelLabel: current.model.label,
        origin: current.origin,
        state: "failed",
        startedAtMs: current.startedAtMs,
        finishedAtMs: host.unixNowMs(),
        progress: { stage: "failed", message: failure.message },
        failure
      };
      lastJob = terminal2;
      glanceNotice = noticeFromTerminalJob(terminal2);
      activeJob = null;
      yield { op: "execClose", job: current.id };
      if (current.mode === "install") yield* cleanupInstallMarkers(current.nonce);
    }
    return;
  }
  const finishedAtMs = host.unixNowMs();
  let terminal;
  if (status.code === 3) {
    terminal = {
      jobId: current.id,
      mode: current.mode,
      modelId: current.model.id,
      modelLabel: current.model.label,
      origin: current.origin,
      state: "cancelled",
      startedAtMs: current.startedAtMs,
      finishedAtMs,
      progress: { stage: "cancelled", message: "Installation cancelled." }
    };
  } else if (status.error || status.code !== void 0 && status.code !== 0) {
    const failure = classifyFailure(
      status.stderr || status.error || "The runtime returned an error.",
      status.code,
      current.mode
    );
    terminal = {
      jobId: current.id,
      mode: current.mode,
      modelId: current.model.id,
      modelLabel: current.model.label,
      origin: current.origin,
      state: "failed",
      startedAtMs: current.startedAtMs,
      finishedAtMs,
      progress: { stage: "failed", message: failure.message },
      failure
    };
  } else if (current.mode === "test") {
    const output = boundText(status.stdout || "", MAX_OUTPUT_CHARS);
    if (!output) {
      const failure = {
        code: "test_no_speech",
        message: "The bundled test clip produced no transcript.",
        exitCode: status.code
      };
      terminal = {
        jobId: current.id,
        mode: current.mode,
        modelId: current.model.id,
        modelLabel: current.model.label,
        origin: current.origin,
        state: "failed",
        startedAtMs: current.startedAtMs,
        finishedAtMs,
        progress: { stage: "failed", message: failure.message },
        failure
      };
    } else {
      terminal = {
        jobId: current.id,
        mode: current.mode,
        modelId: current.model.id,
        modelLabel: current.model.label,
        origin: current.origin,
        state: "completed",
        startedAtMs: current.startedAtMs,
        finishedAtMs,
        progress: { stage: "completed", message: output },
        output
      };
    }
  } else {
    const verified = (yield* hasRuntime()) && (yield* hasModel(current.model));
    if (!verified) {
      const failure = {
        code: "verification_failed",
        message: "The setup process exited without producing a verified local runtime and model.",
        exitCode: status.code
      };
      terminal = {
        jobId: current.id,
        mode: current.mode,
        modelId: current.model.id,
        modelLabel: current.model.label,
        origin: current.origin,
        state: "failed",
        startedAtMs: current.startedAtMs,
        finishedAtMs,
        progress: { stage: "failed", message: failure.message },
        failure
      };
    } else {
      terminal = {
        jobId: current.id,
        mode: current.mode,
        modelId: current.model.id,
        modelLabel: current.model.label,
        origin: current.origin,
        state: "completed",
        startedAtMs: current.startedAtMs,
        finishedAtMs,
        progress: { stage: "completed", message: current.model.label + " installed." }
      };
    }
  }
  lastJob = terminal;
  glanceNotice = noticeFromTerminalJob(terminal);
  activeJob = null;
  yield { op: "execClose", job: current.id };
  if (current.mode === "install") yield* cleanupInstallMarkers(current.nonce);
}
function* ensureStagedWorker() {
  const dir = stagedWorkerDir();
  const scriptPath = dir + "/parakeet.py";
  const reqPath = dir + "/requirements.txt";
  const currentScript = yield* fs().readFile(scriptPath);
  const currentReq = yield* fs().readFile(reqPath);
  if (currentScript === parakeet_default && currentReq === requirements_default) {
    return { ok: true, script: scriptPath, source: "staged" };
  }
  if (!(yield* fs().makeDirs(dir))) {
    return {
      ok: false,
      failure: {
        code: "worker_stage_failed",
        message: "The dictation helper directory could not be created under the plugin data root."
      }
    };
  }
  if (currentScript !== parakeet_default) {
    if (!(yield* fs().writeFileAtomic(scriptPath, parakeet_default))) {
      return {
        ok: false,
        failure: {
          code: "worker_stage_failed",
          message: "The bundled dictation worker could not be staged under the plugin data root."
        }
      };
    }
  }
  if (currentReq !== requirements_default) {
    if (!(yield* fs().writeFileAtomic(reqPath, requirements_default))) {
      return {
        ok: false,
        failure: {
          code: "worker_stage_failed",
          message: "The pinned runtime requirements could not be staged under the plugin data root."
        }
      };
    }
  }
  return { ok: true, script: scriptPath, source: "staged" };
}
function* resolveWorkerScript(bundle) {
  const normalizedBundle = typeof bundle === "string" ? bundle.trim() : "";
  if (normalizedBundle) {
    return { ok: true, script: normalizedBundle.replace(/\\/g, "/") + "/" + WORKER, source: "bundle" };
  }
  return yield* ensureStagedWorker();
}
function* buildStatusSnapshot() {
  const selected = yield* selectedModel();
  const explicitSelection = yield* hasExplicitSelection();
  const runtimeInstalled = yield* hasRuntime();
  const models = [];
  let selectedInstalled = false;
  for (const model of MODELS) {
    const installed = yield* hasModel(model);
    const isSelected = model.id === selected.id;
    if (isSelected) selectedInstalled = installed;
    models.push({
      id: model.id,
      label: model.label,
      languages: model.languages,
      size: model.size,
      bytes: model.bytes,
      sample: model.sample,
      isDefault: model.id === DEFAULT_MODEL_ID,
      installed,
      selected: isSelected,
      ready: installed && runtimeInstalled
    });
  }
  return {
    ready: runtimeInstalled && selectedInstalled,
    runtimeInstalled,
    runtimeId: RUNTIME,
    defaultModelId: DEFAULT_MODEL_ID,
    selectedModelId: selected.id,
    selectedModelLabel: selected.label,
    hasExplicitSelection: explicitSelection,
    platform: String(host.platform() || ""),
    requirements: {
      defaultModelSize: MODELS[0].size,
      diskSpace: RUNTIME_DISK_ESTIMATE,
      python: RUNTIME_PYTHON_REQUIREMENT
    },
    models,
    activeJob: activeJob ? yield* snapshotActiveJob(activeJob) : null,
    lastJob
  };
}
function* getDictationStatus() {
  yield* collectJob();
  return yield* buildStatusSnapshot();
}
function* getDictationProgress() {
  yield* collectJob();
  const status = yield* buildStatusSnapshot();
  const state = status.activeJob ? status.activeJob.state : status.lastJob ? status.lastJob.state : "idle";
  return {
    state,
    activeJob: status.activeJob,
    lastJob: status.lastJob,
    ready: status.ready,
    runtimeInstalled: status.runtimeInstalled,
    selectedModelId: status.selectedModelId
  };
}
function recordImmediateFailure(mode, model, origin, failure) {
  const now = host.unixNowMs();
  lastJob = {
    jobId: "",
    mode,
    modelId: model.id,
    modelLabel: model.label,
    origin,
    state: "failed",
    startedAtMs: now,
    finishedAtMs: now,
    progress: { stage: "failed", message: failure.message },
    failure
  };
  glanceNotice = { kind: "note", level: "error", body: failure.message };
}
function* beginJob(mode, model, origin, bundle) {
  starting = true;
  glanceNotice = null;
  try {
    if (!(yield* fs().makeDirs(root()))) {
      const failure = {
        code: "worker_stage_failed",
        message: "The dictation data directory could not be opened."
      };
      recordImmediateFailure(mode, model, origin, failure);
      return { ok: false, failure };
    }
    const resolved = yield* resolveWorkerScript(bundle);
    if (!resolved.ok) {
      recordImmediateFailure(mode, model, origin, resolved.failure);
      return { ok: false, failure: resolved.failure };
    }
    const nonce = makeNonce();
    const installedRuntime = yield* hasRuntime();
    const existingModelPath = yield* installedModelPath(model);
    const bin = mode === "test" || installedRuntime ? runtimePython() : python();
    const args = mode === "test" ? ["-I", resolved.script, "test", existingModelPath ?? modelPath(model), model.sample] : [
      "-I",
      resolved.script,
      "install",
      root(),
      RUNTIME,
      existingModelPath ?? modelPath(model),
      modelSourceBaseUrl(model),
      JSON.stringify(model.files),
      model.sha256,
      nonce
    ];
    const start = yield {
      op: "execStart",
      options: { bin, args, timeoutMs: mode === "install" ? INSTALL_TIMEOUT_MS : TEST_TIMEOUT_MS }
    };
    if (!start || start.error || !start.jobId) {
      const failure = classifyFailure(
        start?.error || "The local setup process could not start.",
        void 0,
        mode
      );
      recordImmediateFailure(mode, model, origin, failure);
      return { ok: false, failure };
    }
    activeJob = {
      id: start.jobId,
      nonce,
      mode,
      model,
      origin,
      startedAtMs: host.unixNowMs(),
      cancelled: false
    };
    return { ok: true, job: yield* snapshotActiveJob(activeJob) };
  } catch (error) {
    const failure = classifyFailure(String(error), void 0, mode);
    recordImmediateFailure(mode, model, origin, failure);
    return { ok: false, failure };
  } finally {
    starting = false;
  }
}
function* startInstall(model, origin, bundle) {
  yield* collectJob();
  if (starting) {
    return {
      ok: false,
      outcome: "busy",
      activeJob: activeJob ? yield* snapshotActiveJob(activeJob) : null,
      message: "A live dictation setup job is already starting."
    };
  }
  if (activeJob) {
    const current = yield* snapshotActiveJob(activeJob);
    if (activeJob.mode === "install" && activeJob.model.id === model.id) {
      return {
        ok: true,
        outcome: "already_running",
        job: current,
        status: yield* buildStatusSnapshot()
      };
    }
    return {
      ok: false,
      outcome: "busy",
      activeJob: current,
      message: "Another live dictation " + current.mode + " job (" + current.modelId + ", " + current.state + ") is active. Wait for it to finish or cancel the install first."
    };
  }
  if ((yield* hasRuntime()) && (yield* hasModel(model))) {
    const matchingLast = lastJob && lastJob.mode === "install" && lastJob.modelId === model.id ? lastJob : null;
    return {
      ok: true,
      outcome: "already_installed",
      job: matchingLast,
      status: yield* buildStatusSnapshot()
    };
  }
  const started = yield* beginJob("install", model, origin, bundle);
  const status = yield* buildStatusSnapshot();
  if (!started.ok) {
    return { ok: false, outcome: "failed", failure: started.failure, status };
  }
  return { ok: true, outcome: "started", job: started.job, status };
}
function* cancelInstall() {
  yield* collectJob();
  if (!activeJob) {
    return {
      ok: false,
      outcome: "no_active_install",
      lastJob,
      message: "No live dictation installation is currently running."
    };
  }
  if (activeJob.mode !== "install") {
    return {
      ok: false,
      outcome: "not_cancellable",
      activeJob: yield* snapshotActiveJob(activeJob),
      message: "Only an active installation can be cancelled; a bundled model test completes automatically."
    };
  }
  if (activeJob.cancelled) {
    return {
      ok: true,
      outcome: "already_cancelling",
      job: yield* snapshotActiveJob(activeJob),
      status: yield* buildStatusSnapshot()
    };
  }
  const expected = activeJob;
  const wrote = yield* fs().writeFileAtomic(root() + "/.cancel-" + expected.nonce, "");
  if (!wrote) {
    const failure = {
      code: "runtime_error",
      message: "Could not signal cancellation for the active installation."
    };
    glanceNotice = { kind: "note", level: "error", body: failure.message };
    return { ok: false, outcome: "failed", failure };
  }
  if (activeJob === expected) {
    activeJob.cancelled = true;
  }
  return {
    ok: true,
    outcome: "cancelling",
    job: yield* snapshotActiveJob(expected),
    status: yield* buildStatusSnapshot()
  };
}
function* selectInstalledModel(model) {
  yield* collectJob();
  if (starting || activeJob) {
    return {
      ok: false,
      outcome: "busy",
      activeJob: activeJob ? yield* snapshotActiveJob(activeJob) : null,
      message: "Wait for the active live dictation job to finish or cancel it before changing the selected model."
    };
  }
  if (!(yield* hasRuntime()) || !(yield* hasModel(model))) {
    return {
      ok: false,
      outcome: "not_installed",
      message: model.label + " and the local CPU runtime must be installed before selecting this model."
    };
  }
  const current = yield* selectedModel();
  const explicit = yield* hasExplicitSelection();
  if (explicit && current.id === model.id) {
    glanceNotice = null;
    return { ok: true, outcome: "already_selected", status: yield* buildStatusSnapshot() };
  }
  if (!(yield* fs().makeDirs(root())) || !(yield* fs().writeFileAtomic(selectionPath(), model.id))) {
    const failure = {
      code: "selection_save_failed",
      message: "The selected model could not be saved."
    };
    glanceNotice = { kind: "note", level: "error", body: failure.message };
    return { ok: false, outcome: "failed", failure };
  }
  glanceNotice = null;
  return { ok: true, outcome: "selected", status: yield* buildStatusSnapshot() };
}
function* startModelTest(model, origin, bundle) {
  yield* collectJob();
  if (starting) {
    return {
      ok: false,
      outcome: "busy",
      activeJob: activeJob ? yield* snapshotActiveJob(activeJob) : null,
      message: "A live dictation job is already starting."
    };
  }
  if (activeJob) {
    const current = yield* snapshotActiveJob(activeJob);
    if (activeJob.mode === "test" && activeJob.model.id === model.id) {
      return {
        ok: true,
        outcome: "already_running",
        job: current,
        status: yield* buildStatusSnapshot()
      };
    }
    return {
      ok: false,
      outcome: "busy",
      activeJob: current,
      message: "Another live dictation " + current.mode + " job (" + current.modelId + ", " + current.state + ") is active. Wait for it to finish first."
    };
  }
  if (!(yield* hasRuntime()) || !(yield* hasModel(model))) {
    return {
      ok: false,
      outcome: "not_installed",
      message: model.label + " and the local CPU runtime must be installed before running the bundled sample test."
    };
  }
  const started = yield* beginJob("test", model, origin, bundle);
  const status = yield* buildStatusSnapshot();
  if (!started.ok) {
    return { ok: false, outcome: "failed", failure: started.failure, status };
  }
  return { ok: true, outcome: "started", job: started.job, status };
}

// transcriber/src/agent.ts
var PLUGIN_VERSION = "0.5.4";
var VALID_MODEL_IDS = MODELS.map((m) => m.id).join(", ");
function hasUnexpectedBody(ctx) {
  return typeof ctx.body === "string" && ctx.body.trim().length > 0;
}
function normalizeArgs(ctx) {
  return Array.isArray(ctx.args) ? ctx.args.map((arg) => String(arg)) : [];
}
function buildHelpPayload() {
  return {
    plugin: "transcriber",
    version: PLUGIN_VERSION,
    runtimeId: RUNTIME,
    defaultModelId: DEFAULT_MODEL_ID,
    verbs: [
      {
        verb: "dictation-status",
        usage: "domios plugin transcriber dictation-status",
        readOnly: true,
        description: "Inspect live dictation model/runtime installation state, catalog, selection, and active/last setup job."
      },
      {
        verb: "dictation-install",
        usage: "domios plugin transcriber dictation-install [model-id] --consent",
        readOnly: false,
        description: "Install the local CPU runtime and selected Parakeet model (defaults to parakeet-tdt-0.6b-v3-int8) after explicit owner approval."
      },
      {
        verb: "dictation-progress",
        usage: "domios plugin transcriber dictation-progress",
        readOnly: true,
        description: "Inspect real setup stage, downloaded/total MB, active status, or terminal outcome/typed failure."
      },
      {
        verb: "dictation-cancel",
        usage: "domios plugin transcriber dictation-cancel",
        readOnly: false,
        description: "Request cancellation of an in-progress installation; poll dictation-progress until exit is observed."
      },
      {
        verb: "dictation-select",
        usage: "domios plugin transcriber dictation-select <model-id>",
        readOnly: false,
        description: "Select an installed local Parakeet model for future live dictation sessions."
      },
      {
        verb: "dictation-test",
        usage: "domios plugin transcriber dictation-test [model-id]",
        readOnly: false,
        description: "Run the bundled English WAV sample test for an installed model (defaults to the selected model)."
      },
      {
        verb: "help",
        usage: "domios plugin transcriber help",
        readOnly: true,
        description: "Show supported commands, model catalog, requirements, and consent/permission rules without starting setup."
      }
    ],
    models: MODELS.map((model) => ({
      id: model.id,
      label: model.label,
      languages: model.languages,
      size: model.size,
      bytes: model.bytes,
      sample: model.sample,
      isDefault: model.id === DEFAULT_MODEL_ID
    })),
    requirements: {
      modelDownload: "Parakeet TDT 0.6B v3 (Russian-capable default): ~671 MB; Parakeet TDT 0.6B v2 (English): ~662 MB.",
      diskSpace: RUNTIME_DISK_ESTIMATE + " free disk space in the instance plugin data directory (private runtime + model files).",
      python: RUNTIME_PYTHON_REQUIREMENT + " (Windows x64 python.exe; macOS/Linux x64 or arm64 python3.12).",
      subprocess: "Spawns local Python (-I) with the bundled parakeet.py helper under the host subprocess permission allowlist.",
      network: "Downloads pinned sherpa-onnx==2.0.2 wheels from https://pypi.org/simple and immutable commit-pinned model files from https://huggingface.co/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8 (or v2-int8), verified against exact byte sizes and SHA-256 hashes.",
      filesystem: "Writes only inside the host-assigned plugin data directory (<dataDir>/transcriber/live-dictation)."
    },
    consent: {
      flag: "--consent",
      rule: "Explain the ~671 MB model download, ~1.5 GB disk / 64-bit Python 3.12 runtime, and subprocess/network/filesystem effects to the owner and get explicit approval before passing --consent.",
      hostAuthority: "--consent records owner confirmation for this plugin command only; it is not a host permission grant. Domios natively enforces agent_commands and subprocess permissions."
    },
    boundaries: {
      voiceNotes: "Separate from voice-note settings (engine, Whisper model, language, endpoint) and inbound integrations.voice_transcribe, which remain untouched. With engine=auto, local voice notes use Parakeet once a model is installed; a remote endpoint always takes precedence.",
      microphoneAndDraft: "Live dictation setup and bundled sample testing never open the microphone, alter OS permissions, or insert text into the composer draft."
    }
  };
}
function consentRequiredError(model) {
  return "consent_required: Explicit owner consent is required before installing " + model.label + " (" + model.id + ", " + model.size + " model download; " + RUNTIME_DISK_ESTIMATE + " free disk space with private " + RUNTIME_PYTHON_REQUIREMENT + " CPU runtime; downloads pinned wheels from PyPI and commit-pinned model files from Hugging Face with exact size and SHA-256 verification; runs local Python subprocess under the plugin data directory). After informing the owner and receiving explicit approval, run: domios plugin transcriber dictation-install " + model.id + " --consent. Note: --consent confirms owner approval for this command only and is not a host permission grant; Domios enforces agent_commands and subprocess permissions natively.";
}
function parseInstallArgs(args) {
  if (args.length > 2) {
    return {
      ok: false,
      error: "invalid_arguments: Usage: dictation-install [model-id] --consent. Valid models: " + VALID_MODEL_IDS + "."
    };
  }
  let consented = false;
  let model = null;
  for (const arg of args) {
    if (arg === "--consent") {
      if (consented) {
        return { ok: false, error: "invalid_arguments: Duplicate --consent flag." };
      }
      consented = true;
      continue;
    }
    if (arg.startsWith("-")) {
      return {
        ok: false,
        error: "invalid_arguments: Unknown option `" + arg + "`. Usage: dictation-install [model-id] --consent."
      };
    }
    if (model) {
      return {
        ok: false,
        error: "invalid_arguments: Expected at most one model-id. Valid models: " + VALID_MODEL_IDS + "."
      };
    }
    const found = findModel(arg);
    if (!found) {
      return {
        ok: false,
        error: "invalid_model: Unknown model `" + arg + "`. Valid models: " + VALID_MODEL_IDS + "."
      };
    }
    model = found;
  }
  return { ok: true, model: model ?? DEFAULT_MODEL, consented };
}
function* onAgentCommand(ctx) {
  const verb = typeof ctx?.verb === "string" ? ctx.verb.trim() : "";
  const args = normalizeArgs(ctx);
  if (hasUnexpectedBody(ctx)) {
    return {
      error: "invalid_arguments: Transcriber dictation commands do not accept a stdin/file body. Use explicit CLI arguments; run `help` for usage."
    };
  }
  switch (verb) {
    case "help": {
      if (args.length) return { error: "invalid_arguments: Usage: help (takes no arguments)." };
      return { result: JSON.stringify(buildHelpPayload()) };
    }
    case "dictation-status": {
      if (args.length) return { error: "invalid_arguments: Usage: dictation-status (takes no arguments)." };
      const status = yield* getDictationStatus();
      return { result: JSON.stringify(status) };
    }
    case "dictation-progress": {
      if (args.length) return { error: "invalid_arguments: Usage: dictation-progress (takes no arguments)." };
      const progress2 = yield* getDictationProgress();
      return { result: JSON.stringify(progress2) };
    }
    case "dictation-install": {
      const parsed = parseInstallArgs(args);
      if (!parsed.ok) return { error: parsed.error };
      if (!parsed.consented) {
        return { error: consentRequiredError(parsed.model) };
      }
      const res = yield* startInstall(parsed.model, "agent");
      if (!res.ok) {
        if (res.outcome === "busy") {
          return { error: "busy: " + res.message };
        }
        return { error: res.failure.code + ": " + res.failure.message };
      }
      return {
        result: JSON.stringify({
          ok: true,
          outcome: res.outcome,
          modelId: parsed.model.id,
          modelLabel: parsed.model.label,
          job: res.job,
          status: res.status,
          next: res.outcome === "already_installed" ? "Model and runtime are already installed. Use dictation-select or dictation-test if needed." : "Poll `domios plugin transcriber dictation-progress` to observe real setup stages and completion."
        })
      };
    }
    case "dictation-cancel": {
      if (args.length) return { error: "invalid_arguments: Usage: dictation-cancel (takes no arguments)." };
      const res = yield* cancelInstall();
      if (!res.ok) {
        if (res.outcome === "no_active_install") {
          return { error: "no_active_install: " + res.message };
        }
        if (res.outcome === "not_cancellable") {
          return { error: "not_cancellable: " + res.message };
        }
        return { error: res.failure.code + ": " + res.failure.message };
      }
      return {
        result: JSON.stringify({
          ok: true,
          outcome: res.outcome,
          job: res.job,
          status: res.status,
          next: "Poll `domios plugin transcriber dictation-progress` until cancellation exit is observed."
        })
      };
    }
    case "dictation-select": {
      if (args.length !== 1 || args[0].startsWith("-")) {
        return {
          error: "invalid_arguments: Usage: dictation-select <model-id>. Valid models: " + VALID_MODEL_IDS + "."
        };
      }
      const model = findModel(args[0]);
      if (!model) {
        return {
          error: "invalid_model: Unknown model `" + args[0] + "`. Valid models: " + VALID_MODEL_IDS + "."
        };
      }
      const res = yield* selectInstalledModel(model);
      if (!res.ok) {
        if (res.outcome === "busy") return { error: "busy: " + res.message };
        if (res.outcome === "not_installed") return { error: "model_not_installed: " + res.message };
        return { error: res.failure.code + ": " + res.failure.message };
      }
      return {
        result: JSON.stringify({
          ok: true,
          outcome: res.outcome,
          selectedModelId: model.id,
          selectedModelLabel: model.label,
          status: res.status
        })
      };
    }
    case "dictation-test": {
      if (args.length > 1 || args.length === 1 && args[0].startsWith("-")) {
        return {
          error: "invalid_arguments: Usage: dictation-test [model-id]. Valid models: " + VALID_MODEL_IDS + "."
        };
      }
      const model = args.length === 1 ? findModel(args[0]) : yield* selectedModel();
      if (!model) {
        return {
          error: "invalid_model: Unknown model `" + args[0] + "`. Valid models: " + VALID_MODEL_IDS + "."
        };
      }
      const res = yield* startModelTest(model, "agent");
      if (!res.ok) {
        if (res.outcome === "busy") return { error: "busy: " + res.message };
        if (res.outcome === "not_installed") return { error: "model_not_installed: " + res.message };
        return { error: res.failure.code + ": " + res.failure.message };
      }
      return {
        result: JSON.stringify({
          ok: true,
          outcome: res.outcome,
          modelId: model.id,
          modelLabel: model.label,
          sample: model.sample,
          job: res.job,
          status: res.status,
          next: "Poll `domios plugin transcriber dictation-progress` to read the bundled sample transcript."
        })
      };
    }
    default:
      return {
        error: "unknown_verb: Unsupported Transcriber verb `" + verb + "`. Supported verbs: dictation-status, dictation-install, dictation-progress, dictation-cancel, dictation-select, dictation-test, help."
      };
  }
}

// transcriber/src/dictation.ts
function* dictationLaunch() {
  const model = yield* selectedModel();
  const mPath = yield* installedModelPath(model);
  if (!(yield* hasRuntime()) || !mPath) {
    return { state: "setup", reason: model.label + " and its local CPU runtime need to be installed." };
  }
  const args = ["stream", mPath];
  const rules = configuredDictionaryRules();
  if (rules.length) {
    const path = dictionaryPath();
    const ok = yield* host.io.fs.writeFileAtomic(path, JSON.stringify(rules));
    if (ok !== false) args.push(path);
  }
  return { state: "ready", bin: runtimePython(), script: WORKER, args };
}

// transcriber/src/modelView.ts
function* modelGlance(clip, bundle) {
  const status = yield* getDictationStatus();
  const nodes = [{ kind: "text", text: "Parakeet (Live dictation + Voice notes)" }];
  if (!status.runtimeInstalled) {
    nodes.push({ kind: "note", body: "Setup uses local CPU inference and needs a supported 64-bit Python 3.12 installation." });
  }
  const running = status.activeJob;
  if (running) {
    nodes.push({ kind: "note", body: running.progress.message });
    nodes.push({ kind: "button", label: "Refresh status", action: "dictation:refresh" });
    if (running.mode === "install" && running.state !== "cancelling") {
      nodes.push({ kind: "button", label: "Cancel installation", action: "dictation:cancel" });
    }
  }
  const notice = currentGlanceNotice();
  if (!running && notice) nodes.push(notice);
  for (const model of status.models) {
    const details = [
      { kind: "text", text: model.label },
      { kind: "text", text: model.languages + " \xB7 " + model.size + " \xB7 CPU", style: { tone: "muted" } }
    ];
    const controls = [];
    if (model.selected) {
      controls.push({
        kind: "badge",
        label: model.ready ? "Selected \xB7 Installed" : "Selected",
        tone: model.ready ? "ok" : "muted"
      });
    } else if (model.installed) {
      controls.push({ kind: "badge", label: "Installed", tone: "ok" });
    }
    if (!isSetupStarting() && !running) {
      if (!model.ready) {
        controls.push({ kind: "button", label: "Install " + model.size, action: "dictation:install:" + model.id });
      } else if (!model.selected) {
        controls.push({ kind: "button", label: "Use model", action: "dictation:select:" + model.id });
      } else {
        controls.push({ kind: "button", label: "Test model", action: "dictation:test:" + model.id });
      }
    }
    if (controls.length) details.push({ kind: "row", children: controls });
    nodes.push({ kind: "divider" }, { kind: "stack", style: { spacing: "sm" }, children: details });
  }
  const clipView = yield* clip;
  return {
    title: "Transcriber",
    nodes: [...nodes, { kind: "divider" }, { kind: "text", text: "Voice notes" }, ...clipView.nodes]
  };
}
function* modelGlanceAction(action, clip, bundle) {
  const [, verb, id] = action.split(":");
  const model = id ? findModel(id) : void 0;
  if (verb === "cancel") {
    yield* cancelInstall();
  } else if (model) {
    if (verb === "install") {
      yield* startInstall(model, "glance", bundle);
    } else if (verb === "select") {
      yield* selectInstalledModel(model);
    } else if (verb === "test") {
      yield* startModelTest(model, "glance", bundle);
    }
  }
  return yield* modelGlance(clip, bundle);
}

// transcriber/src/plugin.ts
var WHISPER_RELEASE = "v1.9.1";
var WHISPER_BASE = "https://github.com/ggml-org/whisper.cpp/releases/download/" + WHISPER_RELEASE;
var FFMPEG_WIN_ZIP = "https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip";
var FFMPEG_LINUX_TAR = "https://johnvansickle.com/ffmpeg/releases/ffmpeg-release-amd64-static.tar.xz";
function settings() {
  try {
    return JSON.parse(host.settingsJson()) || {};
  } catch (e) {
    return {};
  }
}
function configuredEngine() {
  const raw = String(settings().engine || "").trim().toLowerCase();
  if (raw === "parakeet" || raw === "whisper") return raw;
  return "auto";
}
function engineChoicePath() {
  return baseDir() + "/engine";
}
function* savedEngineChoice() {
  const raw = (yield* host.io.fs.readFile(engineChoicePath()))?.trim().toLowerCase();
  if (raw === "parakeet" || raw === "whisper") return raw;
  return null;
}
function* saveEngineChoice(engine) {
  if (!(yield* host.io.fs.makeDirs(baseDir()))) return false;
  return yield* host.io.fs.writeFileAtomic(engineChoicePath(), engine);
}
function* isParakeetReady(model) {
  if (!(yield* hasRuntime())) return false;
  const target = model ?? (yield* selectedModel());
  return yield* hasModel(target);
}
function* whisperModelInstalled() {
  return (yield* host.io.fs.fileExists(modelPath2())) && (yield* host.io.fs.fileExists(modelDonePath()));
}
function* resolveLocalEngine(parakeetReady, whisperReady) {
  const cfg = configuredEngine();
  if (cfg === "parakeet") return { engine: "parakeet", explicit: true, lockedBySetting: true };
  if (cfg === "whisper") return { engine: "whisper", explicit: true, lockedBySetting: true };
  const saved = yield* savedEngineChoice();
  if (saved === "parakeet" || saved === "whisper") {
    return { engine: saved, explicit: true, lockedBySetting: false };
  }
  if (parakeetReady) return { engine: "parakeet", explicit: false, lockedBySetting: false };
  if (whisperReady) return { engine: "whisper", explicit: false, lockedBySetting: false };
  return { engine: "none", explicit: false, lockedBySetting: false };
}
function modelId() {
  const s = settings();
  return s.model && s.model.length ? s.model : "small";
}
function language() {
  const s = settings();
  if (s.language && s.language.length) return s.language;
  const env = host.envGet("CODETERM_TRANSCRIBE_LANG");
  return env && env.length ? env : "auto";
}
function endpoint() {
  const s = settings();
  const ep = s.endpoint && s.endpoint.length ? s.endpoint : host.envGet("CODETERM_TRANSCRIBE_ENDPOINT");
  return ep && ep.length ? ep.trim() : "";
}
function baseDir() {
  return host.dataDir() + "/transcriber";
}
function binDir() {
  return baseDir() + "/bin";
}
function tmpDir() {
  return baseDir() + "/tmp";
}
function modelPath2() {
  return baseDir() + "/ggml-" + modelId() + ".bin";
}
function modelDonePath() {
  return modelPath2() + ".done";
}
function entryName(entry) {
  return typeof entry === "string" ? entry : entry.name;
}
function* cleanupOrphanModels(activeModel) {
  const dir = baseDir();
  let entries;
  try {
    entries = yield* host.io.fs.readDir(dir);
  } catch (e) {
    return;
  }
  const activeName = activeModel.substring(activeModel.lastIndexOf("/") + 1);
  for (const entry of entries) {
    const name = entryName(entry);
    if (!/^ggml-.*\.bin$/.test(name)) continue;
    if (name === activeName) continue;
    const path = typeof entry === "string" ? dir + "/" + name : entry.path || dir + "/" + name;
    if (path === activeModel || path.endsWith(".part")) continue;
    yield* host.io.fs.removeFile(path);
    yield* host.io.fs.removeFile(path + ".done");
  }
}
function osKind() {
  const p = String(host.platform() || "").toLowerCase();
  if (p.indexOf("win") !== -1) return "windows";
  if (p.indexOf("mac") !== -1 || p.indexOf("darwin") !== -1 || p.indexOf("osx") !== -1)
    return "macos";
  return "linux";
}
function exeSuffix() {
  return osKind() === "windows" ? ".exe" : "";
}
function* exec(opts) {
  try {
    return yield* host.io.exec(opts);
  } catch (error) {
    return { error: String(error) };
  }
}
function* runBin(bin, args, timeoutMs) {
  return yield* exec({ bin, args, timeoutMs });
}
function ranOk(r) {
  return !r.error;
}
function exitedOk(r) {
  return !r.error && (r.code === void 0 || r.code === 0);
}
function* progress(opts) {
  yield { op: "progress", options: { ...opts } };
}
function* errorResult(message) {
  yield* progress({ label: "Error", error: message });
  return { error: message };
}
function* findLocalBin(name) {
  const root2 = binDir();
  const suffix = exeSuffix();
  const direct = root2 + "/" + name + suffix;
  if (yield* host.io.fs.fileExists(direct)) return direct;
  const fixedCandidates = [
    root2 + "/bin/" + name + suffix,
    root2 + "/Release/" + name + suffix
  ];
  for (const c of fixedCandidates) {
    if (yield* host.io.fs.fileExists(c)) return c;
  }
  let entries;
  try {
    entries = yield* host.io.fs.readDir(root2);
  } catch (e) {
    return null;
  }
  for (const entry of entries) {
    const child = entryName(entry);
    if (!child || child.indexOf("/") !== -1 || child.indexOf("\\") !== -1) continue;
    const base = root2 + "/" + child;
    const candidates = [
      base + "/" + name + suffix,
      base + "/bin/" + name + suffix,
      base + "/Release/" + name + suffix
    ];
    for (const c of candidates) {
      if (yield* host.io.fs.fileExists(c)) return c;
    }
  }
  return null;
}
function* download(url, dest) {
  yield* host.io.fs.makeDirs(dirOf(dest));
  yield* host.io.fs.removeFile(dest);
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    const r = yield* exec({ bin: "curl", args: ["-fL", "--retry", "2", "--retry-delay", "2", "-o", dest, url], timeoutMs: 18e5 });
    if (exitedOk(r)) return { ok: true };
    yield* host.io.fs.removeFile(dest);
    if (attempt === 2 && osKind() === "windows") {
      const ps = yield* downloadWithPowerShell(url, dest);
      if ("error" in ps) {
        return {
          error: "download failed (" + url + "): curl: " + (r.stderr || r.error || "exit " + r.code) + "; powershell: " + ps.error
        };
      }
      return ps;
    }
    if (attempt === 2) {
      return { error: "download failed (" + url + "): " + (r.stderr || r.error || "curl exit " + r.code) };
    }
  }
  return { ok: true };
}
function* downloadWithPowerShell(url, dest) {
  const script = "$ProgressPreference='SilentlyContinue';Invoke-WebRequest -Uri " + psQuote(url) + " -OutFile " + psQuote(dest) + " -UseBasicParsing";
  const r = yield* exec({
    bin: "powershell.exe",
    args: ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", script],
    timeoutMs: 18e5
  });
  if (!exitedOk(r) || !(yield* host.io.fs.fileExists(dest))) {
    return { error: r.stderr || r.error || "powershell exit " + r.code };
  }
  return { ok: true };
}
function psQuote(value) {
  return "'" + value.replace(/'/g, "''") + "'";
}
function* untar(archive, dest) {
  yield* host.io.fs.makeDirs(dest);
  const r = yield* exec({ bin: "tar", args: ["-xf", archive, "-C", dest], timeoutMs: 6e5 });
  if (!exitedOk(r)) {
    return { error: "extract failed (" + archive + "): " + (r.stderr || r.error || "tar exit " + r.code) };
  }
  return { ok: true };
}
function dirOf(p) {
  const i = p.lastIndexOf("/");
  return i > 0 ? p.substring(0, i) : ".";
}
function* brewPrefixes() {
  const out = [];
  for (const brew of ["/opt/homebrew/bin/brew", "/usr/local/bin/brew", "brew"]) {
    const r = yield* exec({ bin: brew, args: ["--prefix"], timeoutMs: 15e3 });
    const prefix = ranOk(r) ? String(r.stdout || "").trim() : "";
    if (prefix) {
      out.push(prefix + "/bin");
      break;
    }
  }
  return out;
}
function* unixBinCandidates(name) {
  const home = host.homeDir && host.homeDir() || "";
  const dirs = (yield* brewPrefixes()).concat([
    "/opt/homebrew/bin",
    "/usr/local/bin",
    "/usr/bin",
    "/bin",
    home ? home.replace(/\/+$/, "") + "/.local/bin" : ""
  ]);
  const seen = {};
  const out = [];
  for (const dir of dirs) {
    if (!dir || seen[dir]) continue;
    seen[dir] = true;
    out.push(dir + "/" + name);
  }
  return out;
}
function* resolveUnixBin(name) {
  const local = yield* findLocalBin(name);
  if (local) return local;
  const candidates = yield* unixBinCandidates(name);
  for (const candidate of candidates) {
    if (yield* host.io.fs.fileExists(candidate)) return candidate;
  }
  return null;
}
function* lookedIn(name) {
  return (yield* unixBinCandidates(name)).concat([binDir() + "/" + name]).join(", ");
}
function* ensureFfmpeg() {
  if (ranOk(yield* exec({ bin: "ffmpeg", args: ["-version"] }))) return { bin: "ffmpeg" };
  const local = yield* findLocalBin("ffmpeg");
  if (local) return { bin: local };
  const os = osKind();
  if (os === "macos") {
    const found = yield* resolveUnixBin("ffmpeg");
    if (found) return { bin: found };
    yield* progress({ label: "Installing ffmpeg\u2026" });
    const r = yield* exec({ bin: "brew", args: ["install", "ffmpeg"], timeoutMs: 18e5 });
    if (exitedOk(r)) {
      const installed2 = yield* resolveUnixBin("ffmpeg");
      if (installed2) return { bin: installed2 };
      if (ranOk(yield* exec({ bin: "ffmpeg", args: ["-version"] }))) return { bin: "ffmpeg" };
    }
    return { error: "ffmpeg is required. Install it with `brew install ffmpeg`. Looked in: " + (yield* lookedIn("ffmpeg")) };
  }
  if (os === "windows") {
    yield* progress({ label: "Installing ffmpeg\u2026" });
    const zip = baseDir() + "/ffmpeg.zip";
    const dl2 = yield* download(FFMPEG_WIN_ZIP, zip);
    if ("error" in dl2) return ffmpegManual(dl2.error);
    const ex2 = yield* untar(zip, binDir());
    if ("error" in ex2) return ffmpegManual(ex2.error);
    yield* host.io.fs.removeFile(zip);
    const installed2 = yield* findLocalBin("ffmpeg");
    if (installed2) return { bin: installed2 };
    return ffmpegManual("ffmpeg binary not found after extraction");
  }
  yield* progress({ label: "Installing ffmpeg\u2026" });
  const tar = baseDir() + "/ffmpeg.tar.xz";
  const dl = yield* download(FFMPEG_LINUX_TAR, tar);
  if ("error" in dl) return ffmpegManual(dl.error);
  const ex = yield* untar(tar, binDir());
  if ("error" in ex) return ffmpegManual(ex.error);
  yield* host.io.fs.removeFile(tar);
  const installed = yield* findLocalBin("ffmpeg");
  if (installed) return { bin: installed };
  return ffmpegManual("ffmpeg binary not found after extraction");
}
function ffmpegManual(why) {
  return {
    error: "ffmpeg is required to decode the audio but could not be installed automatically (" + why + "). Install ffmpeg from your package manager (e.g. `apt install ffmpeg`) or https://ffmpeg.org/download.html."
  };
}
function* ensureEngine() {
  if (ranOk(yield* exec({ bin: "whisper-cli", args: ["--help"] }))) return { bin: "whisper-cli" };
  const local = yield* findLocalBin("whisper-cli");
  if (local) return { bin: local };
  const os = osKind();
  if (os === "macos") {
    const found = yield* resolveUnixBin("whisper-cli");
    if (found) return { bin: found };
    yield* progress({ label: "Installing whisper.cpp\u2026" });
    const r = yield* exec({ bin: "brew", args: ["install", "whisper-cpp"], timeoutMs: 18e5 });
    if (exitedOk(r)) {
      const installed2 = yield* resolveUnixBin("whisper-cli");
      if (installed2) return { bin: installed2 };
      if (ranOk(yield* exec({ bin: "whisper-cli", args: ["--help"] }))) return { bin: "whisper-cli" };
    }
    return { error: "whisper-cli is required. Install it with `brew install whisper-cpp`. Looked in: " + (yield* lookedIn("whisper-cli")) };
  }
  yield* progress({ label: "Installing whisper.cpp\u2026" });
  const asset = os === "windows" ? "whisper-bin-x64.zip" : "whisper-bin-Linux.zip";
  const archive = baseDir() + "/whisper.zip";
  const dl = yield* download(WHISPER_BASE + "/" + asset, archive);
  if ("error" in dl) return engineManual(os, dl.error);
  const ex = yield* untar(archive, binDir());
  if ("error" in ex) return engineManual(os, ex.error);
  yield* host.io.fs.removeFile(archive);
  const installed = yield* findLocalBin("whisper-cli");
  if (installed) return { bin: installed };
  return engineManual(os, "whisper-cli not found after extraction");
}
function engineManual(os, why) {
  return {
    error: "whisper-cli (whisper.cpp) is required but could not be installed automatically on " + os + " (" + why + "). Build/download whisper.cpp from https://github.com/ggml-org/whisper.cpp/releases and place `whisper-cli" + exeSuffix() + "` in " + binDir() + "."
  };
}
function* ensureModel(force = false) {
  const mp = modelPath2();
  const done = modelDonePath();
  if (!force && (yield* host.io.fs.fileExists(mp)) && (yield* host.io.fs.fileExists(done))) {
    yield* cleanupOrphanModels(mp);
    return { ok: true };
  }
  yield* host.io.fs.removeFile(mp);
  yield* host.io.fs.removeFile(done);
  yield* host.io.fs.makeDirs(baseDir());
  const url = "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-" + modelId() + ".bin";
  yield* progress({ label: "Downloading model ggml-" + modelId() + " (~" + modelSizeMb(modelId()) + "MB)\u2026" });
  const dl = yield* download(url, mp);
  if ("error" in dl) {
    yield* host.io.fs.removeFile(mp);
    return {
      error: "could not download the whisper model `ggml-" + modelId() + ".bin`: " + dl.error + ". Download it manually to " + mp + "."
    };
  }
  yield* host.io.fs.writeFile(done, "");
  yield* cleanupOrphanModels(mp);
  return { ok: true };
}
function modelSizeMb(id) {
  const sizes = {
    tiny: 75,
    "tiny.en": 75,
    base: 142,
    "base.en": 142,
    small: 466,
    "small.en": 466,
    medium: 1500,
    "medium.en": 1500,
    large: 2900,
    "large-v1": 2900,
    "large-v2": 2900,
    "large-v3": 3100,
    "large-v3-turbo": 1600
  };
  return sizes[id] || 466;
}
function* modelFileBytes(path) {
  const dir = baseDir();
  const activeName = path.substring(path.lastIndexOf("/") + 1);
  let entries;
  try {
    entries = yield* host.io.fs.readDir(dir);
  } catch (e) {
    return null;
  }
  for (const entry of entries) {
    if (typeof entry === "string") continue;
    if (entry.name === activeName && typeof entry.size === "number") return entry.size;
  }
  return null;
}
function* modelFileLabel() {
  const mp = modelPath2();
  const done = modelDonePath();
  if (!(yield* host.io.fs.fileExists(mp))) return "missing (~" + modelSizeMb(modelId()) + "MB)";
  if (!(yield* host.io.fs.fileExists(done))) return "partial (~" + modelSizeMb(modelId()) + "MB)";
  const bytes = yield* modelFileBytes(mp);
  if (bytes !== null) return "present (" + bytes + " bytes, expected ~" + modelSizeMb(modelId()) + "MB)";
  return "present (~" + modelSizeMb(modelId()) + "MB)";
}
var SPEECH_PEAK_THRESHOLD_DB = -45;
function parseMaxVolumeDb(stderr) {
  const m = stderr.match(/max_volume:\s*(-?\d+[.,]\d+|-?\d+)\s*dB/i);
  if (!m) return null;
  return parseFloat(m[1].replace(",", "."));
}
function* hasSpeech(ffmpegBin, wav) {
  const r = yield* runBin(ffmpegBin, ["-i", wav, "-af", "volumedetect", "-f", "null", "-"], 1e4);
  if (r.error) return true;
  const maxDb = parseMaxVolumeDb(r.stderr || "");
  if (maxDb === null) return true;
  return maxDb > SPEECH_PEAK_THRESHOLD_DB;
}
function joinSegments(raw) {
  try {
    const data = JSON.parse(raw);
    if (Array.isArray(data.transcription)) {
      return data.transcription.map((s) => typeof s.text === "string" ? s.text : "").join("").trim();
    }
    if (typeof data.text === "string") return data.text.trim();
    return "";
  } catch (e) {
    return "";
  }
}
function parseRemote(raw) {
  let data;
  try {
    data = JSON.parse(raw);
  } catch (e) {
    return { error: "unparseable daemon response: " + (raw ? raw.substring(0, 200) : "empty body") };
  }
  if (typeof data.error === "string" && data.error.length) return { error: data.error };
  if (typeof data.text !== "string") return { error: "daemon response missing `text`: " + raw.substring(0, 200) };
  const text = data.text.trim();
  if (!text.length) return { error: "daemon returned an empty transcript (no speech detected or upload rejected)" };
  return { text };
}
function* transcribeRemote(ep, path, lang) {
  const l = lang && lang.length ? lang : language();
  const args = ["-sS", "-m", "600", "-F", "file=@" + path];
  if (l && l.length && l !== "auto") args.push("-F", "language=" + l);
  args.push(ep);
  yield* progress({ label: "Transcribing on remote\u2026" });
  const r = yield* exec({ bin: "curl", args, timeoutMs: 66e4 });
  if (!exitedOk(r)) {
    return yield* errorResult(
      "remote transcription failed (" + ep + "): " + (r.stderr || r.error || "curl exit " + r.code)
    );
  }
  const parsed = parseRemote(r.stdout || "");
  if ("error" in parsed) return yield* errorResult("remote transcription failed (" + ep + "): " + parsed.error);
  yield* progress({ label: "Done", done: true });
  return { text: applyDictionary(parsed.text, configuredDictionaryRules()) };
}
function parseParakeetOutput(raw) {
  const lines = String(raw || "").split(/\r?\n/).map((line) => line.trim()).filter((line) => line.length > 0);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    try {
      const parsed = JSON.parse(lines[i]);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return {
          text: typeof parsed.text === "string" ? parsed.text : void 0,
          error: typeof parsed.error === "string" ? parsed.error : void 0,
          needs_convert: parsed.needs_convert === true
        };
      }
    } catch {
    }
  }
  return null;
}
function* finishParakeetRun(tr) {
  const parsed = parseParakeetOutput(tr.stdout || "");
  if (!exitedOk(tr)) {
    const reason = parsed?.error || tr.stderr || tr.error || "exit " + tr.code;
    return yield* errorResult("parakeet transcription failed: " + String(reason).trim());
  }
  if (parsed?.error) {
    return yield* errorResult("parakeet transcription failed: " + parsed.error);
  }
  if (!parsed || typeof parsed.text !== "string") {
    return yield* errorResult("parakeet produced no transcript output");
  }
  yield* progress({ label: "Done", done: true });
  return { text: applyDictionary(parsed.text.trim(), configuredDictionaryRules()) };
}
function* transcribeParakeet(path) {
  const model = yield* selectedModel();
  const mPath = yield* installedModelPath(model);
  if (!(yield* hasRuntime()) || !mPath) {
    return yield* errorResult(
      model.label + " and its local CPU runtime need to be installed. Open the Transcriber glance panel to install Parakeet, or switch the local backend to Whisper in Settings."
    );
  }
  const worker = yield* ensureStagedWorker();
  if (!worker.ok) return yield* errorResult(worker.failure.message);
  const script = worker.script;
  const pyBin = runtimePython();
  let reportedProgress = false;
  if (/\.wav$/i.test(path)) {
    yield* progress({ label: "Transcribing with " + model.label + "\u2026" });
    reportedProgress = true;
    const direct = yield* runBin(pyBin, ["-I", script, "transcribe-file", mPath, path], 6e5);
    const directParsed = parseParakeetOutput(direct.stdout || "");
    if (direct.code !== 4 && !directParsed?.needs_convert) {
      return yield* finishParakeetRun(direct);
    }
  }
  const ffmpeg = yield* ensureFfmpeg();
  if ("error" in ffmpeg) return yield* errorResult(ffmpeg.error);
  yield* host.io.fs.makeDirs(tmpDir());
  const wav = tmpDir() + "/parakeet-" + host.unixNowMs() + ".wav";
  const conv = yield* runBin(
    ffmpeg.bin,
    ["-y", "-i", path, "-ar", "16000", "-ac", "1", "-c:a", "pcm_s16le", "-f", "wav", wav],
    12e4
  );
  if (!exitedOk(conv)) {
    yield* host.io.fs.removeFile(wav);
    return yield* errorResult("ffmpeg could not decode the audio: " + (conv.stderr || conv.error || "exit " + conv.code));
  }
  if (!reportedProgress) {
    yield* progress({ label: "Transcribing with " + model.label + "\u2026" });
  }
  const tr = yield* runBin(pyBin, ["-I", script, "transcribe-file", mPath, wav], 6e5);
  yield* host.io.fs.removeFile(wav);
  return yield* finishParakeetRun(tr);
}
function* transcribeWhisper(path, lang) {
  const ffmpeg = yield* ensureFfmpeg();
  if ("error" in ffmpeg) return yield* errorResult(ffmpeg.error);
  const engine = yield* ensureEngine();
  if ("error" in engine) return yield* errorResult(engine.error);
  const model = yield* ensureModel();
  if ("error" in model) return yield* errorResult(model.error);
  yield* host.io.fs.makeDirs(tmpDir());
  const base = tmpDir() + "/job-" + host.unixNowMs();
  const wav = base + ".wav";
  const json = base + ".json";
  const conv = yield* runBin(ffmpeg.bin, ["-y", "-i", path, "-ar", "16000", "-ac", "1", "-f", "wav", wav], 12e4);
  if (!exitedOk(conv)) {
    yield* host.io.fs.removeFile(wav);
    return yield* errorResult("ffmpeg could not decode the audio: " + (conv.stderr || conv.error || "exit " + conv.code));
  }
  if (!(yield* hasSpeech(ffmpeg.bin, wav))) {
    yield* host.io.fs.removeFile(wav);
    return { text: "" };
  }
  const l = lang && lang.length ? lang : language();
  yield* progress({ label: "Transcribing\u2026" });
  const tr = yield* runBin(engine.bin, ["-m", modelPath2(), "-f", wav, "-l", l, "-nt", "-oj", "-of", base], 6e5);
  if (!exitedOk(tr)) {
    yield* host.io.fs.removeFile(wav);
    yield* host.io.fs.removeFile(json);
    return yield* errorResult("whisper-cli failed: " + (tr.stderr || tr.error || "exit " + tr.code));
  }
  const raw = yield* host.io.fs.readFile(json);
  yield* host.io.fs.removeFile(wav);
  yield* host.io.fs.removeFile(json);
  if (!raw) return yield* errorResult("whisper-cli produced no transcript output");
  yield* progress({ label: "Done", done: true });
  return { text: applyDictionary(joinSegments(raw), configuredDictionaryRules()) };
}
function* transcribe(path, lang) {
  const ep = endpoint();
  if (ep.length) return yield* transcribeRemote(ep, path, lang);
  const cfg = configuredEngine();
  if (cfg === "parakeet") return yield* transcribeParakeet(path);
  if (cfg === "whisper") return yield* transcribeWhisper(path, lang);
  const saved = yield* savedEngineChoice();
  if (saved === "parakeet") return yield* transcribeParakeet(path);
  if (saved === "whisper") return yield* transcribeWhisper(path, lang);
  if (yield* isParakeetReady()) return yield* transcribeParakeet(path);
  return yield* transcribeWhisper(path, lang);
}
function* present(name) {
  if (ranOk(yield* exec({ bin: name, args: name === "ffmpeg" ? ["-version"] : ["--help"] }))) return true;
  return (yield* findLocalBin(name)) !== null;
}
function* whisperTranscribeStatus() {
  const hasFfmpeg = yield* present("ffmpeg");
  const hasEngine = yield* present("whisper-cli");
  const hasModel2 = yield* whisperModelInstalled();
  if (hasFfmpeg && hasEngine && hasModel2) return { state: "ready" };
  const missing = [];
  if (!hasEngine) missing.push("whisper-cli");
  if (!hasFfmpeg) missing.push("ffmpeg");
  if (!hasModel2) missing.push("model ggml-" + modelId() + ".bin");
  return { state: "unloaded", reason: "needs: " + missing.join(", ") + " (installed on first use)" };
}
function* transcribeStatus() {
  const ep = endpoint();
  if (ep.length) return { state: "ready", reason: "remote: " + ep };
  const selected = yield* selectedModel();
  const parakeetReady = yield* isParakeetReady(selected);
  const cfg = configuredEngine();
  const saved = cfg === "auto" ? yield* savedEngineChoice() : null;
  const preferred = cfg !== "auto" ? cfg : saved;
  if (preferred === "parakeet" || preferred === null && parakeetReady) {
    if (parakeetReady) return { state: "ready", reason: "parakeet: " + selected.label };
    return { state: "unloaded", reason: "needs: " + selected.label + " (install in Transcriber glance)" };
  }
  return yield* whisperTranscribeStatus();
}
function* renderGlance() {
  const ep = endpoint();
  if (ep.length) {
    const nodes2 = [
      { kind: "badge", label: "Remote", tone: "ok" },
      { kind: "keyVal", key: "Endpoint", value: ep },
      { kind: "keyVal", key: "Language", value: language() },
      { kind: "note", body: "GPU offload \u2014 local Parakeet/Whisper voice-note engines are not used." },
      { kind: "divider" },
      { kind: "button", label: "Settings", action: "settings" }
    ];
    return { title: "Transcriber", nodes: nodes2 };
  }
  const selected = yield* selectedModel();
  const parakeetReady = yield* isParakeetReady(selected);
  const cfg = configuredEngine();
  const saved = cfg === "auto" ? yield* savedEngineChoice() : null;
  const preferred = cfg !== "auto" ? cfg : saved;
  const lockedBySetting = cfg !== "auto";
  if (preferred === "parakeet" || preferred === null && parakeetReady) {
    const nodes2 = [
      { kind: "badge", label: parakeetReady ? "Ready" : "Not installed", tone: parakeetReady ? "ok" : "warn" },
      { kind: "keyVal", key: "Backend", value: "Parakeet" },
      { kind: "keyVal", key: "Model", value: selected.label },
      { kind: "keyVal", key: "Mode", value: "Live dictation + Voice notes" },
      {
        kind: "note",
        body: parakeetReady ? "Parakeet handles both live dictation and voice notes locally on CPU. No Whisper installation needed." : "Install a Parakeet model above to enable both live dictation and voice notes."
      },
      { kind: "divider" }
    ];
    if (!lockedBySetting) {
      nodes2.push({ kind: "button", label: "Use Whisper instead", action: "engine:whisper" });
    }
    nodes2.push({ kind: "button", label: "Settings", action: "settings" });
    return { title: "Transcriber", nodes: nodes2 };
  }
  const st = yield* whisperTranscribeStatus();
  const ready = st.state === "ready";
  const hasModel2 = yield* whisperModelInstalled();
  const badge = st.state === "unavailable" ? "Unavailable" : ready ? "Ready" : hasModel2 ? "Idle" : "Not installed";
  const nodes = [];
  nodes.push({
    kind: "badge",
    label: badge,
    tone: ready ? "ok" : st.state === "unavailable" ? "danger" : "warn"
  });
  nodes.push({ kind: "keyVal", key: "Model", value: "ggml-" + modelId() });
  nodes.push({ kind: "keyVal", key: "Model file", value: yield* modelFileLabel() });
  nodes.push({ kind: "keyVal", key: "Language", value: language() });
  if (st.reason) nodes.push({ kind: "note", body: st.reason });
  nodes.push({ kind: "divider" });
  if (!hasModel2) nodes.push({ kind: "button", label: "Install", action: "install" });
  nodes.push({ kind: "button", label: "Reinstall", action: "reinstall" });
  if (parakeetReady && !lockedBySetting) {
    nodes.push({ kind: "button", label: "Use Parakeet instead", action: "engine:parakeet" });
  }
  nodes.push({ kind: "button", label: "Settings", action: "settings" });
  return { title: "Transcriber", nodes };
}
function* glanceAction(action) {
  if (action === "engine:parakeet" || action === "engine:whisper") {
    if (configuredEngine() === "auto") {
      yield* saveEngineChoice(action === "engine:parakeet" ? "parakeet" : "whisper");
    }
  } else if (action === "install" || action === "reinstall") {
    const ffmpeg = yield* ensureFfmpeg();
    if (!("error" in ffmpeg)) {
      const engine = yield* ensureEngine();
      if (!("error" in engine)) {
        const installed = yield* ensureModel(action === "reinstall");
        if (!("error" in installed) && configuredEngine() === "auto") {
          const parakeetReady = yield* isParakeetReady();
          if (parakeetReady) yield* saveEngineChoice("whisper");
        }
      }
    }
  }
  return yield* renderGlance();
}
var lastTrayNotice = null;
function formatMbLabel(bytes, fallbackMb) {
  const computed = bytes !== null && bytes > 0 ? Math.round(bytes / (1024 * 1024)) : 0;
  const mb = computed >= 1 ? computed : fallbackMb;
  if (mb >= 1024) return (mb / 1024).toFixed(1) + " GB";
  return String(mb) + " MB";
}
function formatCompactSizeBadge(bytes, fallbackMb) {
  const computed = bytes !== null && bytes > 0 ? Math.round(bytes / (1024 * 1024)) : 0;
  const mb = computed >= 1 ? computed : fallbackMb;
  if (mb >= 1024) return (mb / 1024).toFixed(1) + "G";
  return String(mb) + "M";
}
function formatParakeetBadge(model) {
  const match = model.size.match(/^(\d+(?:\.\d+)?)\s*(MB|GB)$/i);
  if (match) {
    const unit = match[2].toUpperCase() === "GB" ? "G" : "M";
    return match[1] + unit;
  }
  return formatCompactSizeBadge(model.bytes, Math.round(model.bytes / 1e6));
}
function* buildTrayStatus() {
  const status = yield* getDictationStatus();
  const active = status.activeJob;
  const runningJob = active ? { mode: active.mode, cancelled: active.state === "cancelling", model: { label: active.modelLabel } } : null;
  const selected = findModel(status.selectedModelId) ?? (yield* selectedModel());
  const parakeetReady = status.ready;
  const altParakeet = status.models.find((m) => m.ready && !m.selected) || null;
  const ep = endpoint();
  const whisperModel = modelId();
  const lang = language();
  const hasWhisperFiles = ep.length ? false : yield* whisperModelInstalled();
  const whisperReady = ep.length ? true : hasWhisperFiles ? (yield* whisperTranscribeStatus()).state === "ready" : false;
  const whisperBytes = ep.length ? null : yield* modelFileBytes(modelPath2());
  const whisperFootprint = formatMbLabel(whisperBytes, modelSizeMb(whisperModel));
  const liveStatusLabel = runningJob ? runningJob.cancelled ? "Cancelling setup" : runningJob.mode === "install" ? "Installing " + runningJob.model.label : "Testing " + runningJob.model.label : parakeetReady ? "Ready (" + selected.label + ")" : "Setup required";
  const dictationItemActions = [];
  if (runningJob && runningJob.mode === "install" && !runningJob.cancelled) {
    dictationItemActions.push({ id: "cancel-install", label: "Cancel", tone: "warn" });
  } else if (altParakeet) {
    dictationItemActions.push({ id: "toggle-model", label: "Use " + altParakeet.label, tone: "default" });
  }
  if (ep.length) {
    const badge2 = runningJob ? runningJob.mode === "install" ? "Installing" : "Testing" : "Remote";
    const tone2 = runningJob ? "accent" : "ok";
    const items2 = [
      {
        id: "dictation:" + selected.id,
        title: selected.label,
        detail: "Live dictation \xB7 CPU \xB7 " + selected.size + " \xB7 " + (runningJob ? liveStatusLabel : parakeetReady ? "Ready" : "Not installed"),
        tone: runningJob ? "accent" : parakeetReady ? "ok" : "muted",
        actions: dictationItemActions
      },
      {
        id: "whisper:remote",
        title: "Remote GPU",
        detail: "Voice notes \xB7 " + ep + " \xB7 lang: " + lang,
        tone: "ok",
        actions: []
      }
    ];
    const metrics2 = [
      { label: "Live STT", value: liveStatusLabel },
      { label: "Voice notes", value: "Remote GPU" },
      { label: "Device", value: "Remote GPU" }
    ];
    const actions2 = [];
    if (runningJob && runningJob.mode === "install" && !runningJob.cancelled) {
      actions2.push({ id: "cancel-install", label: "Cancel install", tone: "warn" });
    } else if (altParakeet) {
      actions2.push({ id: "toggle-model", label: "Switch to " + altParakeet.label, tone: "default" });
    }
    return {
      visible: true,
      badge: badge2,
      tone: tone2,
      tooltip: "Transcriber \xB7 " + liveStatusLabel + " \xB7 Remote GPU",
      title: "Transcriber",
      subtitle: lastTrayNotice || "Remote GPU offload \xB7 " + selected.label,
      metrics: metrics2,
      items: items2,
      actions: actions2
    };
  }
  const resolved = yield* resolveLocalEngine(parakeetReady, whisperReady);
  if (resolved.engine === "parakeet") {
    const badge2 = runningJob ? runningJob.mode === "install" ? "Installing" : "Testing" : parakeetReady ? formatParakeetBadge(selected) : "Setup";
    const tone2 = runningJob ? "accent" : parakeetReady ? "ok" : "warn";
    const deviceLabel2 = "CPU \xB7 " + selected.size;
    const items2 = [
      {
        id: "dictation:" + selected.id,
        title: selected.label,
        detail: "Recommended \xB7 Real-time transcription & voice notes \xB7 CPU \xB7 " + selected.size + " \xB7 " + (runningJob ? liveStatusLabel : parakeetReady ? "Ready" : "Not installed"),
        tone: runningJob ? "accent" : parakeetReady ? "ok" : "warn",
        actions: dictationItemActions
      }
    ];
    if (!resolved.lockedBySetting && !(runningJob && runningJob.mode === "install" && !runningJob.cancelled)) {
      items2.push({
        id: "whisper:" + whisperModel,
        title: "Whisper (" + whisperModel + ")",
        detail: "Alternative \xB7 Voice notes only (no real-time), wider language support \xB7 " + (whisperReady ? "Ready" : "Not installed"),
        tone: "muted",
        actions: [{ id: "use-whisper", label: "Use", tone: "default" }]
      });
    }
    const metrics2 = [
      { label: "Mode", value: runningJob ? liveStatusLabel : parakeetReady ? "Real-time + Voice" : "Setup needed" },
      { label: "Engine", value: "Parakeet (Recommended)" },
      { label: "Device", value: deviceLabel2 }
    ];
    const actions2 = [];
    if (runningJob && runningJob.mode === "install" && !runningJob.cancelled) {
      actions2.push({ id: "cancel-install", label: "Cancel install", tone: "warn" });
    } else if (altParakeet) {
      actions2.push({ id: "toggle-model", label: "Switch to " + altParakeet.label, tone: "default" });
    }
    const defaultSubtitle = parakeetReady ? "Real-time transcription & voice notes \xB7 " + selected.label + " (Recommended)" : "Install " + selected.label + " for real-time transcription & voice notes";
    return {
      visible: true,
      badge: badge2,
      tone: tone2,
      tooltip: "Transcriber \xB7 Real-time transcription (" + liveStatusLabel + ") \xB7 " + deviceLabel2,
      title: "Transcriber",
      subtitle: lastTrayNotice || defaultSubtitle,
      metrics: metrics2,
      items: items2,
      actions: actions2
    };
  }
  if (resolved.engine === "whisper") {
    const badge2 = runningJob ? runningJob.mode === "install" ? "Installing" : "Testing" : whisperReady ? formatCompactSizeBadge(whisperBytes, modelSizeMb(whisperModel)) : "Setup";
    const tone2 = runningJob ? "accent" : whisperReady ? "ok" : "warn";
    const deviceLabel2 = "CPU \xB7 " + whisperFootprint;
    const whisperItemActions = [];
    if (!whisperReady) {
      whisperItemActions.push({ id: "install-whisper", label: "Install", tone: "accent" });
    }
    const items2 = [
      {
        id: "whisper:" + whisperModel,
        title: "Whisper (" + whisperModel + ")",
        detail: "Voice notes only (no real-time) \xB7 wider language support \xB7 " + whisperFootprint + " \xB7 " + (whisperReady ? "Ready" : "Not installed"),
        tone: whisperReady ? "ok" : "warn",
        actions: whisperItemActions
      }
    ];
    if (parakeetReady || runningJob || !resolved.lockedBySetting) {
      const parakeetActions = dictationItemActions.slice();
      if (parakeetReady && !resolved.lockedBySetting) {
        parakeetActions.push({ id: "use-parakeet", label: "Use", tone: "accent" });
      }
      items2.push({
        id: "dictation:" + selected.id,
        title: selected.label,
        detail: "Recommended \xB7 Real-time transcription & voice notes \xB7 CPU \xB7 " + selected.size + " \xB7 " + (runningJob ? liveStatusLabel : parakeetReady ? "Ready" : "Not installed"),
        tone: runningJob ? "accent" : parakeetReady ? "ok" : "muted",
        actions: parakeetActions
      });
    }
    const metrics2 = [
      { label: "Mode", value: whisperReady ? "Voice notes only" : "Setup needed" },
      { label: "Engine", value: "Whisper" },
      { label: "Device", value: deviceLabel2 }
    ];
    const actions2 = [];
    if (runningJob && runningJob.mode === "install" && !runningJob.cancelled) {
      actions2.push({ id: "cancel-install", label: "Cancel install", tone: "warn" });
    } else if (!whisperReady) {
      actions2.push({ id: "install-whisper", label: "Install Whisper", tone: "accent" });
    } else if (!resolved.lockedBySetting) {
      actions2.push({ id: "use-parakeet", label: "Use Parakeet (Recommended)", tone: "accent" });
    }
    const defaultSubtitle = whisperReady ? "Whisper (" + whisperModel + ") \xB7 Voice notes only (no real-time)" : "Install Whisper (" + whisperModel + ") for voice-note transcription";
    return {
      visible: true,
      badge: badge2,
      tone: tone2,
      tooltip: "Transcriber \xB7 Whisper (" + whisperModel + ") \xB7 " + (whisperReady ? "Ready" : "Not installed") + " \xB7 " + deviceLabel2,
      title: "Transcriber",
      subtitle: lastTrayNotice || defaultSubtitle,
      metrics: metrics2,
      items: items2,
      actions: actions2
    };
  }
  const badge = runningJob ? runningJob.mode === "install" ? "Installing" : "Testing" : "Setup";
  const tone = runningJob ? "accent" : "warn";
  const deviceLabel = "CPU \xB7 " + selected.size;
  const items = [
    {
      id: "dictation:" + selected.id,
      title: selected.label,
      detail: "Recommended \xB7 Real-time transcription & voice notes \xB7 CPU \xB7 " + selected.size + " \xB7 " + (runningJob ? liveStatusLabel : "Not installed"),
      tone: runningJob ? "accent" : "muted",
      actions: dictationItemActions
    },
    {
      id: "whisper:" + whisperModel,
      title: "Whisper (" + whisperModel + ")",
      detail: "Alternative \xB7 Voice notes only (no real-time), wider language support \xB7 " + whisperFootprint + " \xB7 Not installed",
      tone: "muted",
      actions: [{ id: "install-whisper", label: "Install", tone: "accent" }]
    }
  ];
  const metrics = [
    { label: "Mode", value: runningJob ? liveStatusLabel : "Setup needed" },
    { label: "Engine", value: "Parakeet (Recommended)" },
    { label: "Device", value: deviceLabel }
  ];
  const actions = [];
  if (runningJob && runningJob.mode === "install" && !runningJob.cancelled) {
    actions.push({ id: "cancel-install", label: "Cancel install", tone: "warn" });
  }
  return {
    visible: true,
    badge,
    tone,
    tooltip: "Transcriber \xB7 Setup needed \xB7 Parakeet (Recommended) or Whisper",
    title: "Transcriber",
    subtitle: lastTrayNotice || "Recommended: Parakeet for fast real-time transcription & voice notes",
    metrics,
    items,
    actions
  };
}
function* handleTrayAction(actionId, itemId) {
  const action = String(actionId || "").trim();
  if (action === "refresh") {
    lastTrayNotice = null;
  } else if (action === "cancel-install") {
    const cancelled = yield* cancelInstall();
    lastTrayNotice = cancelled.ok ? "Cancelling dictation installation\u2026" : cancelled.outcome === "failed" ? cancelled.failure.message : cancelled.message;
  } else if (action === "use-parakeet" || action === "use-whisper") {
    const target = action === "use-parakeet" ? "parakeet" : "whisper";
    const cfg = configuredEngine();
    if (cfg !== "auto" && cfg !== target) {
      lastTrayNotice = "Local backend is set to " + (cfg === "parakeet" ? "Parakeet" : "Whisper") + " in Settings.";
    } else {
      const saved = yield* saveEngineChoice(target);
      lastTrayNotice = saved ? "Switched local backend to " + (target === "parakeet" ? "Parakeet" : "Whisper") + "." : "Could not save backend selection.";
    }
  } else if (action === "toggle-model" || action === "select-model") {
    const status = yield* getDictationStatus();
    if (!status.runtimeInstalled) {
      lastTrayNotice = "Dictation runtime is not installed yet.";
    } else {
      const requestedId = itemId && itemId.startsWith("dictation:") ? itemId.slice("dictation:".length) : itemId;
      const entry = action === "select-model" && requestedId ? status.models.find((m) => m.ready && m.id === requestedId) : status.models.find((m) => m.ready && !m.selected);
      const target = entry ? findModel(entry.id) : void 0;
      if (!target) {
        lastTrayNotice = "No alternate installed Parakeet model available.";
      } else {
        const selection = yield* selectInstalledModel(target);
        lastTrayNotice = selection.ok ? "Switched Parakeet model to " + target.label + "." : selection.outcome === "failed" ? selection.failure.message : selection.message;
      }
    }
  } else if (action === "install-whisper") {
    if (endpoint().length) {
      lastTrayNotice = "Remote endpoint configured \u2014 local Whisper install skipped.";
    } else {
      const ffmpeg = yield* ensureFfmpeg();
      if ("error" in ffmpeg) {
        lastTrayNotice = ffmpeg.error;
      } else {
        const engine = yield* ensureEngine();
        if ("error" in engine) {
          lastTrayNotice = engine.error;
        } else {
          const model = yield* ensureModel(false);
          if ("error" in model) {
            lastTrayNotice = model.error;
          } else {
            if (configuredEngine() === "auto" && (yield* isParakeetReady())) {
              yield* saveEngineChoice("whisper");
            }
            lastTrayNotice = "Whisper ggml-" + modelId() + " ready.";
          }
        }
      }
    }
  } else {
    lastTrayNotice = "Unsupported action: " + action;
  }
  return yield* buildTrayStatus();
}
var plugin = {
  transcribe: (path, lang) => host.io.run(transcribe(path, lang)),
  transcribeStatus: () => host.io.run(transcribeStatus()),
  dictationLaunch: () => host.io.run(dictationLaunch()),
  onAgentCommand: (ctx) => host.io.run(onAgentCommand(ctx)),
  trayStatus: () => host.io.run(buildTrayStatus()),
  trayAction: (actionId, itemId) => host.io.run(handleTrayAction(actionId, itemId)),
  renderGlance: (_ctx, bundle) => host.io.run(modelGlance(renderGlance(), bundle)),
  glanceAction: (action, _ctx, bundle) => host.io.run(
    action.startsWith("dictation:") ? modelGlanceAction(action, renderGlance(), bundle) : modelGlance(glanceAction(action), bundle)
  )
};
var plugin_default = plugin;
