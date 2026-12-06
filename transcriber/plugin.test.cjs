// Plugin-side tests for the one-shot whisper-cli Transcriber, exercised against a
// FAKE host (exec + an in-memory filesystem). The unit under test is the plugin's
// pure bootstrap/transcribe logic — no real ffmpeg/whisper-cli/brew/curl runs.
// Run: npx tsx transcriber/plugin.test.cjs
const { readFileSync } = require("fs");
const { join } = require("path");
const { runInThisContext } = require("node:vm");

const HOME = "/home/test";
const DATA_DIR = "/instances/custom-data";
const MODEL = DATA_DIR + "/transcriber/ggml-small.bin";
const BASE_MODEL = DATA_DIR + "/transcriber/ggml-base.bin";
const MANIFEST = JSON.parse(readFileSync(join(__dirname, "plugin.json"), "utf8"));
const SUBPROCESS_ALLOW = MANIFEST.permissions.subprocess.allow;

// ── Configurable fake host ─────────────────────────────────────────────
const execCalls = [];
const progressCalls = [];
let execHandler = () => JSON.stringify({ code: 0, stdout: "", stderr: "" });
let settingsObj = {};
let platformStr = "macos";
let files = {}; // path -> contents (in-memory fs)
const removedFiles = [];

globalThis.host = {
  settingsJson: () => JSON.stringify(settingsObj),
  platform: () => platformStr,
  homeDir: () => HOME,
  dataDir: () => DATA_DIR,
  expandHome: (p) => p,
  envGet: () => null,
  unixNow: () => 1700000000,
  unixNowMs: () => 1700000000000,
  log: () => {},
  fileExists: (p) => Object.prototype.hasOwnProperty.call(files, p),
  readFile: (p) => (Object.prototype.hasOwnProperty.call(files, p) ? files[p] : null),
  writeFile: (p, c) => { files[p] = c; return true; },
  removeFile: (p) => { removedFiles.push(p); delete files[p]; return true; },
  readDir: (p) => {
    const prefix = p.endsWith("/") ? p : p + "/";
    const names = new Set();
    for (const f of Object.keys(files)) {
      if (!f.startsWith(prefix)) continue;
      const rest = f.substring(prefix.length);
      if (!rest.length) continue;
      const slash = rest.indexOf("/");
      names.add(slash === -1 ? rest : rest.substring(0, slash));
    }
    return Array.from(names);
  },
  makeDirs: () => true,
  writeTempFile: (c, suffix) => { const p = "/tmp/ct" + (suffix || ""); files[p] = c; return p; },
  progress: (opts) => { progressCalls.push(opts); },
  exec: (json) => {
    const opts = JSON.parse(json);
    execCalls.push(opts);
    return execHandler(opts);
  },
};

const fakeJobs = new Map();
const legacyFake = globalThis.host;

Object.assign(legacyFake, {
  path: { get isWindows() { return platformStr === "windows"; } },
  io: {
    run(generator) {
      let next = generator.next();
      while (!next.done) next = generator.next(dispatch(next.value));
      return next.value;
    },
    exec: function* (options) { return yield { op: "exec", options }; },
    fs: Object.fromEntries(["fileExists", "readFile", "writeFile", "writeFileAtomic", "removeFile", "readDir", "makeDirs"]
      .map(op => [op, function* (path, contents) { return yield { op, path, contents }; }])),
  },
});

function dispatch(request) {
  const { op, options, path, contents } = request;
  if (op === "exec") return JSON.parse(legacyFake.exec(JSON.stringify(options)));
  if (op === "progress") return legacyFake.progress(options);
  if (op === "execStart") {
    execCalls.push(options);
    const jobId = String(execCalls.length);
    fakeJobs.set(jobId, { done: false });
    return { jobId };
  }
  if (op === "execPoll") return fakeJobs.get(request.job);
  if (op === "execClose") return fakeJobs.delete(request.job);
  if (op === "writeFileAtomic") return legacyFake.writeFile(path, contents);
  return legacyFake[op](path, contents);
}

const bundle = readFileSync(join(__dirname, "plugin.js"), "utf8");
const bundled = { exports: {} };
runInThisContext("(function(module,exports) {" + bundle + "\n})")(bundled, bundled.exports);
const plugin = bundled.exports.default;

// ── Tiny runner ────────────────────────────────────────────────────────
const tests = [];
function test(name, fn) { tests.push([name, fn]); }
function assert(cond, msg) { if (!cond) throw new Error(msg); }
const allNodes = (nodes) => nodes.flatMap(node => [node, ...allNodes(node.children || [])]);
function reset(settings, platform) {
  execCalls.length = 0;
  progressCalls.length = 0;
  removedFiles.length = 0;
  settingsObj = settings || {};
  platformStr = platform || "macos";
  files = {};
  execHandler = () => JSON.stringify({ code: 0, stdout: "", stderr: "" });
}

// Canonical whisper.cpp `-oj` output for the given segment texts.
function whisperJson(segments) {
  return JSON.stringify({
    systeminfo: "fake",
    model: { type: "small" },
    result: { language: "en" },
    transcription: segments.map((t) => ({ text: t })),
  });
}

// Handler that succeeds for everything and, when whisper-cli runs with -of <base>,
// writes <base>.json so the plugin can read it back.
function happyHandler(segments) {
  return (opts) => {
    if (/whisper-cli/.test(opts.bin)) {
      const i = (opts.args || []).indexOf("-of");
      if (i >= 0) files[opts.args[i + 1] + ".json"] = whisperJson(segments);
    }
    return JSON.stringify({ code: 0, stdout: "", stderr: "" });
  };
}

const indexOfCall = (pred) => execCalls.findIndex(pred);
const progressLabels = () => progressCalls.map((c) => c.label);
const buttonLabels = (view) => view.nodes.filter((n) => n.kind === "button").map((n) => n.label);
const badgeLabels = (view) => view.nodes.filter((n) => n.kind === "badge" && !n.label.startsWith("Selected")).map((n) => n.label);

function installHandler() {
  let ffmpegInstalled = false;
  let whisperInstalled = false;
  return (opts) => {
    if (opts.bin === "ffmpeg" && (opts.args || [])[0] === "-version") {
      return JSON.stringify(ffmpegInstalled ? { code: 0 } : { error: "not found" });
    }
    if (opts.bin === "whisper-cli" && (opts.args || [])[0] === "--help") {
      return JSON.stringify(whisperInstalled ? { code: 0 } : { error: "not found" });
    }
    if (opts.bin === "brew" && (opts.args || [])[1] === "ffmpeg") {
      ffmpegInstalled = true;
      return JSON.stringify({ code: 0 });
    }
    if (opts.bin === "brew" && (opts.args || [])[1] === "whisper-cpp") {
      whisperInstalled = true;
      return JSON.stringify({ code: 0 });
    }
    if (opts.bin === "curl") {
      const i = (opts.args || []).indexOf("-o");
      if (i >= 0) files[opts.args[i + 1]] = "downloaded";
      return JSON.stringify({ code: 0 });
    }
    return JSON.stringify({ code: 0, stdout: "", stderr: "" });
  };
}

function basename(bin) {
  return String(bin).split(/[\\/]/).pop();
}

function manifestAllowsExec(bin) {
  const base = basename(bin);
  return SUBPROCESS_ALLOW.some((entry) => entry === bin || entry === base);
}

function withSandbox(handler) {
  return (opts) => {
    if (!manifestAllowsExec(opts.bin)) {
      return JSON.stringify({ error: "denied exec(" + opts.bin + ") — not in subprocess.allow" });
    }
    return handler(opts);
  };
}

// ── Tests ──────────────────────────────────────────────────────────────

test("live dictation defaults to the Russian-capable local model and ignores the clip endpoint", () => {
  reset({ endpoint: "https://fixture.invalid/clip" }, "windows");
  assert(plugin.dictationLaunch().state === "setup", "explicit setup is required");
  assert(!execCalls.length, "availability cannot start subprocesses or download models");
  const root = DATA_DIR + "/transcriber/live-dictation";
  const model = root + "/parakeet-tdt-0.6b-v3-int8-1495e91b59d7";
  files[model + "/.verified"] = "1495e91b59d7fc53ddca91f3431758ec99f8fa253fdb0e1e851be0f72b14b0f9";
  files[root + "/runtime-py312-sherpa-2.0.2/Scripts/python.exe"] = "";
  for (const asset of ["encoder.int8.onnx", "decoder.int8.onnx", "joiner.int8.onnx", "tokens.txt"]) files[model + "/" + asset] = "";
  const ready = plugin.dictationLaunch();
  assert(ready.state === "ready" && ready.args[1] === model && ready.script === "runtime/parakeet.py",
    "matched local runtime and model only");
});

test("model install requires a glance action, and cancellation preserves the selected model", () => {
  reset({}, "windows");
  const bundle = "C:/plugin/fixture";
  const initial = plugin.renderGlance({}, bundle);
  assert(allNodes(initial.nodes).some(node => node.kind === "button" && node.action === "dictation:install:parakeet-tdt-0.6b-v3-int8"),
    "setup is offered before starting");
  assert(!execCalls.some(call => call.bin === "python.exe"), "render does not launch setup");
  const started = plugin.glanceAction("dictation:install:parakeet-tdt-0.6b-v3-int8", {}, bundle);
  const first = execCalls.find(call => call.bin === "python.exe");
  assert(first && first.args.includes(bundle + "/runtime/parakeet.py"), "uses the loaded runtime path");
  assert(started.nodes.some(node => node.action === "dictation:cancel"), "cancel is available during the exact install");
  plugin.glanceAction("dictation:cancel", {}, bundle);
  const root = DATA_DIR + "/transcriber/live-dictation";
  assert(Object.keys(files).some(path => path.startsWith(root + "/.cancel-")), "cancellation signals only the owned job");
  assert(!(root + "/selected" in files), "an incomplete install cannot change the model");
  for (const id of fakeJobs.keys()) fakeJobs.set(id, { done: true, code: 3 });
  const cancelled = plugin.glanceAction("dictation:refresh", {}, bundle);
  assert(cancelled.nodes.some(node => node.body === "Installation cancelled."), "closed install reports cancellation");
});

test("progress: cold transcribe reports install, model download, transcribe, done phases", () => {
  reset({}, "macos");
  let ffmpegInstalled = false;
  let whisperInstalled = false;
  execHandler = (opts) => {
    if (opts.bin === "ffmpeg" && (opts.args || [])[0] === "-version") {
      return JSON.stringify(ffmpegInstalled ? { code: 0 } : { error: "not found" });
    }
    if (opts.bin === "whisper-cli" && (opts.args || [])[0] === "--help") {
      return JSON.stringify(whisperInstalled ? { code: 0 } : { error: "not found" });
    }
    if (opts.bin === "brew" && (opts.args || [])[1] === "ffmpeg") {
      ffmpegInstalled = true;
      return JSON.stringify({ code: 0 });
    }
    if (opts.bin === "brew" && (opts.args || [])[1] === "whisper-cpp") {
      whisperInstalled = true;
      return JSON.stringify({ code: 0 });
    }
    if (/whisper-cli/.test(opts.bin)) {
      const i = (opts.args || []).indexOf("-of");
      if (i >= 0) files[opts.args[i + 1] + ".json"] = whisperJson(["cold path"]);
    }
    return JSON.stringify({ code: 0, stdout: "", stderr: "" });
  };

  const r = plugin.transcribe("/tmp/note.oga");
  assert(r.text === "cold path", "transcribes after bootstrap, got " + JSON.stringify(r));
  assert(JSON.stringify(progressLabels()) === JSON.stringify([
    "Installing ffmpeg…",
    "Installing whisper.cpp…",
    "Downloading model ggml-small (~466MB)…",
    "Transcribing…",
    "Done",
  ]), "unexpected progress labels: " + JSON.stringify(progressCalls));
  assert(progressCalls[progressCalls.length - 1].done === true, "final progress call marks done");
});

test("progress: warm transcribe reports only transcribing and done phases", () => {
  reset({}, "macos");
  files[MODEL] = "x"; files[MODEL + ".done"] = "x";
  execHandler = happyHandler(["warm path"]);

  const r = plugin.transcribe("/tmp/note.oga");
  assert(r.text === "warm path", "transcribes warm path, got " + JSON.stringify(r));
  assert(JSON.stringify(progressLabels()) === JSON.stringify([
    "Transcribing…",
    "Done",
  ]), "unexpected warm progress labels: " + JSON.stringify(progressCalls));
  assert(progressCalls[progressCalls.length - 1].done === true, "final progress call marks done");
});

test("deps present + model present: transcribe installs nothing (no brew/curl)", () => {
  reset({}, "macos");
  files[MODEL] = "x"; files[MODEL + ".done"] = "x"; // model already downloaded
  execHandler = happyHandler(["hello world"]);

  const r = plugin.transcribe("/tmp/note.oga");
  assert(!r.error, "no error, got " + JSON.stringify(r));
  assert(r.text === "hello world", "text joined, got " + JSON.stringify(r));

  const installed = execCalls.some((c) => c.bin === "brew" || c.bin === "curl");
  assert(!installed, "must not install when deps present; calls=" +
    JSON.stringify(execCalls.map((c) => c.bin)));
});

test("poison partial: model file present but no .done sentinel → re-downloads (not trusted)", () => {
  reset({}, "macos");
  files[MODEL] = "partial-30mb"; // an interrupted download left a truncated file, no .done
  execHandler = happyHandler(["recovered"]);

  const r = plugin.transcribe("/tmp/note.oga");
  assert(!r.error, "should recover, got " + JSON.stringify(r));
  // It must re-download (curl) rather than feed whisper-cli the truncated model.
  const reDownloaded = execCalls.some((c) => c.bin === "curl");
  assert(reDownloaded, "must re-download when .done sentinel is missing; calls=" +
    JSON.stringify(execCalls.map((c) => c.bin)));
  assert(files[MODEL + ".done"] !== undefined, "writes .done sentinel after a successful download");
});

test("model switch cleanup: removes orphan ggml bins and matching done sentinels, keeps active and part", () => {
  reset({ model: "base" }, "macos");
  const dir = DATA_DIR + "/transcriber";
  const active = dir + "/ggml-base.bin";
  files[active] = "active"; files[active + ".done"] = "ok";
  files[dir + "/ggml-small.bin"] = "old"; files[dir + "/ggml-small.bin.done"] = "ok";
  files[dir + "/ggml-medium.bin"] = "old2"; files[dir + "/ggml-medium.bin.done"] = "ok";
  files[dir + "/ggml-large-v3.bin.part"] = "in-progress";
  execHandler = happyHandler(["switched"]);

  const r = plugin.transcribe("/tmp/note.oga");
  assert(r.text === "switched", "transcribes with active model, got " + JSON.stringify(r));
  assert(files[active] === "active", "active model kept");
  assert(files[active + ".done"] === "ok", "active sentinel kept");
  assert(files[dir + "/ggml-small.bin"] === undefined, "old small model removed");
  assert(files[dir + "/ggml-small.bin.done"] === undefined, "old small sentinel removed");
  assert(files[dir + "/ggml-medium.bin"] === undefined, "old medium model removed");
  assert(files[dir + "/ggml-medium.bin.done"] === undefined, "old medium sentinel removed");
  assert(files[dir + "/ggml-large-v3.bin.part"] === "in-progress", "in-progress part kept");
});

test("model switch cleanup: active-only model deletes nothing", () => {
  reset({ model: "base" }, "macos");
  const dir = DATA_DIR + "/transcriber";
  const active = dir + "/ggml-base.bin";
  files[active] = "active"; files[active + ".done"] = "ok";
  execHandler = happyHandler(["active only"]);

  const r = plugin.transcribe("/tmp/note.oga");
  assert(r.text === "active only", "transcribes with active model, got " + JSON.stringify(r));
  const modelDeletes = removedFiles.filter((p) => p.indexOf(dir + "/ggml-") === 0);
  assert(modelDeletes.length === 0, "must not delete any model files; removed=" + JSON.stringify(removedFiles));
});

test("transcribe pipeline: ffmpeg converts to 16k wav BEFORE whisper-cli, json joined", () => {
  reset({}, "macos");
  files[MODEL] = "x"; files[MODEL + ".done"] = "x";
  execHandler = happyHandler(["one ", "two"]);

  const r = plugin.transcribe("/tmp/note.webm");
  assert(r.text === "one two", "segments joined, got " + JSON.stringify(r));

  const ffmpeg = indexOfCall((c) => /ffmpeg/.test(c.bin) && (c.args || []).indexOf("-i") >= 0);
  const whisper = indexOfCall((c) => /whisper-cli/.test(c.bin) && (c.args || []).indexOf("-oj") >= 0);
  assert(ffmpeg >= 0, "ffmpeg convert call present");
  assert(whisper >= 0, "whisper-cli call present");
  assert(ffmpeg < whisper, "ffmpeg must run before whisper-cli");

  // ffmpeg targets 16kHz mono wav from the input
  const conv = execCalls[ffmpeg].args;
  assert(conv.indexOf("16000") >= 0, "16kHz sample rate");
  assert(conv.indexOf("/tmp/note.webm") >= 0, "input path passed to ffmpeg");
});

test("language: explicit arg wins, else settings.language, else auto", () => {
  reset({ language: "ru" }, "macos");
  files[MODEL] = "x"; files[MODEL + ".done"] = "x";
  execHandler = happyHandler(["x"]);
  plugin.transcribe("/tmp/a.oga");
  let w = execCalls.find((c) => /whisper-cli/.test(c.bin) && (c.args || []).indexOf("-l") >= 0);
  let li = w.args.indexOf("-l");
  assert(w.args[li + 1] === "ru", "settings language used, got " + w.args[li + 1]);

  reset({ language: "ru" }, "macos");
  files[MODEL] = "x"; files[MODEL + ".done"] = "x";
  execHandler = happyHandler(["x"]);
  plugin.transcribe("/tmp/a.oga", "de");
  w = execCalls.find((c) => /whisper-cli/.test(c.bin) && (c.args || []).indexOf("-l") >= 0);
  li = w.args.indexOf("-l");
  assert(w.args[li + 1] === "de", "explicit arg wins, got " + w.args[li + 1]);

  reset({}, "macos");
  files[MODEL] = "x"; files[MODEL + ".done"] = "x";
  execHandler = happyHandler(["x"]);
  plugin.transcribe("/tmp/a.oga");
  w = execCalls.find((c) => /whisper-cli/.test(c.bin) && (c.args || []).indexOf("-l") >= 0);
  li = w.args.indexOf("-l");
  assert(w.args[li + 1] === "auto", "defaults to auto, got " + w.args[li + 1]);
});

test("missing deps that cannot be installed: clear actionable error", () => {
  reset({}, "linux");
  // Everything fails: probes error (binary absent), curl download errors too.
  execHandler = () => JSON.stringify({ error: "executable not found" });

  const r = plugin.transcribe("/tmp/note.oga");
  assert(r.error, "must surface an error, got " + JSON.stringify(r));
  assert(!r.text, "no text on failure");
  assert(/install/i.test(r.error), "error tells the user to install, got: " + r.error);
});

test("windows: downloads whisper.cpp from current ggml-org release asset", () => {
  reset({}, "windows");
  files[DATA_DIR + "/transcriber/bin/ffmpeg.exe"] = "ffmpeg";
  files[MODEL] = "x"; files[MODEL + ".done"] = "x";
  execHandler = withSandbox((opts) => {
    if (opts.bin === "ffmpeg" && (opts.args || [])[0] === "-version") {
      return JSON.stringify({ error: "not on PATH" });
    }
    if (opts.bin === "whisper-cli" && (opts.args || [])[0] === "--help") {
      return JSON.stringify({ error: "not found" });
    }
    if (opts.bin === "curl" && (opts.args || []).indexOf("https://github.com/ggml-org/whisper.cpp/releases/download/v1.9.1/whisper-bin-x64.zip") >= 0) {
      const i = opts.args.indexOf("-o");
      files[opts.args[i + 1]] = "zip";
      return JSON.stringify({ code: 0 });
    }
    if (opts.bin === "tar") {
      files[DATA_DIR + "/transcriber/bin/Release/whisper-cli.exe"] = "exe";
      return JSON.stringify({ code: 0 });
    }
    if (/whisper-cli/.test(opts.bin)) {
      const i = (opts.args || []).indexOf("-of");
      if (i >= 0) files[opts.args[i + 1] + ".json"] = whisperJson(["win ok"]);
      return JSON.stringify({ code: 0 });
    }
    return JSON.stringify({ code: 0, stdout: "", stderr: "" });
  });

  const r = plugin.transcribe("/tmp/note.oga");
  assert(r.text === "win ok", "transcribes after windows bootstrap, got " + JSON.stringify(r));
  const whisperCurl = execCalls.find((c) => c.bin === "curl" && (c.args || []).some((a) => /whisper-bin-x64\.zip$/.test(a)));
  assert(whisperCurl, "whisper asset downloaded with curl");
  assert(whisperCurl.args.indexOf("https://github.com/ggml-org/whisper.cpp/releases/download/v1.9.1/whisper-bin-x64.zip") >= 0,
    "uses current ggml-org asset, got " + JSON.stringify(whisperCurl.args));
});

test("windows: discovers ffmpeg inside nested gyan.dev zip layout", () => {
  reset({}, "windows");
  const nestedFfmpeg = DATA_DIR + "/transcriber/bin/ffmpeg-7.1.1-essentials_build/bin/ffmpeg.exe";
  files[nestedFfmpeg] = "ffmpeg";
  files[DATA_DIR + "/transcriber/bin/whisper-cli.exe"] = "whisper";
  files[MODEL] = "x"; files[MODEL + ".done"] = "x";
  execHandler = withSandbox((opts) => {
    if (opts.bin === "ffmpeg" && (opts.args || [])[0] === "-version") {
      return JSON.stringify({ error: "not on PATH" });
    }
    if (opts.bin === "whisper-cli" && (opts.args || [])[0] === "--help") {
      return JSON.stringify({ error: "not on PATH" });
    }
    if (/whisper-cli/.test(opts.bin)) {
      const i = (opts.args || []).indexOf("-of");
      if (i >= 0) files[opts.args[i + 1] + ".json"] = whisperJson(["nested ffmpeg ok"]);
    }
    return JSON.stringify({ code: 0, stdout: "", stderr: "" });
  });

  const r = plugin.transcribe("/tmp/note.oga");
  assert(r.text === "nested ffmpeg ok", "transcribes with nested ffmpeg, got " + JSON.stringify(r));
  const conv = execCalls.find((c) => c.bin === nestedFfmpeg && (c.args || []).indexOf("-ar") >= 0);
  assert(conv, "uses nested ffmpeg for conversion, calls=" + JSON.stringify(execCalls.map((c) => c.bin)));
  assert(!execCalls.some((c) => c.bin === "curl"), "must not redownload ffmpeg when nested binary exists");
});

test("windows: falls back to PowerShell when curl cannot write the release asset", () => {
  reset({}, "windows");
  const archive = DATA_DIR + "/transcriber/whisper.zip";
  files[DATA_DIR + "/transcriber/bin/ffmpeg.exe"] = "ffmpeg";
  files[MODEL] = "x"; files[MODEL + ".done"] = "x";
  execHandler = withSandbox((opts) => {
    if (opts.bin === "ffmpeg" && (opts.args || [])[0] === "-version") {
      return JSON.stringify({ error: "not on PATH" });
    }
    if (opts.bin === "whisper-cli" && (opts.args || [])[0] === "--help") {
      return JSON.stringify({ error: "not found" });
    }
    if (opts.bin === "curl" && (opts.args || []).some((a) => /whisper-bin-x64\.zip$/.test(a))) {
      return JSON.stringify({ code: 23, stderr: "curl: (23) client returned ERROR on write" });
    }
    if (opts.bin === "powershell.exe" && (opts.args || []).join(" ").indexOf("Invoke-WebRequest") >= 0) {
      files[archive] = "zip";
      return JSON.stringify({ code: 0 });
    }
    if (opts.bin === "tar") {
      files[DATA_DIR + "/transcriber/bin/Release/whisper-cli.exe"] = "exe";
      return JSON.stringify({ code: 0 });
    }
    if (/whisper-cli/.test(opts.bin)) {
      const i = (opts.args || []).indexOf("-of");
      if (i >= 0) files[opts.args[i + 1] + ".json"] = whisperJson(["fallback ok"]);
      return JSON.stringify({ code: 0 });
    }
    return JSON.stringify({ code: 0, stdout: "", stderr: "" });
  });

  const r = plugin.transcribe("/tmp/note.oga");
  assert(r.text === "fallback ok", "transcribes after powershell fallback, got " + JSON.stringify(r));
  assert(execCalls.some((c) => c.bin === "powershell.exe" && (c.args || []).join(" ").indexOf("Invoke-WebRequest") >= 0),
    "powershell fallback invoked only for download");
  assert(!execCalls.some((c) => c.bin === "powershell.exe" && (c.args || []).join(" ").indexOf("whisper-cli.exe") >= 0),
    "must not run downloaded whisper-cli through powershell");
});

test("data root: reuses existing nested Windows assets outside home", () => {
  reset({}, "windows");
  files[DATA_DIR + "/transcriber/bin/ffmpeg.exe"] = "ffmpeg";
  const nestedWhisper = DATA_DIR + "/transcriber/bin/Release/whisper-cli.exe";
  files[nestedWhisper] = "exe";
  files[MODEL] = "x"; files[MODEL + ".done"] = "x";
  execHandler = withSandbox((opts) => {
    if (opts.bin === "ffmpeg" && (opts.args || [])[0] === "-version") {
      return JSON.stringify({ error: "not on PATH" });
    }
    if (opts.bin === "whisper-cli" && (opts.args || [])[0] === "--help") {
      return JSON.stringify({ error: "not on PATH" });
    }
    if (/whisper-cli/.test(opts.bin)) {
      const i = (opts.args || []).indexOf("-of");
      if (i >= 0) files[opts.args[i + 1] + ".json"] = whisperJson(["direct"]);
    }
    return JSON.stringify({ code: 0, stdout: "", stderr: "" });
  });

  const r = plugin.transcribe("/tmp/note.oga");
  assert(r.text === "direct", "transcribes by direct downloaded binary exec, got " + JSON.stringify(r));
  assert(execCalls.some((c) => c.bin === DATA_DIR + "/transcriber/bin/ffmpeg.exe"),
    "direct local ffmpeg.exe exec should be allowed by manifest basename");
  assert(execCalls.some((c) => c.bin === nestedWhisper),
    "direct nested whisper-cli.exe exec should be allowed by manifest basename");
  assert(!execCalls.some((c) => c.bin === "powershell.exe"),
    "must not use powershell runtime wrapper for downloaded binaries");
  assert(!execCalls.some((c) => ["curl", "tar", "brew"].includes(c.bin)),
    "existing data-root assets must not be downloaded or reinstalled");
  assert(!JSON.stringify(execCalls).includes(HOME),
    "storage must use host.dataDir independently of homeDir");
  assert(execCalls.some((c) => (c.args || []).includes(MODEL)),
    "the existing model must be loaded from the instance data root");
});

test("transcribeStatus: ready when deps+model present, unloaded otherwise", () => {
  reset({}, "macos");
  files[MODEL] = "x"; files[MODEL + ".done"] = "x";
  execHandler = () => JSON.stringify({ code: 0 }); // probes succeed
  let s = plugin.transcribeStatus();
  assert(s.state === "ready", "ready when all present, got " + JSON.stringify(s));

  reset({}, "macos"); // no model, probes fail
  execHandler = () => JSON.stringify({ error: "not found" });
  s = plugin.transcribeStatus();
  assert(s.state === "unloaded", "unloaded when deps missing, got " + JSON.stringify(s));
});

test("glance: inactive model shows install and reinstall with not-installed status", () => {
  reset({ model: "base", language: "ru" }, "macos");
  execHandler = () => JSON.stringify({ code: 0 });

  const view = plugin.renderGlance();
  assert(JSON.stringify(badgeLabels(view)) === JSON.stringify(["Not installed"]),
    "not-installed badge shown, got " + JSON.stringify(view.nodes));
  assert(view.nodes.some((n) => n.kind === "keyVal" && n.key === "Model" && n.value === "ggml-base"),
    "active settings model shown, got " + JSON.stringify(view.nodes));
  assert(view.nodes.some((n) => n.kind === "keyVal" && n.key === "Model file" && /missing/i.test(n.value)),
    "missing model file status shown, got " + JSON.stringify(view.nodes));
  assert(JSON.stringify(buttonLabels(view)) === JSON.stringify(["Install", "Reinstall", "Settings"]),
    "install, reinstall, settings buttons shown, got " + JSON.stringify(view.nodes));
});

test("glanceAction install downloads the active settings model and emits progress", () => {
  reset({ model: "base" }, "macos");
  execHandler = installHandler();

  const view = plugin.glanceAction("install");
  assert(files[BASE_MODEL] === "downloaded", "active base model downloaded");
  assert(files[BASE_MODEL + ".done"] !== undefined, "done sentinel written for active model");
  assert(JSON.stringify(progressLabels()) === JSON.stringify([
    "Installing ffmpeg…",
    "Installing whisper.cpp…",
    "Downloading model ggml-base (~142MB)…",
  ]), "unexpected install progress labels: " + JSON.stringify(progressCalls));
  assert(JSON.stringify(badgeLabels(view)) === JSON.stringify(["Ready"]),
    "glance rerendered ready status, got " + JSON.stringify(view.nodes));
  assert(JSON.stringify(buttonLabels(view)) === JSON.stringify(["Reinstall", "Settings"]),
    "install hidden after model exists, got " + JSON.stringify(view.nodes));
});

test("glanceAction reinstall after settings model change prunes old and keeps only active", () => {
  reset({ model: "base" }, "macos");
  files[MODEL] = "old-small"; files[MODEL + ".done"] = "ok";
  execHandler = installHandler();

  const view = plugin.glanceAction("reinstall");
  assert(files[BASE_MODEL] === "downloaded", "new active base model downloaded");
  assert(files[BASE_MODEL + ".done"] !== undefined, "new active sentinel written");
  assert(files[MODEL] === undefined, "old small model pruned");
  assert(files[MODEL + ".done"] === undefined, "old small sentinel pruned");
  const remainingModels = Object.keys(files).filter((p) => /\/ggml-.*\.bin$/.test(p)).sort();
  assert(JSON.stringify(remainingModels) === JSON.stringify([BASE_MODEL]),
    "only active model remains, got " + JSON.stringify(remainingModels));
  assert(JSON.stringify(progressLabels()) === JSON.stringify([
    "Installing ffmpeg…",
    "Installing whisper.cpp…",
    "Downloading model ggml-base (~142MB)…",
  ]), "unexpected reinstall progress labels: " + JSON.stringify(progressCalls));
  assert(JSON.stringify(badgeLabels(view)) === JSON.stringify(["Ready"]),
    "glance rerendered ready status, got " + JSON.stringify(view.nodes));
});

// ── Remote mode (mesh GPU offload) ──────────────────────────────────────

// Fake daemon: respond to a curl multipart upload with the given JSON body.
function remoteHandler(body) {
  return (opts) => {
    if (opts.bin === "curl") return JSON.stringify({ code: 0, stdout: JSON.stringify(body), stderr: "" });
    return JSON.stringify({ code: 0, stdout: "", stderr: "" });
  };
}

test("remote: uploads via curl to endpoint and parses daemon text, no local deps", () => {
  reset({ endpoint: "http://gpu:7891/transcribe", language: "ru" }, "macos");
  execHandler = remoteHandler({ text: "  привет мир  ", language: "ru" });

  const r = plugin.transcribe("/tmp/note.m4a");
  assert(r.text === "привет мир", "trims remote transcript, got " + JSON.stringify(r));

  const curl = execCalls.find((c) => c.bin === "curl");
  assert(curl, "curl invoked, calls=" + JSON.stringify(execCalls.map((c) => c.bin)));
  const a = curl.args;
  assert(a.indexOf("http://gpu:7891/transcribe") >= 0, "endpoint passed to curl, got " + JSON.stringify(a));
  const fi = a.indexOf("-F");
  assert(a.indexOf("file=@/tmp/note.m4a") >= 0, "audio uploaded as file field, got " + JSON.stringify(a));
  assert(a.indexOf("language=ru") >= 0, "language hint forwarded, got " + JSON.stringify(a));

  // Remote mode must NOT touch ffmpeg/whisper-cli/brew/model.
  const localBins = execCalls.filter((c) => /ffmpeg|whisper-cli|brew/.test(c.bin));
  assert(localBins.length === 0, "no local engine calls in remote mode, got " + JSON.stringify(localBins.map((c) => c.bin)));
});

test("remote: language=auto omits the language field (daemon rejects 'auto')", () => {
  reset({ endpoint: "http://gpu:7891/transcribe" }, "macos"); // no language → auto
  execHandler = remoteHandler({ text: "hello", language: "en" });

  plugin.transcribe("/tmp/note.m4a");
  const curl = execCalls.find((c) => c.bin === "curl");
  assert(curl.args.every((x) => x.indexOf("language=") !== 0), "must not send language field, got " + JSON.stringify(curl.args));
});

test("remote: explicit lang arg wins over settings", () => {
  reset({ endpoint: "http://gpu:7891/transcribe", language: "ru" }, "macos");
  execHandler = remoteHandler({ text: "x", language: "de" });

  plugin.transcribe("/tmp/note.m4a", "de");
  const curl = execCalls.find((c) => c.bin === "curl");
  assert(curl.args.indexOf("language=de") >= 0, "explicit arg forwarded, got " + JSON.stringify(curl.args));
});

test("remote: daemon error body is surfaced", () => {
  reset({ endpoint: "http://gpu:7891/transcribe" }, "macos");
  execHandler = remoteHandler({ error: "bad audio" });

  const r = plugin.transcribe("/tmp/note.m4a");
  assert(r.error, "must surface error, got " + JSON.stringify(r));
  assert(/bad audio/.test(r.error), "includes daemon message, got " + r.error);
  assert(!r.text, "no text on failure");
});

test("remote: empty transcript is surfaced as an error (no silent empty result)", () => {
  reset({ endpoint: "http://gpu:7891/transcribe" }, "macos");
  execHandler = remoteHandler({ text: "", language: "nn" });

  const r = plugin.transcribe("/tmp/note.m4a");
  assert(r.error, "empty transcript surfaces error, got " + JSON.stringify(r));
  assert(/empty transcript/.test(r.error), "explains empty transcript, got " + r.error);
});

test("remote: curl transport failure is surfaced, no local fallback", () => {
  reset({ endpoint: "http://gpu:7891/transcribe" }, "macos");
  execHandler = (opts) => {
    if (opts.bin === "curl") return JSON.stringify({ error: "Connection refused" });
    return JSON.stringify({ code: 0 });
  };

  const r = plugin.transcribe("/tmp/note.m4a");
  assert(r.error, "transport failure surfaces error, got " + JSON.stringify(r));
  assert(/remote transcription failed/.test(r.error), "clear remote error, got " + r.error);
  const localBins = execCalls.filter((c) => /ffmpeg|whisper-cli|brew/.test(c.bin));
  assert(localBins.length === 0, "no silent local fallback, got " + JSON.stringify(localBins.map((c) => c.bin)));
});

test("remote: status is ready and glance shows the endpoint", () => {
  reset({ endpoint: "http://gpu:7891/transcribe" }, "macos");
  execHandler = () => JSON.stringify({ code: 0 });

  const s = plugin.transcribeStatus();
  assert(s.state === "ready", "remote status ready, got " + JSON.stringify(s));

  const view = plugin.renderGlance();
  assert(JSON.stringify(badgeLabels(view)) === JSON.stringify(["Remote"]), "remote badge, got " + JSON.stringify(view.nodes));
  assert(view.nodes.some((n) => n.kind === "keyVal" && n.key === "Endpoint" && n.value === "http://gpu:7891/transcribe"),
    "endpoint shown, got " + JSON.stringify(view.nodes));
  assert(JSON.stringify(buttonLabels(view)) === JSON.stringify(["Settings"]), "only settings button, got " + JSON.stringify(view.nodes));
});

// ── Run ────────────────────────────────────────────────────────────────
let failed = 0;

test("macOS: a Homebrew ffmpeg outside the plugin PATH is used by absolute path", () => {
  reset({ model: "small" }, "macos");
  // Installed where brew puts it, invisible to a runtime with no login PATH.
  files["/usr/local/bin/ffmpeg"] = "binary";
  files["/usr/local/bin/whisper-cli"] = "binary";
  files[DATA_DIR + "/transcriber/ggml-small.bin"] = "x".repeat(200000);
  execHandler = withSandbox((opts) => {
    if (basename(opts.bin) === "ffmpeg" && opts.bin.indexOf("/") === -1) {
      return JSON.stringify({ error: "not found" });
    }
    if (basename(opts.bin) === "whisper-cli" && opts.bin.indexOf("/") === -1) {
      return JSON.stringify({ error: "not found" });
    }
    if (basename(opts.bin) === "brew") return JSON.stringify({ error: "not found" });
    if (basename(opts.bin) === "whisper-cli") {
      const of = (opts.args || []).indexOf("-of");
      if (of >= 0) files[opts.args[of + 1] + ".json"] = whisperJson(["hello"]);
      return JSON.stringify({ code: 0 });
    }
    return JSON.stringify({ code: 0, stdout: "", stderr: "" });
  });
  files["/tmp/note.oga"] = "audio";
  plugin.transcribe("/tmp/note.oga");
  assert(
    execCalls.some((c) => c.bin === "/usr/local/bin/ffmpeg"),
    "ffmpeg must run by its absolute path, ran: " + execCalls.map((c) => c.bin).join(", "),
  );
  assert(
    !execCalls.some((c) => basename(c.bin) === "brew" && (c.args || [])[0] === "install"),
    "a binary that is already present must not trigger brew install",
  );
});

test("macOS: brew --prefix decides where an installed binary is looked for", () => {
  reset({ model: "small" }, "macos");
  files["/opt/custom/bin/ffmpeg"] = "binary";
  files["/opt/custom/bin/whisper-cli"] = "binary";
  files[DATA_DIR + "/transcriber/ggml-small.bin"] = "x".repeat(200000);
  execHandler = withSandbox((opts) => {
    if (opts.bin.indexOf("/") === -1 && basename(opts.bin) !== "brew") {
      return JSON.stringify({ error: "not found" });
    }
    if (basename(opts.bin) === "brew" && (opts.args || [])[0] === "--prefix") {
      return JSON.stringify({ code: 0, stdout: "/opt/custom\n", stderr: "" });
    }
    if (opts.bin === "curl") {
      const i = (opts.args || []).indexOf("-o");
      if (i >= 0) files[opts.args[i + 1]] = "x".repeat(200000);
      return JSON.stringify({ code: 0 });
    }
    if (basename(opts.bin) === "whisper-cli") {
      const of = (opts.args || []).indexOf("-of");
      if (of >= 0) files[opts.args[of + 1] + ".json"] = whisperJson(["hi"]);
      return JSON.stringify({ code: 0 });
    }
    return JSON.stringify({ code: 0, stdout: "", stderr: "" });
  });
  files["/tmp/note.oga"] = "audio";
  plugin.transcribe("/tmp/note.oga");
  // Before the fix this reached `brew install` for a binary that was already
  // there, because only the PATH probe and the plugin-local dir were consulted.
  assert(
    !execCalls.some((c) => (c.args || [])[0] === "install"),
    "binaries under brew's own prefix must be found, not reinstalled; ran: " + execCalls.map((c) => c.bin).join(", "),
  );
  assert(
    execCalls.some((c) => basename(c.bin) === "brew" && (c.args || [])[0] === "--prefix"),
    "brew's own prefix must be asked for rather than guessed",
  );
});

test("macOS: a genuinely missing ffmpeg names where it was looked for", () => {
  reset({ model: "small" }, "macos");
  execHandler = withSandbox(() => JSON.stringify({ error: "not found" }));
  files["/tmp/note.oga"] = "audio";
  const r = plugin.transcribe("/tmp/note.oga");
  const msg = (r && (r.error || r.text)) || "";
  assert(/looked in/i.test(msg), "the failure must be diagnosable, got " + JSON.stringify(r));
  assert(msg.indexOf("/usr/local/bin/ffmpeg") >= 0, "the standard prefixes must be named, got " + msg);
});

test("custom dictionary: Cyrillic & Latin longest-match-first, case-insensitive, word-boundary safe", () => {
  const dict = "в доме => в Domios\nв доме все => в Domios; дом -> Dom; domios os => Domios";
  reset({ endpoint: "http://gpu.local:7891/transcribe", dictionary: dict }, "windows");
  execHandler = () => JSON.stringify({
    code: 0,
    stdout: JSON.stringify({ text: "Да В доме все, но в доме сидишь и домик про DOMIOS OS" }),
    stderr: "",
  });
  const remote = plugin.transcribe("/tmp/note.oga");
  assert(
    remote.text === "Да в Domios, но в Domios сидишь и домик про Domios",
    "remote dictionary mismatch: " + JSON.stringify(remote),
  );

  // Also verify local whisper-cli path applies the exact same rules.
  reset({ dictionary: dict }, "macos");
  files[MODEL] = "ok";
  files[MODEL + ".done"] = "ok";
  execHandler = happyHandler(["Да в доме все, но в доме сидишь и домик"]);
  const local = plugin.transcribe("/tmp/note.oga");
  assert(
    local.text === "Да в Domios, но в Domios сидишь и домик",
    "local dictionary mismatch: " + JSON.stringify(local),
  );
});

test("custom dictionary: empty or malformed rules fail open safely and respect bounds", () => {
  reset({ endpoint: "http://gpu.local:7891/transcribe", dictionary: ";; no-arrow ;; => missingLeft ; missingRight => ; " + "x".repeat(129) + " => tooLong" }, "windows");
  execHandler = () => JSON.stringify({ code: 0, stdout: JSON.stringify({ text: "unchanged text" }), stderr: "" });
  const r = plugin.transcribe("/tmp/note.oga");
  assert(r.text === "unchanged text", "malformed rules must fail open: " + JSON.stringify(r));
});

test("custom dictionary: dictationLaunch writes sorted dictionary.json only when configured", () => {
  const root = DATA_DIR + "/transcriber/live-dictation";
  const model = root + "/parakeet-tdt-0.6b-v3-int8-1495e91b59d7";
  const setupModel = () => {
    files[model + "/.verified"] = "1495e91b59d7fc53ddca91f3431758ec99f8fa253fdb0e1e851be0f72b14b0f9";
    files[root + "/runtime-py312-sherpa-2.0.2/Scripts/python.exe"] = "";
    for (const asset of ["encoder.int8.onnx", "decoder.int8.onnx", "joiner.int8.onnx", "tokens.txt"]) files[model + "/" + asset] = "";
  };

  reset({ dictionary: "   ;; invalid-line " }, "windows");
  setupModel();
  const withoutDict = plugin.dictationLaunch();
  assert(withoutDict.state === "ready" && withoutDict.args.length === 2,
    "empty/malformed dictionary omits arg: " + JSON.stringify(withoutDict));

  reset({ dictionary: "в доме => в Domios; в доме все => в Domios\nдомиус -> Domios" }, "windows");
  setupModel();
  const withDict = plugin.dictationLaunch();
  const dictPath = root + "/dictionary.json";
  assert(withDict.state === "ready" && withDict.args.length === 3 && withDict.args[2] === dictPath,
    "configured dictionary passes dictionary.json path: " + JSON.stringify(withDict));
  const saved = JSON.parse(files[dictPath]);
  assert(JSON.stringify(saved) === JSON.stringify([
    ["в доме все", "в Domios"],
    ["в доме", "в Domios"],
    ["домиус", "Domios"],
  ]), "rules must be normalized and sorted longest-first: " + JSON.stringify(saved));
});

test("custom dictionary: structured [{ from, to }] array matches legacy string parity", () => {
  const structured = [
    { from: "в доме", to: "в Domios" },
    { from: "в доме все", to: "в Domios" },
    { from: "дом", to: "Dom" },
    { from: "domios os", to: "Domios" },
  ];
  reset({ endpoint: "http://gpu.local:7891/transcribe", dictionary: structured }, "windows");
  execHandler = () => JSON.stringify({
    code: 0,
    stdout: JSON.stringify({ text: "Да В доме все, но в доме сидишь и домик про DOMIOS OS" }),
    stderr: "",
  });
  const remote = plugin.transcribe("/tmp/note.oga");
  assert(
    remote.text === "Да в Domios, но в Domios сидишь и домик про Domios",
    "structured array remote dictionary mismatch: " + JSON.stringify(remote),
  );

  reset({ dictionary: structured }, "macos");
  files[MODEL] = "ok";
  files[MODEL + ".done"] = "ok";
  execHandler = happyHandler(["Да в доме все, но в доме сидишь и домик"]);
  const local = plugin.transcribe("/tmp/note.oga");
  assert(
    local.text === "Да в Domios, но в Domios сидишь и домик",
    "structured array local dictionary mismatch: " + JSON.stringify(local),
  );
});

test("custom dictionary: malformed array items fail open and dictationLaunch stages structured array", () => {
  const root = DATA_DIR + "/transcriber/live-dictation";
  const model = root + "/parakeet-tdt-0.6b-v3-int8-1495e91b59d7";
  const setupModel = () => {
    files[model + "/.verified"] = "1495e91b59d7fc53ddca91f3431758ec99f8fa253fdb0e1e851be0f72b14b0f9";
    files[root + "/runtime-py312-sherpa-2.0.2/Scripts/python.exe"] = "";
    for (const asset of ["encoder.int8.onnx", "decoder.int8.onnx", "joiner.int8.onnx", "tokens.txt"]) files[model + "/" + asset] = "";
  };

  reset({
    dictionary: [
      null,
      42,
      "bare-string",
      [],
      { from: "   ", to: "Domios" },
      { from: "ok", to: "" },
      { from: 123, to: "bad" },
      { from: "x".repeat(129), to: "tooLong" },
    ],
  }, "windows");
  setupModel();
  const emptyLaunch = plugin.dictationLaunch();
  assert(emptyLaunch.state === "ready" && emptyLaunch.args.length === 2,
    "all-malformed array must omit dictionary.json arg: " + JSON.stringify(emptyLaunch));

  reset({
    dictionary: [
      { from: "  в доме  ", to: "в Old" },
      null,
      { from: "в доме все", to: "в Domios" },
      { from: "В ДОМЕ", to: "в Domios" },
      { from: "домиус", to: "Domios" },
      { from: "bad", to: 99 },
    ],
  }, "windows");
  setupModel();
  const launch = plugin.dictationLaunch();
  const dictPath = root + "/dictionary.json";
  assert(launch.state === "ready" && launch.args.length === 3 && launch.args[2] === dictPath,
    "structured array passes dictionary.json path: " + JSON.stringify(launch));
  const saved = JSON.parse(files[dictPath]);
  assert(JSON.stringify(saved) === JSON.stringify([
    ["в доме все", "в Domios"],
    ["в доме", "в Domios"],
    ["домиус", "Domios"],
  ]), "structured array rules must dedupe, normalize, and sort longest-first: " + JSON.stringify(saved));
});

test("titlebarTray: manifest declares titlebarTray and trayStatus reports Parakeet/Whisper/device state", () => {
  assert(MANIFEST.capabilities.titlebarTray === true, "transcriber manifest must declare capabilities.titlebarTray");
  reset({}, "windows");
  execHandler = () => JSON.stringify({ error: "not found" });
  const setupTray = plugin.trayStatus();
  assert(setupTray.visible === true, "tray is visible");
  assert(setupTray.badge === "Setup" && setupTray.tone === "warn", "uninstalled state shows Setup/warn: " + JSON.stringify(setupTray));
  assert(setupTray.title === "Transcriber", "tray title");
  assert(setupTray.metrics.some(m => m.label === "Device" && m.value.includes("CPU")), "CPU device metric");
  assert(setupTray.actions.some(a => a.id === "install-whisper"), "offers Whisper install when uninstalled");
  assert(setupTray.actions.some(a => a.id === "refresh"), "offers refresh");

  // Remote GPU endpoint mode
  reset({ endpoint: "http://gpu-box:7891/transcribe", language: "ru" }, "windows");
  const remoteTray = plugin.trayStatus();
  assert(remoteTray.badge === "Remote" && remoteTray.tone === "ok", "remote mode shows Remote/ok");
  assert(remoteTray.metrics.some(m => m.label === "Device" && m.value === "Remote GPU"), "Remote GPU device metric");
  assert(!remoteTray.actions.some(a => a.id === "install-whisper"), "remote mode hides local Whisper install");
});

test("titlebarTray: quick toggle switches between installed Parakeet models and refresh clears notice", () => {
  reset({}, "windows");
  const root = DATA_DIR + "/transcriber/live-dictation";
  const v3 = root + "/parakeet-tdt-0.6b-v3-int8-1495e91b59d7";
  const v2 = root + "/parakeet-tdt-0.6b-v2-int8-6fc4426b54aa";
  files[root + "/runtime-py312-sherpa-2.0.2/Scripts/python.exe"] = "";
  files[v3 + "/.verified"] = "1495e91b59d7fc53ddca91f3431758ec99f8fa253fdb0e1e851be0f72b14b0f9";
  files[v2 + "/.verified"] = "6fc4426b54aa549a0019b8a75b8dea59164e71790a37ac56a045ad57f915f714";
  for (const asset of ["encoder.int8.onnx", "decoder.int8.onnx", "joiner.int8.onnx", "tokens.txt"]) {
    files[v3 + "/" + asset] = "";
    files[v2 + "/" + asset] = "";
  }
  files[MODEL] = "whisper-model";
  files[MODEL + ".done"] = "";
  execHandler = () => JSON.stringify({ code: 0, stdout: "", stderr: "" });

  const readyTray = plugin.trayStatus();
  assert(readyTray.badge === "STT" && readyTray.tone === "ok", "both Parakeet and Whisper ready shows STT/ok");
  assert(readyTray.items[0].title === "Parakeet TDT 0.6B v3", "starts on v3");
  assert(readyTray.actions.some(a => a.id === "toggle-model"), "offers quick switch when second Parakeet model is installed");

  const switched = plugin.trayAction("toggle-model");
  assert(switched.items[0].title === "Parakeet TDT 0.6B v2", "switched to v2");
  assert(switched.subtitle.includes("Parakeet TDT 0.6B v2"), "action notice reflects switch");

  const refreshed = plugin.trayAction("refresh");
  assert(refreshed.items[0].title === "Parakeet TDT 0.6B v2", "selection persisted after refresh");
  assert(!refreshed.subtitle.startsWith("Switched"), "refresh clears transient notice");
});

test("titlebarTray: install-whisper action bootstraps local Whisper and updates tray status", () => {
  reset({}, "macos");
  execHandler = withSandbox(installHandler());
  const installed = plugin.trayAction("install-whisper");
  assert(installed.badge === "small" && installed.tone === "ok", "after Whisper install badge shows model id: " + JSON.stringify(installed));
  assert(installed.subtitle.includes("ggml-small ready"), "install notice shown");
});

for (const [name, fn] of tests) {
  try { fn(); console.log(`✓ ${name}`); }
  catch (err) { failed += 1; console.error(`✗ ${name}`); console.error(err); }
}
console.log(`transcriber plugin: ${tests.length - failed}/${tests.length} passed`);
if (failed > 0) process.exit(1);
