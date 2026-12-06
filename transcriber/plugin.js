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
var RELEASE = "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/";
var WORKER = "runtime/parakeet.py";
var RUNTIME = "runtime-py312-sherpa-2.0.2";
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
    size: "487 MB",
    bytes: 487211443,
    sha256: "1495e91b59d7fc53ddca91f3431758ec99f8fa253fdb0e1e851be0f72b14b0f9",
    sample: "en.wav"
  },
  {
    id: "parakeet-tdt-0.6b-v2-int8",
    label: "Parakeet TDT 0.6B v2",
    languages: "English",
    size: "482 MB",
    bytes: 482440461,
    sha256: "6fc4426b54aa549a0019b8a75b8dea59164e71790a37ac56a045ad57f915f714",
    sample: "0.wav"
  }
];
var archiveName = (model) => "sherpa-onnx-nemo-" + model.id;
var archiveUrl = (model) => RELEASE + archiveName(model) + ".tar.bz2";
var modelPath = (model) => root() + "/" + model.id + "-" + model.sha256.slice(0, 12);
function* selectedModel() {
  const selected = (yield* host.io.fs.readFile(selectionPath()))?.trim();
  return MODELS.find((model) => model.id === selected) ?? MODELS[0];
}
function* hasRuntime() {
  return yield* host.io.fs.fileExists(runtimePython());
}
function* hasModel(model) {
  const path = modelPath(model);
  if ((yield* host.io.fs.readFile(path + "/.verified"))?.trim() !== model.sha256) return false;
  for (const file of ["encoder.int8.onnx", "decoder.int8.onnx", "joiner.int8.onnx", "tokens.txt"]) {
    if (!(yield* host.io.fs.fileExists(path + "/" + file))) return false;
  }
  return true;
}

// transcriber/src/dictation.ts
function* dictationLaunch() {
  const model = yield* selectedModel();
  if (!(yield* hasRuntime()) || !(yield* hasModel(model))) {
    return { state: "setup", reason: model.label + " and its local CPU runtime need to be installed." };
  }
  const args = ["stream", modelPath(model)];
  const rules = configuredDictionaryRules();
  if (rules.length) {
    const path = dictionaryPath();
    const ok = yield* host.io.fs.writeFileAtomic(path, JSON.stringify(rules));
    if (ok !== false) args.push(path);
  }
  return { state: "ready", bin: runtimePython(), script: WORKER, args };
}

// transcriber/src/modelView.ts
var fs = () => host.io.fs;
var job = null;
var starting = false;
var notice = null;
function* collectJob() {
  if (!job) return;
  const current = job;
  const status = yield { op: "execPoll", job: current.id };
  if (job !== current || !status?.done) return;
  if (status.code === 3) {
    notice = { kind: "note", body: "Installation cancelled." };
  } else if (status.error || status.code !== 0) {
    notice = { kind: "note", level: "error", body: (status.stderr || status.error || "The runtime returned an error.").trim().slice(0, 400) };
  } else if (current.mode === "test") {
    notice = { kind: "note", body: (status.stdout || "The test produced no speech.").trim().slice(0, 360) };
  } else {
    notice = { kind: "note", body: current.model.label + " installed." };
  }
  job = null;
  yield { op: "execClose", job: current.id };
  if (current.mode === "install") {
    yield* fs().removeFile(root() + "/.cancel-" + current.nonce);
    yield* fs().removeFile(root() + "/.progress-" + current.nonce);
  }
}
function* collectDictationJob() {
  yield* collectJob();
}
function activeDictationJob() {
  return job ? { mode: job.mode, model: job.model, cancelled: job.cancelled } : null;
}
function* cancelActiveDictationJob() {
  yield* collectJob();
  if (!job || job.mode !== "install" || job.cancelled) return false;
  const expected = job;
  if ((yield* fs().writeFileAtomic(root() + "/.cancel-" + expected.nonce, "")) && job === expected) {
    job.cancelled = true;
    return true;
  }
  return false;
}
function* modelGlance(clip, bundle) {
  yield* collectJob();
  const selected = yield* selectedModel();
  const runtime = yield* hasRuntime();
  const nodes = [{ kind: "text", text: "Parakeet (Live dictation + Voice notes)" }];
  if (!bundle) nodes.push({ kind: "note", level: "warn", body: "This host cannot open the dictation runtime." });
  if (!runtime) nodes.push({ kind: "note", body: "Setup uses local CPU inference and needs a supported 64-bit Python 3.12 installation." });
  const running = job;
  if (running) {
    const progress2 = yield* fs().readFile(root() + "/.progress-" + running.nonce);
    nodes.push({ kind: "note", body: running.cancelled ? "Cancelling installation\u2026" : progress2?.trim().slice(0, 180) || (running.mode === "install" ? "Preparing installation\u2026" : "Loading the model and recognizing its English test sample\u2026") });
    nodes.push({ kind: "button", label: "Refresh status", action: "dictation:refresh" });
    if (running.mode === "install" && !running.cancelled) nodes.push({ kind: "button", label: "Cancel installation", action: "dictation:cancel" });
  }
  if (notice) nodes.push(notice);
  for (const model of MODELS) {
    const installed = yield* hasModel(model);
    const active = model.id === selected.id;
    const details = [
      { kind: "text", text: model.label },
      { kind: "text", text: model.languages + " \xB7 " + model.size + " \xB7 CPU", style: { tone: "muted" } }
    ];
    const controls = [];
    if (active) controls.push({ kind: "badge", label: installed && runtime ? "Selected \xB7 Installed" : "Selected", tone: installed && runtime ? "ok" : "muted" });
    else if (installed) controls.push({ kind: "badge", label: "Installed", tone: "ok" });
    if (bundle && !starting && !job) {
      if (!installed || !runtime) controls.push({ kind: "button", label: "Install " + model.size, action: "dictation:install:" + model.id });
      else if (!active) controls.push({ kind: "button", label: "Use model", action: "dictation:select:" + model.id });
      else controls.push({ kind: "button", label: "Test model", action: "dictation:test:" + model.id });
    }
    if (controls.length) details.push({ kind: "row", children: controls });
    nodes.push({ kind: "divider" }, { kind: "stack", style: { spacing: "sm" }, children: details });
  }
  const clipView = yield* clip;
  return { title: "Transcriber", nodes: [...nodes, { kind: "divider" }, { kind: "text", text: "Voice notes" }, ...clipView.nodes] };
}
function* begin(mode, model, bundle) {
  if (job || starting) return;
  starting = true;
  notice = null;
  try {
    const nonce = host.unixNowMs().toString(36) + "-" + Math.random().toString(36).slice(2, 14);
    if (!(yield* fs().makeDirs(root()))) throw new Error("The dictation data directory could not be opened.");
    const script = bundle.replace(/\\/g, "/") + "/" + WORKER;
    const installedRuntime = yield* hasRuntime();
    const bin = installedRuntime ? runtimePython() : python();
    const args = mode === "test" ? ["-I", script, "test", modelPath(model), model.sample] : [
      "-I",
      script,
      "install",
      root(),
      RUNTIME,
      modelPath(model),
      archiveName(model),
      archiveUrl(model),
      String(model.bytes),
      model.sha256,
      model.sample,
      nonce
    ];
    const start = yield { op: "execStart", options: { bin, args, timeoutMs: mode === "install" ? 9e5 : 2e4 } };
    if (!start.jobId) throw new Error("The local setup process could not start.");
    job = { id: start.jobId, nonce, mode, model, cancelled: false };
  } catch (error) {
    notice = { kind: "note", level: "error", body: String(error).slice(0, 400) };
  } finally {
    starting = false;
  }
}
function* modelGlanceAction(action, clip, bundle) {
  yield* collectJob();
  const [, verb, id] = action.split(":");
  const model = MODELS.find((candidate) => candidate.id === id);
  if (verb === "cancel" && job?.mode === "install" && !job.cancelled) {
    const expected = job;
    if ((yield* fs().writeFileAtomic(root() + "/.cancel-" + expected.nonce, "")) && job === expected) job.cancelled = true;
  } else if (model && bundle && !job && !starting) {
    if (verb === "install") yield* begin("install", model, bundle);
    else if ((verb === "select" || verb === "test") && (yield* hasRuntime()) && (yield* hasModel(model))) {
      if (verb === "select") {
        if (!(yield* fs().writeFileAtomic(selectionPath(), model.id))) {
          notice = { kind: "note", level: "error", body: "The selected model could not be saved." };
        } else notice = null;
      } else yield* begin("test", model, bundle);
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
var cachedBundleDir = null;
var STAGED_FILE_WORKER_PY = [
  "import array, contextlib, json, os, sys, wave",
  "from pathlib import Path",
  "RATE = 16000",
  "SPEECH_RMS = 180",
  "SLICE = RATE // 10",
  "CHUNK_FRAMES = RATE * 30",
  "MAX_FRAMES = RATE * 30 * 60",
  "class NeedsConvert(Exception): pass",
  "def samples(pcm):",
  "    v = array.array('h'); v.frombytes(pcm)",
  "    if sys.byteorder == 'big': v.byteswap()",
  "    return v",
  "def heard(pcm):",
  "    v = samples(pcm)",
  "    if not v: return False",
  "    th = SPEECH_RMS * SPEECH_RMS; step = min(len(v), SLICE)",
  "    return any(sum(x * x for x in v[i:i + step]) >= len(v[i:i + step]) * th for i in range(0, len(v), step))",
  "@contextlib.contextmanager",
  "def lock(root):",
  "    with (root / '.inference-lock').open('a+b') as f:",
  "        if sys.platform == 'win32':",
  "            import msvcrt",
  "            if f.tell() == 0: f.write(b'0'); f.flush()",
  "            f.seek(0); msvcrt.locking(f.fileno(), msvcrt.LK_NBLCK, 1)",
  "        else:",
  "            import fcntl; fcntl.flock(f, fcntl.LOCK_EX | fcntl.LOCK_NB)",
  "        yield",
  "def main():",
  "    mode, model_arg, wav_arg = sys.argv[1], sys.argv[2], sys.argv[3]",
  "    if mode != 'transcribe-file': raise ValueError('Unsupported mode')",
  "    try:",
  "        with wave.open(wav_arg, 'rb') as clip:",
  "            if clip.getframerate() != RATE or clip.getnchannels() != 1 or clip.getsampwidth() != 2:",
  "                raise NeedsConvert('Audio must be 16kHz mono 16-bit PCM WAV.')",
  "            chunks, rem = [], MAX_FRAMES",
  "            while rem > 0:",
  "                pcm = clip.readframes(min(CHUNK_FRAMES, rem))",
  "                if not pcm: break",
  "                rem -= len(pcm) // 2",
  "                if heard(pcm): chunks.append(pcm)",
  "    except wave.Error as err:",
  "        raise NeedsConvert(str(err)) from err",
  "    if not chunks:",
  "        print(json.dumps({'text': ''}, ensure_ascii=True), flush=True); return",
  "    model = Path(model_arg)",
  "    os.environ.setdefault('OMP_NUM_THREADS', '4')",
  "    import sherpa_onnx",
  "    with lock(model.parent):",
  "        rec = sherpa_onnx.OfflineRecognizer.from_transducer(",
  "            encoder=str(model / 'encoder.int8.onnx'), decoder=str(model / 'decoder.int8.onnx'),",
  "            joiner=str(model / 'joiner.int8.onnx'), tokens=str(model / 'tokens.txt'),",
  "            sample_rate=RATE, model_type='nemo_transducer', num_threads=min(4, os.cpu_count() or 1), provider='cpu')",
  "        parts = []",
  "        for pcm in chunks:",
  "            wf = samples(pcm)",
  "            if not wf: continue",
  "            peak = max(abs(min(wf)), abs(max(wf)))",
  "            if peak == 0: continue",
  "            gain = min(8.0, max(1.0, 9000 / peak)) / 32768",
  "            s = rec.create_stream(); s.accept_waveform(RATE, [x * gain for x in wf]); rec.decode_stream(s)",
  "            t = s.result.text.strip()",
  "            if t: parts.append(t)",
  "    print(json.dumps({'text': ' '.join(parts).strip()}, ensure_ascii=True), flush=True)",
  "if __name__ == '__main__':",
  "    try: main()",
  "    except NeedsConvert as e:",
  "        print(json.dumps({'needs_convert': True, 'reason': str(e)}, ensure_ascii=True), flush=True); sys.exit(4)",
  "    except Exception as e:",
  "        print(json.dumps({'error': (str(e) or type(e).__name__)[:420]}, ensure_ascii=True), flush=True); sys.exit(1)",
  ""
].join("\n");
function* resolveParakeetScript() {
  const candidates = [];
  if (cachedBundleDir) {
    candidates.push(cachedBundleDir.replace(/\\/g, "/").replace(/\/+$/, "") + "/" + WORKER);
  }
  candidates.push(host.dataDir().replace(/\\/g, "/").replace(/\/+$/, "") + "/plugins/transcriber/" + WORKER);
  for (let i = 0; i < candidates.length; i += 1) {
    if (yield* host.io.fs.fileExists(candidates[i])) return candidates[i];
  }
  const staged = root() + "/transcribe-file-worker.py";
  yield* host.io.fs.makeDirs(root());
  const existing = yield* host.io.fs.readFile(staged);
  if (existing !== STAGED_FILE_WORKER_PY) {
    yield* host.io.fs.writeFileAtomic(staged, STAGED_FILE_WORKER_PY);
  }
  return staged;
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
  if (!(yield* hasRuntime()) || !(yield* hasModel(model))) {
    return yield* errorResult(
      model.label + " and its local CPU runtime need to be installed. Open the Transcriber glance panel to install Parakeet, or switch the local backend to Whisper in Settings."
    );
  }
  const script = yield* resolveParakeetScript();
  const pyBin = runtimePython();
  const mPath = modelPath(model);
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
function* installedDictationModels() {
  const out = [];
  for (let i = 0; i < MODELS.length; i += 1) {
    if (yield* hasModel(MODELS[i])) out.push(MODELS[i]);
  }
  return out;
}
function* buildTrayStatus() {
  yield* collectDictationJob();
  const runningJob = activeDictationJob();
  const selected = yield* selectedModel();
  const runtimeReady = yield* hasRuntime();
  const installedParakeet = yield* installedDictationModels();
  const parakeetReady = runtimeReady && installedParakeet.some((m) => m.id === selected.id);
  const altParakeet = runtimeReady ? installedParakeet.find((m) => m.id !== selected.id) || null : null;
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
    actions2.push({ id: "refresh", label: "Refresh", tone: "default" });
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
        detail: "Live + Voice \xB7 CPU \xB7 " + selected.size + " \xB7 " + (runningJob ? liveStatusLabel : parakeetReady ? "Ready" : "Not installed"),
        tone: runningJob ? "accent" : parakeetReady ? "ok" : "warn",
        actions: dictationItemActions
      }
    ];
    if (whisperReady) {
      items2.push({
        id: "whisper:" + whisperModel,
        title: "Whisper ggml-" + whisperModel,
        detail: "Voice notes (inactive) \xB7 " + whisperFootprint + " \xB7 lang: " + lang,
        tone: "muted",
        actions: resolved.lockedBySetting ? [] : [{ id: "use-whisper", label: "Use Whisper", tone: "default" }]
      });
    }
    const metrics2 = [
      { label: "Live + Voice", value: liveStatusLabel },
      { label: "Backend", value: "Parakeet" },
      { label: "Device", value: deviceLabel2 }
    ];
    const actions2 = [];
    if (runningJob && runningJob.mode === "install" && !runningJob.cancelled) {
      actions2.push({ id: "cancel-install", label: "Cancel install", tone: "warn" });
    } else if (altParakeet) {
      actions2.push({ id: "toggle-model", label: "Switch to " + altParakeet.label, tone: "default" });
    }
    if (!resolved.lockedBySetting && !(runningJob && runningJob.mode === "install" && !runningJob.cancelled)) {
      actions2.push({ id: "use-whisper", label: "Switch to Whisper", tone: "default" });
    }
    actions2.push({ id: "refresh", label: "Refresh", tone: "default" });
    const defaultSubtitle = parakeetReady ? selected.label + " \xB7 Live + Voice (" + deviceLabel2 + ")" : "Open Transcriber glance to install " + selected.label;
    return {
      visible: true,
      badge: badge2,
      tone: tone2,
      tooltip: "Transcriber \xB7 Live + Voice: " + liveStatusLabel + " \xB7 " + deviceLabel2,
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
        title: "Whisper ggml-" + whisperModel,
        detail: "Voice notes \xB7 " + whisperFootprint + " \xB7 lang: " + lang + " \xB7 " + (whisperReady ? "Ready" : "Not installed"),
        tone: whisperReady ? "ok" : "warn",
        actions: whisperItemActions
      }
    ];
    if (parakeetReady || runningJob) {
      const parakeetActions = dictationItemActions.slice();
      if (parakeetReady && !resolved.lockedBySetting) {
        parakeetActions.push({ id: "use-parakeet", label: "Use Parakeet", tone: "default" });
      }
      items2.push({
        id: "dictation:" + selected.id,
        title: selected.label,
        detail: "Live dictation \xB7 CPU \xB7 " + selected.size + " \xB7 " + (runningJob ? liveStatusLabel : "Ready"),
        tone: runningJob ? "accent" : "ok",
        actions: parakeetActions
      });
    }
    const metrics2 = [
      { label: "Voice notes", value: "ggml-" + whisperModel + " (" + (whisperReady ? "Ready" : "Not installed") + ")" },
      { label: "Backend", value: "Whisper" },
      { label: "Device", value: deviceLabel2 }
    ];
    const actions2 = [];
    if (runningJob && runningJob.mode === "install" && !runningJob.cancelled) {
      actions2.push({ id: "cancel-install", label: "Cancel install", tone: "warn" });
    } else if (!whisperReady) {
      actions2.push({ id: "install-whisper", label: "Install Whisper", tone: "accent" });
    } else if (!resolved.lockedBySetting) {
      actions2.push({ id: "use-parakeet", label: "Switch to Parakeet", tone: "default" });
    }
    actions2.push({ id: "refresh", label: "Refresh", tone: "default" });
    const defaultSubtitle = whisperReady ? "Whisper ggml-" + whisperModel + " \xB7 Voice notes (" + deviceLabel2 + ")" : "Install Whisper ggml-" + whisperModel + " to enable voice-note transcription";
    return {
      visible: true,
      badge: badge2,
      tone: tone2,
      tooltip: "Transcriber \xB7 Whisper ggml-" + whisperModel + " (" + (whisperReady ? "Ready" : "Not installed") + ") \xB7 " + deviceLabel2,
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
      detail: "Live + Voice (recommended) \xB7 CPU \xB7 " + selected.size + " \xB7 " + (runningJob ? liveStatusLabel : "Not installed"),
      tone: runningJob ? "accent" : "muted",
      actions: dictationItemActions
    },
    {
      id: "whisper:" + whisperModel,
      title: "Whisper ggml-" + whisperModel,
      detail: "Voice notes \xB7 " + whisperFootprint + " \xB7 lang: " + lang + " \xB7 Not installed",
      tone: "muted",
      actions: [{ id: "install-whisper", label: "Install", tone: "accent" }]
    }
  ];
  const metrics = [
    { label: "Live + Voice", value: runningJob ? liveStatusLabel : "Setup required" },
    { label: "Backend", value: "Choose Parakeet or Whisper" },
    { label: "Device", value: deviceLabel }
  ];
  const actions = [];
  if (runningJob && runningJob.mode === "install" && !runningJob.cancelled) {
    actions.push({ id: "cancel-install", label: "Cancel install", tone: "warn" });
  } else {
    actions.push({ id: "install-whisper", label: "Install Whisper", tone: "accent" });
  }
  actions.push({ id: "refresh", label: "Refresh", tone: "default" });
  return {
    visible: true,
    badge,
    tone,
    tooltip: "Transcriber \xB7 Setup required \xB7 Choose Parakeet or Whisper",
    title: "Transcriber",
    subtitle: lastTrayNotice || "Install Parakeet (Live + Voice) in Glance or install Whisper for voice notes",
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
    const cancelled = yield* cancelActiveDictationJob();
    lastTrayNotice = cancelled ? "Cancelling dictation installation\u2026" : "No active installation to cancel.";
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
    const runtimeReady = yield* hasRuntime();
    if (!runtimeReady) {
      lastTrayNotice = "Dictation runtime is not installed yet.";
    } else {
      const selected = yield* selectedModel();
      const installed = yield* installedDictationModels();
      const requestedId = itemId && itemId.startsWith("dictation:") ? itemId.slice("dictation:".length) : itemId;
      const target = action === "select-model" && requestedId ? installed.find((m) => m.id === requestedId) || null : installed.find((m) => m.id !== selected.id) || null;
      if (!target) {
        lastTrayNotice = "No alternate installed Parakeet model available.";
      } else {
        const saved = yield* host.io.fs.writeFileAtomic(selectionPath(), target.id);
        lastTrayNotice = saved ? "Switched Parakeet model to " + target.label + "." : "Could not save selected model.";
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
  trayStatus: () => host.io.run(buildTrayStatus()),
  trayAction: (actionId, itemId) => host.io.run(handleTrayAction(actionId, itemId)),
  renderGlance: (_ctx, bundle) => {
    if (bundle) cachedBundleDir = bundle;
    return host.io.run(modelGlance(renderGlance(), bundle));
  },
  glanceAction: (action, _ctx, bundle) => {
    if (bundle) cachedBundleDir = bundle;
    return host.io.run(
      action.startsWith("dictation:") ? modelGlanceAction(action, renderGlance(), bundle) : modelGlance(glanceAction(action), bundle)
    );
  }
};
var plugin_default = plugin;
