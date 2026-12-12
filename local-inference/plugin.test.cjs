const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { attachHostIo } = require("../scripts/host-io-fixture.cjs");

const PLUGIN_DIR = __dirname;
const MANIFEST = JSON.parse(fs.readFileSync(path.join(PLUGIN_DIR, "plugin.json"), "utf8"));
const PACKAGE_JSON = JSON.parse(fs.readFileSync(path.join(PLUGIN_DIR, "package.json"), "utf8"));
const CHANNEL = JSON.parse(fs.readFileSync(path.join(PLUGIN_DIR, "..", "channel.json"), "utf8"));

function basename(bin) {
  return String(bin).split(/[\\/]/).pop();
}

function manifestAllowsExec(bin) {
  const base = basename(bin).toLowerCase();
  const stem = base.endsWith(".exe") ? base.slice(0, -4) : base;
  return MANIFEST.permissions.subprocess.allow.some((entry) => {
    const e = entry.toLowerCase();
    return e === bin.toLowerCase() || e === base || e === stem;
  });
}

function hostOfUrl(url) {
  const m = String(url).match(/^https?:\/\/(\[[0-9a-fA-F:]+\]|[^/:?#]+)(?::(\d+))?/);
  if (!m) return null;
  return { host: m[1].toLowerCase(), port: m[2] ? Number(m[2]) : null };
}

function manifestAllowsUrl(url, extraAllow = []) {
  const parsed = hostOfUrl(url);
  if (!parsed) return false;
  const allowList = [...MANIFEST.permissions.network.allow, ...extraAllow];
  return allowList.some((entry) => {
    const trimmed = String(entry).trim().toLowerCase();
    if (trimmed.startsWith("[")) {
      const close = trimmed.indexOf("]");
      const h = trimmed.slice(0, close + 1);
      const rest = trimmed.slice(close + 1);
      const p = rest.startsWith(":") ? Number(rest.slice(1)) : null;
      return h === parsed.host && (p === null || p === parsed.port);
    }
    const [h, pStr] = trimmed.split(":");
    const p = pStr ? Number(pStr) : null;
    return h === parsed.host && (p === null || p === parsed.port);
  });
}

function plain(value) {
  return JSON.parse(JSON.stringify(value));
}

function loadPlugin(opts = {}) {
  const platform = opts.platform || "windows";
  let settings = opts.settings || {};
  let clockMs = opts.startMs ?? 1796574000000;
  const extraNetworkAllow = opts.extraNetworkAllow || [];
  const execCalls = [];
  const fetchCalls = [];
  const onExec = opts.onExec || (() => ({ code: 1, stdout: "", stderr: "not mocked" }));
  const onFetch = opts.onFetch || (() => ({ error: "connection refused" }));

  const rawHost = {
    platform: () => platform,
    settingsJson: () => JSON.stringify(settings),
    homeDir: () => (platform === "windows" ? "C:/Users/Test" : "/home/test"),
    dataDir: () => (platform === "windows" ? "C:/Data" : "/data"),
    envGet: () => null,
    unixNow: () => Math.floor(clockMs / 1000),
    unixNowMs: () => clockMs,
    log: () => {},
    exec: (json) => {
      const req = JSON.parse(json);
      execCalls.push(req);
      if (!manifestAllowsExec(req.bin)) {
        return JSON.stringify({ error: "denied exec(" + req.bin + ")" });
      }
      return JSON.stringify(onExec(req));
    },
    fetch: (json) => {
      const req = JSON.parse(json);
      fetchCalls.push(req);
      if (!manifestAllowsUrl(req.url, extraNetworkAllow)) {
        return JSON.stringify({ error: "denied fetch(" + req.url + ")" });
      }
      return JSON.stringify(onFetch(req));
    },
  };

  const sandbox = {
    module: { exports: {} },
    host: attachHostIo(rawHost),
  };
  const bundle = fs.readFileSync(path.join(PLUGIN_DIR, "plugin.js"), "utf8");
  vm.runInNewContext(bundle, sandbox);
  return {
    plugin: sandbox.module.exports.default,
    execCalls,
    fetchCalls,
    advanceMs: (delta) => { clockMs += delta; },
    setSettings: (next) => { settings = next; },
  };
}

test("manifest, metadata, icon, README, and channel entry match host contract", () => {
  assert.equal(MANIFEST.id, "local-inference");
  assert.equal(MANIFEST.displayName, "Llama");
  assert.equal(MANIFEST.hostApi, 2);
  assert.equal(MANIFEST.minCodeterm, "1.24.0");
  assert.equal(MANIFEST.hostIoJobs, true);
  assert.deepEqual(MANIFEST.capabilities, { titlebarTray: true });
  assert.equal(MANIFEST.permissions.agentCommands, true);
  assert.deepEqual(MANIFEST.agentVerbs, [
    "status",
    "vram",
    "models",
    "start <name>",
    "stop <name>",
    "unload <name>",
    "check-updates",
  ]);
  for (const bin of ["nvidia-smi", "ollama", "llama-server", "powershell", "sh"]) {
    assert.ok(MANIFEST.permissions.subprocess.allow.includes(bin), `missing subprocess allow: ${bin}`);
  }
  assert.ok(MANIFEST.permissions.network.allow.includes("127.0.0.1"));
  assert.ok(MANIFEST.permissions.network.allow.includes("localhost"));
  assert.ok(MANIFEST.permissions.network.allow.includes("api.github.com"));
  assert.ok(MANIFEST.configHelp.includes("domios model-provider"));
  assert.equal(MANIFEST.version, PACKAGE_JSON.version);

  const channelEntry = CHANNEL.plugins.find((p) => p.id === "local-inference");
  assert.ok(channelEntry, "local-inference must be listed in channel.json");
  assert.equal(channelEntry.version, MANIFEST.version);
  assert.equal(channelEntry.minCodeterm, MANIFEST.minCodeterm);
  assert.equal(channelEntry.path, "local-inference");

  assert.equal(fs.existsSync(path.join(PLUGIN_DIR, MANIFEST.readme)), true);
  assert.equal(fs.existsSync(path.join(PLUGIN_DIR, MANIFEST.icon)), true);
  assert.equal(fs.existsSync(path.join(PLUGIN_DIR, MANIFEST.settingsSchema)), true);
  const readme = fs.readFileSync(path.join(PLUGIN_DIR, MANIFEST.readme), "utf8");
  assert.ok(readme.includes("domios model-provider add"));
  assert.ok(readme.includes("--reasoning-budget"));
  assert.ok(readme.includes("Qwen4"));
});

test("trayStatus reports VRAM badge, Ollama models, and running llama-server with context/VRAM details", () => {
  const { plugin } = loadPlugin({
    platform: "windows",
    settings: {
      ollamaUrl: "http://127.0.0.1:11434",
      llamaServers: [
        {
          name: "qwen4",
          url: "http://127.0.0.1:18084",
          launcher: "C:/Developer/local-ai/Start-Qwen4.ps1",
        },
      ],
    },
    onExec: (req) => {
      if (req.bin === "nvidia-smi") {
        // 14541 MiB = 14.2 GiB out of 24576 MiB (24.0 GiB) -> 59%
        return { code: 0, stdout: "14541, 24576, NVIDIA GeForce RTX 4090\n", stderr: "" };
      }
      return { code: 1, stdout: "", stderr: "unexpected" };
    },
    onFetch: (req) => {
      if (req.url === "http://127.0.0.1:11434/api/ps") {
        return {
          status: 200,
          body: JSON.stringify({
            models: [
              {
                name: "qwen3:8b",
                model: "qwen3:8b",
                size: 5153960755,
                size_vram: 5153960755,
                context_length: 32768,
                details: { quantization_level: "Q4_K_M" },
              },
            ],
          }),
        };
      }
      if (req.url === "http://127.0.0.1:18084/v1/models") {
        return {
          status: 200,
          body: JSON.stringify({
            data: [{ id: "qwen4-35b-a3b" }],
          }),
        };
      }
      if (req.url === "http://127.0.0.1:18084/props") {
        return {
          status: 200,
          body: JSON.stringify({
            default_generation_settings: { n_ctx: 262144 },
          }),
        };
      }
      return { error: "not mocked" };
    },
  });

  const tray = plugin.trayStatus();
  assert.equal(tray.visible, true);
  assert.equal(tray.badge, "14.2G");
  assert.equal(tray.tone, "ok");
  assert.equal(tray.title, "Llama");
  assert.ok(tray.subtitle.includes("RTX 4090"));
  assert.ok(!tray.subtitle.includes("14.2 / 24.0 GB"));
  assert.ok(tray.metrics.find(m => m.label === "VRAM").value.includes("14.2 / 24.0 GB"));
  assert.ok(tray.tooltip.includes("14.2 / 24.0 GB"));
  assert.ok(tray.tooltip.includes("2 models loaded"));

  assert.equal(tray.metrics.find((m) => m.label === "VRAM").value, "14.2 / 24.0 GB (59%)");
  assert.equal(tray.metrics.find((m) => m.label === "Active").value, "2 models");
  assert.equal(tray.metrics.find((m) => m.label === "Engines").value, "Ollama · llama-server");

  assert.equal(tray.items.length, 2);
  const ollamaItem = tray.items.find((i) => i.id === "ollama:qwen3:8b");
  assert.ok(ollamaItem);
  assert.ok(ollamaItem.detail.includes("4.8 GB VRAM"));
  assert.ok(ollamaItem.detail.includes("32k ctx"));
  assert.deepEqual(plain(ollamaItem.actions), [{ id: "unload", label: "Unload", tone: "warn" }]);

  const llamaItem = tray.items.find((i) => i.id === "llama:qwen4");
  assert.ok(llamaItem);
  assert.equal(llamaItem.title, "qwen4 (qwen4-35b-a3b)");
  assert.ok(llamaItem.detail.includes(":18084"));
  assert.ok(llamaItem.detail.includes("256k ctx"));
  assert.ok(llamaItem.detail.includes("Running"));
  assert.deepEqual(plain(llamaItem.actions), [{ id: "stop", label: "Stop", tone: "danger" }]);

  assert.equal(tray.actions.some((a) => a.id === "refresh"), false);
  assert.equal(tray.actions.some((a) => a.id === "check-updates"), false);
  const askGeneral = tray.actions.find((a) => a.id === "ask-general");
  assert.equal(askGeneral?.label, "Help pick a model");
  assert.deepEqual(plain(askGeneral.args), {
    prompt: "What local LLM models can I install and run well on this machine (NVIDIA GeForce RTX 4090, 14.2 / 24.0 GB (59%)) with llama.cpp or Ollama? Suggest concrete options and help me install one.",
  });
  assert.ok(tray.actions.some((a) => a.id === "unload-all"));
});

test("trayStatus keeps active models healthy green and idle muted regardless of VRAM fill", () => {
  const mk = (usedMiB, running) =>
    loadPlugin({
      platform: "linux",
      onExec: () => ({ code: 0, stdout: `${usedMiB}, 24576, RTX 4090\n`, stderr: "" }),
      onFetch: (req) =>
        running && req.url === "http://127.0.0.1:18084/v1/models"
          ? { status: 200, body: JSON.stringify({ data: [{ id: "qwen4-35b-a3b" }] }) }
          : { error: "refused" },
    }).plugin.trayStatus();

  assert.equal(mk(23000, true).tone, "ok"); // 94% with running model is normal healthy green
  assert.equal(mk(19660, false).tone, "muted"); // idle
  assert.equal(mk(1024, false).tone, "muted"); // 4% and 0 active models
});

test("graceful fallback on macOS (skips nvidia-smi) and Linux without GPU", () => {
  const mac = loadPlugin({
    platform: "macos",
    onFetch: (req) => {
      if (req.url === "http://127.0.0.1:11434/api/ps") {
        return { status: 200, body: JSON.stringify({ models: [{ name: "llama3.2:3b", size_vram: 2147483648 }] }) };
      }
      return { error: "refused" };
    },
  });
  const macTray = mac.plugin.trayStatus();
  assert.equal(mac.execCalls.length, 0, "macOS should not invoke nvidia-smi");
  assert.equal(macTray.badge, "1 model");
  assert.equal(macTray.tone, "ok");
  assert.ok(macTray.metrics.find((m) => m.label === "VRAM").value.includes("Unified memory"));

  const linuxNoGpu = loadPlugin({
    platform: "linux",
    onExec: () => ({ error: "spawn nvidia-smi: ENOENT" }),
    onFetch: () => ({ error: "refused" }),
  });
  const linuxTray = linuxNoGpu.plugin.trayStatus();
  assert.equal(linuxTray.visible, true);
  assert.equal(linuxTray.badge, "Idle");
  assert.equal(linuxTray.tone, "muted");
  assert.ok(linuxTray.metrics.find((m) => m.label === "VRAM").value.includes("No NVIDIA GPU"));
});

test("opportunistic default llama-server probe shows friendly idle guidance when offline and model when running", () => {
  const offline = loadPlugin({
    platform: "macos",
    onFetch: () => ({ error: "connection refused" }),
  }).plugin.trayStatus();
  assert.equal(offline.items.length, 1);
  assert.equal(offline.items[0].id, "empty");
  assert.equal(offline.items[0].tone, "muted");

  const online = loadPlugin({
    platform: "macos",
    onFetch: (req) => {
      if (req.url === "http://127.0.0.1:18084/v1/models") {
        return { status: 200, body: JSON.stringify({ data: [{ id: "qwen4-35b-a3b" }] }) };
      }
      return { error: "connection refused" };
    },
  }).plugin.trayStatus();
  assert.equal(online.items.length, 1);
  assert.equal(online.items[0].id, "llama:llama-server");
  assert.equal(online.items[0].title, "qwen4-35b-a3b");
});

test("trayAction start/stop/unload/unload-all/refresh manage llama-server and Ollama lifecycles", () => {
  let llamaRunning = false;
  let ollamaModels = [
    { name: "qwen3:8b", model: "qwen3:8b", size_vram: 4294967296, context_length: 16384 },
    { name: "nomic-embed-text", model: "nomic-embed-text", size_vram: 536870912, context_length: 8192 },
  ];

  const { plugin, execCalls, fetchCalls } = loadPlugin({
    platform: "windows",
    settings: {
      llamaServers: [
        {
          name: "qwen4",
          url: "http://127.0.0.1:18084",
          launcher: "C:/Developer/local-ai/Start-Qwen4.ps1",
          contextSize: 262144,
        },
      ],
    },
    onExec: (req) => {
      if (req.bin === "nvidia-smi") {
        return { code: 0, stdout: "4096, 24576, RTX 4090\n", stderr: "" };
      }
      if (req.bin === "powershell" && req.args.some((a) => a.includes("Win32_Process"))) {
        llamaRunning = true;
        return { code: 0, stdout: "", stderr: "" };
      }
      if (req.bin === "powershell" && req.args.includes("-Command")) {
        llamaRunning = false;
        return { code: 0, stdout: "STOPPED:1\n", stderr: "" };
      }
      return { code: 1, stdout: "", stderr: "unexpected" };
    },
    onFetch: (req) => {
      if (req.url === "http://127.0.0.1:11434/api/ps") {
        return { status: 200, body: JSON.stringify({ models: ollamaModels }) };
      }
      if (req.url === "http://127.0.0.1:11434/api/generate" && req.method === "POST") {
        const body = JSON.parse(req.body);
        if (body.keep_alive === 0) {
          ollamaModels = ollamaModels.filter((m) => m.name !== body.model);
        }
        return { status: 200, body: JSON.stringify({ done: true }) };
      }
      if (req.url === "http://127.0.0.1:18084/v1/models") {
        return llamaRunning
          ? { status: 200, body: JSON.stringify({ data: [{ id: "qwen4-35b-a3b" }] }) }
          : { error: "connection refused" };
      }
      return { error: "not found" };
    },
  });

  // Stopped configured server shows Start action
  const initial = plugin.trayStatus();
  const stoppedItem = initial.items.find((i) => i.id === "llama:qwen4");
  assert.ok(stoppedItem);
  assert.equal(stoppedItem.tone, "muted");
  assert.deepEqual(plain(stoppedItem.actions), [{ id: "start", label: "Start", tone: "accent" }]);

  // Start llama-server
  const afterStart = plugin.trayAction("start", "llama:qwen4");
  const startExec = execCalls.find((c) => c.bin === "powershell" && c.args.some((a) => a.includes("Win32_Process")));
  assert.ok(startExec);
  assert.equal(startExec.detach, true);
  assert.ok(startExec.args.some((a) => a.includes("C:/Developer/local-ai/Start-Qwen4.ps1")));
  assert.ok(afterStart.subtitle.includes("Started qwen4"));
  assert.equal(afterStart.items.find((i) => i.id === "llama:qwen4").tone, "ok");

  // Unload one Ollama model via HTTP keep_alive: 0
  const afterUnload = plugin.trayAction("unload", "ollama:qwen3:8b");
  assert.ok(fetchCalls.some((f) => f.url.endsWith("/api/generate") && JSON.parse(f.body).keep_alive === 0));
  assert.equal(afterUnload.items.some((i) => i.id === "ollama:qwen3:8b"), false);
  assert.equal(afterUnload.items.some((i) => i.id === "ollama:nomic-embed-text"), true);

  // Unload remaining Ollama models via unload-all
  const afterUnloadAll = plugin.trayAction("unload-all");
  assert.equal(afterUnloadAll.items.some((i) => i.id.startsWith("ollama:")), false);
  assert.ok(afterUnloadAll.subtitle.includes("Unloaded 1 Ollama model"));

  // Stop llama-server
  const afterStop = plugin.trayAction("stop", "llama:qwen4");
  assert.ok(afterStop.subtitle.includes("Stopped qwen4"));
  assert.equal(afterStop.items.find((i) => i.id === "llama:qwen4").tone, "muted");

  // Refresh refreshes state and checks engine updates simultaneously
  const afterRefresh = plugin.trayAction("refresh");
  assert.ok(afterRefresh.subtitle.includes("llama.cpp"));
  assert.equal(afterRefresh.metrics.find((m) => m.label === "VRAM").value, "4.0 / 24.0 GB (17%)");
});

test("unload falls back to `ollama stop` on localhost when HTTP unload fails", () => {
  const { plugin, execCalls } = loadPlugin({
    platform: "linux",
    onExec: (req) => {
      if (req.bin === "ollama" && req.args[0] === "stop" && req.args[1] === "qwen3:8b") {
        return { code: 0, stdout: "", stderr: "" };
      }
      return { error: "not found" };
    },
    onFetch: () => ({ error: "http timeout" }),
  });

  const out = plugin.onAgentCommand({ verb: "unload", args: ["qwen3:8b"] });
  assert.ok(out.result);
  assert.equal(JSON.parse(out.result).ok, true);
  assert.ok(execCalls.some((c) => c.bin === "ollama" && c.args[0] === "stop" && c.args[1] === "qwen3:8b"));
});

test("stop refuses to kill processes for remote Tailnet endpoints", () => {
  const { plugin, execCalls } = loadPlugin({
    platform: "linux",
    extraNetworkAllow: ["100.64.0.10:18084"],
    settings: {
      llamaServers: [{ name: "gpu-box", url: "http://100.64.0.10:18084" }],
    },
    onFetch: (req) => {
      if (req.url === "http://100.64.0.10:18084/v1/models") {
        return { status: 200, body: JSON.stringify({ data: [{ id: "qwen4" }] }) };
      }
      return { error: "refused" };
    },
  });

  const out = plugin.onAgentCommand({ verb: "stop", args: ["gpu-box"] });
  assert.ok(out.error.includes("Cannot locally stop remote endpoint"));
  assert.equal(execCalls.some((c) => c.bin === "sh"), false);
});

test("check-updates compares llama-server/ollama versions against GitHub release and handles offline calmly", () => {
  const online = loadPlugin({
    platform: "windows",
    settings: { llamaServerBin: "C:/Developer/local-ai/llama-b13007/llama-server.exe" },
    onExec: (req) => {
      if (req.bin.endsWith("llama-server.exe")) {
        return { code: 0, stdout: "", stderr: "version: 13007 (abcdef1)\nbuilt with MSVC\n" };
      }
      if (req.bin === "ollama") {
        return { code: 0, stdout: "ollama version is 0.6.4\n", stderr: "" };
      }
      return { code: 1, stdout: "", stderr: "" };
    },
    onFetch: (req) => {
      if (req.url === "https://api.github.com/repos/ggml-org/llama.cpp/releases/latest") {
        return {
          status: 200,
          body: JSON.stringify({
            tag_name: "b13150",
            html_url: "https://github.com/ggml-org/llama.cpp/releases/tag/b13150",
            published_at: "2026-12-01T00:00:00Z",
          }),
        };
      }
      return { error: "refused" };
    },
  });

  const res = JSON.parse(online.plugin.onAgentCommand({ verb: "check-updates", args: [] }).result);
  assert.equal(res.llamaCpp.installed.version, "b13007");
  assert.equal(res.llamaCpp.installed.buildNumber, 13007);
  assert.equal(res.llamaCpp.latest.online, true);
  assert.equal(res.llamaCpp.latest.tag, "b13150");
  assert.equal(res.llamaCpp.status, "update_available");
  assert.equal(res.ollama.version, "0.6.4");
  assert.ok(res.summary.includes("b13007 → b13150"));

  // Tray action surfaces update summary in subtitle
  const trayAfterCheck = online.plugin.trayAction("check-updates");
  assert.ok(trayAfterCheck.subtitle.includes("b13007 → b13150"));

  // Offline handling must never throw or return an agent error
  const offline = loadPlugin({
    platform: "linux",
    onExec: (req) => {
      if (req.bin === "llama-server") return { code: 0, stdout: "version: 13150 (fedcba9)\n", stderr: "" };
      if (req.bin === "ollama") return { error: "ENOENT" };
      return { code: 1, stdout: "", stderr: "" };
    },
    onFetch: () => ({ error: "network unreachable" }),
  });

  const offRes = JSON.parse(offline.plugin.onAgentCommand({ verb: "check-updates", args: [] }).result);
  assert.equal(offRes.llamaCpp.status, "offline");
  assert.equal(offRes.llamaCpp.latest.online, false);
  assert.equal(offRes.ollama.installed, false);
  assert.ok(offRes.summary.includes("offline"));
});

test("onAgentCommand supports status, vram, models, and validates args / unknown verbs", () => {
  const { plugin } = loadPlugin({
    platform: "windows",
    onExec: (req) => {
      if (req.bin === "nvidia-smi") return { code: 0, stdout: "8192, 24576, RTX 4090\n", stderr: "" };
      return { code: 1, stdout: "", stderr: "" };
    },
    onFetch: (req) => {
      if (req.url === "http://127.0.0.1:11434/api/ps") {
        return { status: 200, body: JSON.stringify({ models: [{ name: "qwen3:8b", size_vram: 5368709120 }] }) };
      }
      if (req.url === "http://127.0.0.1:11434/api/tags") {
        return { status: 200, body: JSON.stringify({ models: [{ name: "qwen3:8b" }, { name: "gemma3:12b" }] }) };
      }
      return { error: "refused" };
    },
  });

  const vram = JSON.parse(plugin.onAgentCommand({ verb: "vram", args: [] }).result);
  assert.equal(vram.available, true);
  assert.equal(vram.badge, "8.0G");

  const models = JSON.parse(plugin.onAgentCommand({ verb: "models", args: [] }).result);
  assert.deepEqual(models.ollama.installed, ["qwen3:8b", "gemma3:12b"]);
  assert.equal(models.ollama.active.length, 1);

  const status = JSON.parse(plugin.onAgentCommand({ verb: "status", args: [] }).result);
  assert.equal(status.activeModelCount, 1);

  assert.ok(plugin.onAgentCommand({ verb: "start", args: [] }).error);
  assert.ok(plugin.onAgentCommand({ verb: "stop", args: [] }).error);
  assert.ok(plugin.onAgentCommand({ verb: "unload", args: [] }).error);
  assert.ok(plugin.onAgentCommand({ verb: "bogus", args: [] }).error);
});

test("loopback probes use tight 600ms timeouts while remote Tailnet endpoints retain normal timeouts", () => {
  const local = loadPlugin({
    platform: "windows",
    onExec: () => ({ code: 0, stdout: "1024, 24576, RTX 4090\n", stderr: "" }),
    onFetch: () => ({ error: "connection refused" }),
  });
  local.plugin.trayStatus();
  const localOllama = local.fetchCalls.find((f) => f.url === "http://127.0.0.1:11434/api/ps");
  const localLlama = local.fetchCalls.find((f) => f.url === "http://127.0.0.1:18084/v1/models");
  assert.equal(localOllama.timeoutMs, 600);
  assert.equal(localLlama.timeoutMs, 600);
  assert.equal(local.execCalls[0].timeoutMs, 1500);

  const remote = loadPlugin({
    platform: "linux",
    extraNetworkAllow: ["100.64.0.10:11434", "100.64.0.10:18084"],
    settings: {
      ollamaUrl: "http://100.64.0.10:11434",
      llamaServers: [{ name: "remote-qwen4", url: "http://100.64.0.10:18084" }],
    },
    onExec: () => ({ error: "ENOENT" }),
    onFetch: () => ({ error: "timeout" }),
  });
  remote.plugin.trayStatus();
  const remoteOllama = remote.fetchCalls.find((f) => f.url === "http://100.64.0.10:11434/api/ps");
  const remoteLlama = remote.fetchCalls.find((f) => f.url === "http://100.64.0.10:18084/v1/models");
  assert.equal(remoteOllama.timeoutMs, 2500);
  assert.equal(remoteLlama.timeoutMs, 2000);
});

test("trayStatus caches probes for 5s TTL and invalidates on refresh, settings change, or expiry", () => {
  const { plugin, execCalls, fetchCalls, advanceMs, setSettings } = loadPlugin({
    platform: "windows",
    onExec: () => ({ code: 0, stdout: "2048, 24576, RTX 4090\n", stderr: "" }),
    onFetch: () => ({ error: "connection refused" }),
  });

  const vramExecs = () => execCalls.filter((c) => c.bin === "nvidia-smi").length;
  const localFetches = () => fetchCalls.filter((f) => f.url.startsWith("http://127.0.0.1")).length;

  // Cold call probes nvidia-smi + Ollama + llama-server
  plugin.trayStatus();
  assert.equal(vramExecs(), 1);
  assert.equal(localFetches(), 2);

  // Within 5s TTL: served from cache without re-probing
  advanceMs(4999);
  plugin.trayStatus();
  assert.equal(vramExecs(), 1);
  assert.equal(localFetches(), 2);

  // Explicit refresh bypasses cache AND checks engine updates simultaneously
  plugin.trayAction("refresh");
  assert.equal(vramExecs(), 2);
  assert.equal(localFetches(), 4);
  assert.ok(execCalls.some((c) => c.bin === "llama-server" && c.args.includes("--version")));
  assert.ok(execCalls.some((c) => c.bin === "ollama" && c.args.includes("--version")));
  assert.ok(fetchCalls.some((f) => f.url.includes("api.github.com/repos/ggml-org/llama.cpp")));

  // Settings change invalidates cache immediately
  advanceMs(500);
  setSettings({ showWhenIdle: false });
  plugin.trayStatus();
  assert.equal(vramExecs(), 3);
  assert.equal(localFetches(), 6);

  // After 5s TTL expires: re-probes
  advanceMs(5000);
  plugin.trayStatus();
  assert.equal(vramExecs(), 4);
  assert.equal(localFetches(), 8);
});
