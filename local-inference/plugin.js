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

// local-inference/src/plugin.ts
var plugin_exports = {};
__export(plugin_exports, {
  default: () => plugin_default
});
module.exports = __toCommonJS(plugin_exports);

// local-inference/src/types.ts
function osKind() {
  const p = String((typeof host !== "undefined" && host.platform ? host.platform() : "") || "").toLowerCase();
  if (p.indexOf("win") !== -1) return "windows";
  if (p.indexOf("mac") !== -1 || p.indexOf("darwin") !== -1 || p.indexOf("osx") !== -1) return "macos";
  return "linux";
}
function formatGiBFromMiB(mib) {
  const gib = mib / 1024;
  if (!Number.isFinite(gib) || gib <= 0) return "0.0";
  return gib.toFixed(1);
}
function formatCompactGiB(mib) {
  const gib = mib / 1024;
  if (!Number.isFinite(gib) || gib < 0.05) return "0G";
  return gib.toFixed(1) + "G";
}
function formatBytes(bytes) {
  if (typeof bytes !== "number" || !Number.isFinite(bytes) || bytes <= 0) return null;
  const gib = bytes / (1024 * 1024 * 1024);
  if (gib >= 0.1) return gib.toFixed(1) + " GB";
  const mib = bytes / (1024 * 1024);
  return Math.round(mib) + " MB";
}
function formatContext(ctx) {
  if (typeof ctx !== "number" || !Number.isFinite(ctx) || ctx <= 0) return null;
  if (ctx >= 1024 && ctx % 1024 === 0) return String(ctx / 1024) + "k ctx";
  if (ctx >= 1e3) return Math.round(ctx / 1024) + "k ctx";
  return String(ctx) + " ctx";
}
function parseHttpUrl(raw) {
  const trimmed = String(raw || "").trim();
  const match = trimmed.match(/^(https?):\/\/(\[[0-9a-fA-F:]+\]|[^/:?#]+)(?::(\d+))?(\/[^?#]*)?/);
  if (!match) return null;
  const scheme = match[1].toLowerCase();
  const host2 = match[2];
  const port = match[3] ? parseInt(match[3], 10) : null;
  if (port !== null && (!Number.isFinite(port) || port < 1 || port > 65535)) return null;
  const hostLower = host2.toLowerCase();
  const isLocal = hostLower === "127.0.0.1" || hostLower === "localhost" || hostLower === "[::1]";
  const pathPart = (match[4] || "").replace(/\/+$/, "");
  const origin = scheme + "://" + host2 + (port !== null ? ":" + String(port) : "");
  return {
    scheme,
    host: host2,
    port,
    isLocal,
    origin,
    normalizedBase: origin + pathPart
  };
}

// local-inference/src/gpu.ts
var NVIDIA_SMI_ARGS = [
  "--query-gpu=memory.used,memory.total,name",
  "--format=csv,noheader,nounits"
];
function parseNvidiaSmiOutput(stdout) {
  const lines = String(stdout || "").split(/\r?\n/).map((line) => line.trim()).filter((line) => line.length > 0);
  const gpus = [];
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const firstComma = line.indexOf(",");
    if (firstComma < 0) continue;
    const secondComma = line.indexOf(",", firstComma + 1);
    if (secondComma < 0) continue;
    const used = parseFloat(line.slice(0, firstComma).trim());
    const total = parseFloat(line.slice(firstComma + 1, secondComma).trim());
    const name = line.slice(secondComma + 1).trim();
    if (!Number.isFinite(used) || !Number.isFinite(total) || total <= 0) continue;
    const clampedUsed = Math.max(0, used);
    const percent = Math.min(100, Math.max(0, Math.round(clampedUsed / total * 100)));
    gpus.push({
      index: gpus.length,
      name: name || "NVIDIA GPU",
      usedMiB: Math.round(clampedUsed),
      totalMiB: Math.round(total),
      percent
    });
  }
  return gpus;
}
function unavailableVram(platform, reason) {
  return {
    available: false,
    platform,
    gpus: [],
    usedMiB: 0,
    totalMiB: 0,
    percent: 0,
    badge: null,
    summary: reason,
    reason
  };
}
function* inspectVram() {
  const platform = osKind();
  if (platform === "macos") {
    return unavailableVram(platform, "Unified memory (macOS)");
  }
  let res;
  try {
    res = yield* host.io.exec({
      bin: "nvidia-smi",
      args: NVIDIA_SMI_ARGS,
      timeoutMs: 1500
    });
  } catch (error) {
    return unavailableVram(platform, "nvidia-smi unavailable: " + String(error));
  }
  if (res.error || typeof res.code === "number" && res.code !== 0) {
    const detail = (res.stderr || res.error || "exit " + String(res.code)).trim();
    return unavailableVram(platform, detail ? "No NVIDIA GPU (" + detail.slice(0, 80) + ")" : "No NVIDIA GPU detected");
  }
  const gpus = parseNvidiaSmiOutput(res.stdout || "");
  if (gpus.length === 0) {
    return unavailableVram(platform, "No NVIDIA GPU detected");
  }
  let usedMiB = 0;
  let totalMiB = 0;
  for (let i = 0; i < gpus.length; i += 1) {
    usedMiB += gpus[i].usedMiB;
    totalMiB += gpus[i].totalMiB;
  }
  const percent = totalMiB > 0 ? Math.min(100, Math.round(usedMiB / totalMiB * 100)) : 0;
  const badge = formatCompactGiB(usedMiB);
  const summary = formatGiBFromMiB(usedMiB) + " / " + formatGiBFromMiB(totalMiB) + " GB (" + String(percent) + "%)";
  return {
    available: true,
    platform,
    gpus,
    usedMiB,
    totalMiB,
    percent,
    badge,
    summary
  };
}

// local-inference/src/llama.ts
var DEFAULT_LLAMA_SERVER_URL = "http://127.0.0.1:18084";
function normalizeLlamaBaseUrl(raw) {
  const parsed = parseHttpUrl(raw);
  if (!parsed) return raw.trim().replace(/\/+$/, "");
  return parsed.normalizedBase.replace(/\/v1\/models$/, "").replace(/\/v1$/, "");
}
function parsePositiveInt(value) {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) return Math.round(value);
  if (typeof value === "string" && /^\d+$/.test(value.trim())) {
    const n = parseInt(value.trim(), 10);
    return n > 0 ? n : null;
  }
  return null;
}
function parseLlamaModelsBody(body) {
  let parsed;
  try {
    parsed = JSON.parse(body);
  } catch {
    return [];
  }
  const list = Array.isArray(parsed?.data) ? parsed.data : Array.isArray(parsed?.models) ? parsed.models : [];
  const models = [];
  for (let i = 0; i < list.length; i += 1) {
    const item = list[i];
    if (!item || typeof item !== "object") continue;
    const id = typeof item.id === "string" && item.id.trim().length > 0 ? item.id.trim() : "";
    if (!id) continue;
    const ctx = parsePositiveInt(item.n_ctx) ?? parsePositiveInt(item.context_length) ?? parsePositiveInt(item.max_model_len) ?? parsePositiveInt(item.meta?.n_ctx_train) ?? parsePositiveInt(item.meta?.context_length);
    models.push({ id, contextLength: ctx });
  }
  return models;
}
function parseLlamaPropsContext(body) {
  try {
    const parsed = JSON.parse(body);
    return parsePositiveInt(parsed?.default_generation_settings?.n_ctx) ?? parsePositiveInt(parsed?.n_ctx);
  } catch {
    return null;
  }
}
var LOCAL_LLAMA_PROBE_TIMEOUT_MS = 600;
var REMOTE_LLAMA_PROBE_TIMEOUT_MS = 2e3;
var LOCAL_LLAMA_PROPS_TIMEOUT_MS = 500;
var REMOTE_LLAMA_PROPS_TIMEOUT_MS = 1200;
function* inspectLlamaServer(config) {
  const baseUrl = normalizeLlamaBaseUrl(config.url || DEFAULT_LLAMA_SERVER_URL);
  const parsed = parseHttpUrl(baseUrl);
  const configuredCtx = parsePositiveInt(config.contextSize);
  const launcher = typeof config.launcher === "string" && config.launcher.trim().length > 0 ? config.launcher.trim() : null;
  const base = {
    name: String(config.name || "llama-server").trim() || "llama-server",
    url: baseUrl,
    port: parsed?.port ?? null,
    isLocal: parsed?.isLocal ?? false,
    configured: !config.implicit,
    hasLauncher: launcher !== null || Array.isArray(config.args) && config.args.length > 0,
    launcher,
    running: false,
    models: [],
    contextLength: configuredCtx
  };
  const isLocal = parsed?.isLocal ?? false;
  let res;
  try {
    res = yield* host.io.fetch({
      url: baseUrl + "/v1/models",
      method: "GET",
      timeoutMs: isLocal ? LOCAL_LLAMA_PROBE_TIMEOUT_MS : REMOTE_LLAMA_PROBE_TIMEOUT_MS
    });
  } catch (error) {
    return { ...base, error: String(error) };
  }
  if (res.error) {
    return { ...base, error: res.error };
  }
  if (typeof res.status !== "number" || res.status < 200 || res.status >= 300) {
    return { ...base, error: "HTTP " + String(res.status ?? "unknown") };
  }
  const models = parseLlamaModelsBody(res.body || "");
  let liveCtx = null;
  try {
    const propsRes = yield* host.io.fetch({
      url: baseUrl + "/props",
      method: "GET",
      timeoutMs: isLocal ? LOCAL_LLAMA_PROPS_TIMEOUT_MS : REMOTE_LLAMA_PROPS_TIMEOUT_MS
    });
    if (!propsRes.error && propsRes.status === 200 && propsRes.body) {
      liveCtx = parseLlamaPropsContext(propsRes.body);
    }
  } catch {
  }
  const modelCtx = models.length > 0 ? models[0].contextLength : null;
  const effectiveCtx = liveCtx ?? modelCtx ?? configuredCtx;
  if (liveCtx !== null) {
    for (let i = 0; i < models.length; i += 1) {
      if (models[i].contextLength === null) models[i].contextLength = liveCtx;
    }
  }
  return {
    ...base,
    running: true,
    models,
    contextLength: effectiveCtx
  };
}
function* startLlamaServer(config, globalBin) {
  const name = String(config.name || "llama-server").trim() || "llama-server";
  const launcher = typeof config.launcher === "string" ? config.launcher.trim() : "";
  if (launcher.length > 0) {
    const platform = osKind();
    const isPs1 = /\.ps1$/i.test(launcher) || platform === "windows" && !/\.sh$/i.test(launcher);
    const bin = isPs1 ? "powershell" : "sh";
    const escapedLauncher = launcher.replace(/'/g, "''");
    const args = isPs1 ? [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      `Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = 'powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "${escapedLauncher}"' } | Out-Null`
    ] : [launcher];
    let res;
    try {
      res = yield* host.io.exec({
        bin,
        args,
        detach: true,
        timeoutMs: 5e3
      });
    } catch (error) {
      return { ok: false, message: "Failed to start " + name + ": " + String(error) };
    }
    if (res.error || typeof res.code === "number" && res.code !== 0) {
      const err = (res.stderr || res.error || "exit " + String(res.code)).trim();
      return { ok: false, message: "Failed to start " + name + ": " + err };
    }
    return { ok: true, message: "Started " + name + " via " + launcher };
  }
  if (Array.isArray(config.args) && config.args.length > 0) {
    const bin = (config.llamaServerBin || globalBin || "llama-server").trim() || "llama-server";
    let res;
    try {
      res = yield* host.io.exec({
        bin,
        args: config.args,
        detach: true,
        timeoutMs: 5e3
      });
    } catch (error) {
      return { ok: false, message: "Failed to start " + name + ": " + String(error) };
    }
    if (res.error || typeof res.code === "number" && res.code !== 0) {
      const err = (res.stderr || res.error || "exit " + String(res.code)).trim();
      return { ok: false, message: "Failed to start " + name + ": " + err };
    }
    return { ok: true, message: "Started " + name + " (" + bin + ")" };
  }
  return {
    ok: false,
    message: "No launcher configured for " + name + ". Set `launcher` (e.g. C:/Developer/local-ai/Start-Qwen4.ps1) in local-inference settings."
  };
}
function* stopLlamaServer(config) {
  const name = String(config.name || "llama-server").trim() || "llama-server";
  const baseUrl = normalizeLlamaBaseUrl(config.url || DEFAULT_LLAMA_SERVER_URL);
  const parsed = parseHttpUrl(baseUrl);
  if (!parsed || !parsed.isLocal) {
    return {
      ok: false,
      message: "Cannot locally stop remote endpoint " + name + " (" + baseUrl + ")."
    };
  }
  const port = parsed.port;
  if (!port || !Number.isInteger(port) || port < 1 || port > 65535) {
    return { ok: false, message: "Endpoint " + name + " has no explicit port to stop." };
  }
  const platform = osKind();
  let res;
  if (platform === "windows") {
    const script = "$ErrorActionPreference='Stop';$pids = @(Get-NetTCPConnection -LocalPort " + String(port) + " -State Listen -ErrorAction SilentlyContinue | Select-Object -ExpandProperty OwningProcess -Unique);if (-not $pids.Count) { Write-Output 'NOT_RUNNING'; exit 0 };$stopped = 0;foreach ($p in $pids) {  $proc = Get-Process -Id $p -ErrorAction SilentlyContinue;  if ($proc -and $proc.ProcessName -match 'llama') { Stop-Process -Id $p -Force; $stopped++ }};if ($stopped -eq 0) { Write-Error 'Listener on port " + String(port) + " is not llama-server'; exit 2 };Write-Output ('STOPPED:' + $stopped)";
    try {
      res = yield* host.io.exec({
        bin: "powershell",
        args: ["-NoProfile", "-Command", script],
        timeoutMs: 8e3
      });
    } catch (error) {
      return { ok: false, message: "Failed to stop " + name + ": " + String(error) };
    }
  } else {
    const cmd = "pids=$(lsof -tiTCP:" + String(port) + ` -sTCP:LISTEN 2>/dev/null || true); if [ -z "$pids" ]; then echo NOT_RUNNING; exit 0; fi; stopped=0; for p in $pids; do   comm=$(ps -p "$p" -o comm= 2>/dev/null || true);   case "$comm" in *llama*) kill "$p" 2>/dev/null && stopped=$((stopped+1)) ;; esac; done; if [ "$stopped" -eq 0 ]; then echo 'Listener on port ` + String(port) + " is not llama-server' >&2; exit 2; fi; echo STOPPED:$stopped";
    try {
      res = yield* host.io.exec({
        bin: "sh",
        args: ["-c", cmd],
        timeoutMs: 8e3
      });
    } catch (error) {
      return { ok: false, message: "Failed to stop " + name + ": " + String(error) };
    }
  }
  if (res.error || typeof res.code === "number" && res.code !== 0) {
    const err = (res.stderr || res.error || "exit " + String(res.code)).trim();
    return { ok: false, message: "Failed to stop " + name + ": " + err };
  }
  const out = String(res.stdout || "").trim();
  if (out.indexOf("NOT_RUNNING") !== -1) {
    return { ok: true, message: name + " was already stopped (port " + String(port) + ")" };
  }
  return { ok: true, message: "Stopped " + name + " (port " + String(port) + ")" };
}

// local-inference/src/ollama.ts
var DEFAULT_OLLAMA_URL = "http://127.0.0.1:11434";
function normalizeOllamaBaseUrl(raw) {
  const parsed = parseHttpUrl(raw || DEFAULT_OLLAMA_URL);
  if (!parsed) return DEFAULT_OLLAMA_URL;
  return parsed.normalizedBase.replace(/\/api\/(ps|tags|generate)$/, "").replace(/\/v1$/, "");
}
function asPositiveNumber(value) {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null;
}
function parseOllamaPsBody(body) {
  let parsed;
  try {
    parsed = JSON.parse(body);
  } catch {
    return [];
  }
  if (!parsed || !Array.isArray(parsed.models)) return [];
  const out = [];
  for (let i = 0; i < parsed.models.length; i += 1) {
    const entry = parsed.models[i];
    if (!entry || typeof entry !== "object") continue;
    const name = typeof entry.name === "string" && entry.name.trim().length > 0 ? entry.name.trim() : typeof entry.model === "string" && entry.model.trim().length > 0 ? entry.model.trim() : "";
    if (!name) continue;
    const model = typeof entry.model === "string" && entry.model.trim().length > 0 ? entry.model.trim() : name;
    const details = entry.details && typeof entry.details === "object" ? entry.details : void 0;
    out.push({
      name,
      model,
      sizeBytes: asPositiveNumber(entry.size),
      vramBytes: asPositiveNumber(entry.size_vram),
      contextLength: asPositiveNumber(entry.context_length),
      quantization: typeof details?.quantization_level === "string" ? details.quantization_level : null,
      parameterSize: typeof details?.parameter_size === "string" ? details.parameter_size : null,
      expiresAt: typeof entry.expires_at === "string" ? entry.expires_at : null
    });
  }
  return out;
}
var LOCAL_PROBE_TIMEOUT_MS = 600;
var REMOTE_PROBE_TIMEOUT_MS = 2500;
function probeTimeoutMs(baseUrl) {
  const parsed = parseHttpUrl(baseUrl);
  return parsed && parsed.isLocal ? LOCAL_PROBE_TIMEOUT_MS : REMOTE_PROBE_TIMEOUT_MS;
}
function* inspectOllama(rawBaseUrl) {
  const baseUrl = normalizeOllamaBaseUrl(rawBaseUrl);
  let res;
  try {
    res = yield* host.io.fetch({
      url: baseUrl + "/api/ps",
      method: "GET",
      timeoutMs: probeTimeoutMs(baseUrl)
    });
  } catch (error) {
    return { url: baseUrl, reachable: false, models: [], error: String(error) };
  }
  if (res.error) {
    return { url: baseUrl, reachable: false, models: [], error: res.error };
  }
  if (typeof res.status !== "number" || res.status < 200 || res.status >= 300) {
    return {
      url: baseUrl,
      reachable: false,
      models: [],
      error: "HTTP " + String(res.status ?? "unknown")
    };
  }
  return {
    url: baseUrl,
    reachable: true,
    models: parseOllamaPsBody(res.body || "")
  };
}
function* listOllamaInstalledModels(rawBaseUrl) {
  const baseUrl = normalizeOllamaBaseUrl(rawBaseUrl);
  let res;
  try {
    res = yield* host.io.fetch({
      url: baseUrl + "/api/tags",
      method: "GET",
      timeoutMs: probeTimeoutMs(baseUrl)
    });
  } catch {
    return [];
  }
  if (res.error || typeof res.status !== "number" || res.status < 200 || res.status >= 300) return [];
  try {
    const parsed = JSON.parse(res.body || "{}");
    if (!Array.isArray(parsed.models)) return [];
    const names = [];
    for (let i = 0; i < parsed.models.length; i += 1) {
      const name = parsed.models[i]?.name;
      if (typeof name === "string" && name.trim().length > 0) names.push(name.trim());
    }
    return names;
  } catch {
    return [];
  }
}
function* unloadOllamaModel(rawBaseUrl, modelName) {
  const name = String(modelName || "").trim();
  if (!name) return { ok: false, message: "Model name is required to unload." };
  const baseUrl = normalizeOllamaBaseUrl(rawBaseUrl);
  let httpErr = "";
  try {
    const res = yield* host.io.fetch({
      url: baseUrl + "/api/generate",
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model: name, keep_alive: 0, prompt: "" }),
      timeoutMs: 1e4
    });
    if (!res.error && typeof res.status === "number" && res.status >= 200 && res.status < 300) {
      return { ok: true, message: "Unloaded Ollama model " + name };
    }
    httpErr = res.error || "HTTP " + String(res.status ?? "error");
  } catch (error) {
    httpErr = String(error);
  }
  const parsed = parseHttpUrl(baseUrl);
  if (parsed && parsed.isLocal) {
    let execRes;
    try {
      execRes = yield* host.io.exec({
        bin: "ollama",
        args: ["stop", name],
        timeoutMs: 1e4
      });
    } catch (error) {
      return { ok: false, message: "Failed to unload " + name + ": " + httpErr + "; cli: " + String(error) };
    }
    if (!execRes.error && (execRes.code === void 0 || execRes.code === 0)) {
      return { ok: true, message: "Unloaded Ollama model " + name };
    }
    const cliErr = (execRes.stderr || execRes.error || "exit " + String(execRes.code)).trim();
    return { ok: false, message: "Failed to unload " + name + ": " + cliErr };
  }
  return { ok: false, message: "Failed to unload " + name + " via " + baseUrl + ": " + httpErr };
}
function* startOllamaModel(rawBaseUrl, modelName) {
  const name = String(modelName || "").trim();
  if (!name) return { ok: false, message: "Model name is required to start." };
  const baseUrl = normalizeOllamaBaseUrl(rawBaseUrl);
  try {
    const res = yield* host.io.fetch({
      url: baseUrl + "/api/generate",
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model: name, keep_alive: "10m", prompt: "" }),
      timeoutMs: 3e4
    });
    if (!res.error && typeof res.status === "number" && res.status >= 200 && res.status < 300) {
      return { ok: true, message: "Loaded Ollama model " + name };
    }
    const err = res.error || (res.body ? res.body.slice(0, 160) : "HTTP " + String(res.status ?? "error"));
    return { ok: false, message: "Failed to load Ollama model " + name + ": " + err };
  } catch (error) {
    return { ok: false, message: "Failed to load Ollama model " + name + ": " + String(error) };
  }
}

// local-inference/src/updates.ts
var LLAMA_CPP_LATEST_RELEASE_URL = "https://api.github.com/repos/ggml-org/llama.cpp/releases/latest";
function parseLlamaBuildNumber(text) {
  const s = String(text || "");
  const verMatch = s.match(/version:\s*b?(\d+)/i);
  if (verMatch) {
    const n = parseInt(verMatch[1], 10);
    return { version: "b" + String(n), buildNumber: n };
  }
  const tagMatch = s.match(/\bb(\d{3,6})\b/i);
  if (tagMatch) {
    const n = parseInt(tagMatch[1], 10);
    return { version: "b" + String(n), buildNumber: n };
  }
  const trimmed = s.split(/\r?\n/).map((l) => l.trim()).find((l) => l.length > 0) || null;
  return { version: trimmed ? trimmed.slice(0, 64) : null, buildNumber: null };
}
function parseOllamaVersion(text) {
  const s = String(text || "");
  const m = s.match(/ollama version is\s+([0-9][0-9A-Za-z._-]*)/i);
  if (m) return m[1];
  const semver = s.match(/\bv?(\d+\.\d+\.\d+(?:[-+][0-9A-Za-z._-]+)?)\b/);
  if (semver) return semver[1];
  return null;
}
function* probeLlamaVersion(llamaBin) {
  const bin = (llamaBin || "llama-server").trim() || "llama-server";
  let res;
  try {
    res = yield* host.io.exec({
      bin,
      args: ["--version"],
      timeoutMs: 4e3
    });
  } catch (error) {
    return { installed: false, version: null, buildNumber: null, error: String(error) };
  }
  if (res.error) {
    return { installed: false, version: null, buildNumber: null, error: res.error };
  }
  const combined = ((res.stdout || "") + "\n" + (res.stderr || "")).trim();
  if (typeof res.code === "number" && res.code !== 0 && !combined) {
    return { installed: false, version: null, buildNumber: null, error: "exit " + String(res.code) };
  }
  const parsed = parseLlamaBuildNumber(combined);
  return {
    installed: true,
    version: parsed.version,
    buildNumber: parsed.buildNumber,
    raw: combined.slice(0, 200)
  };
}
function* probeOllamaVersion() {
  let res;
  try {
    res = yield* host.io.exec({
      bin: "ollama",
      args: ["--version"],
      timeoutMs: 4e3
    });
  } catch (error) {
    return { installed: false, version: null, buildNumber: null, error: String(error) };
  }
  if (res.error) {
    return { installed: false, version: null, buildNumber: null, error: res.error };
  }
  const combined = ((res.stdout || "") + "\n" + (res.stderr || "")).trim();
  if (typeof res.code === "number" && res.code !== 0 && !combined) {
    return { installed: false, version: null, buildNumber: null, error: "exit " + String(res.code) };
  }
  const version = parseOllamaVersion(combined);
  return {
    installed: true,
    version,
    buildNumber: null,
    raw: combined.slice(0, 200)
  };
}
function* fetchLatestLlamaRelease() {
  let res;
  try {
    res = yield* host.io.fetch({
      url: LLAMA_CPP_LATEST_RELEASE_URL,
      method: "GET",
      headers: {
        Accept: "application/vnd.github+json",
        "User-Agent": "domios-local-inference"
      },
      timeoutMs: 5e3
    });
  } catch (error) {
    return {
      online: false,
      tag: null,
      buildNumber: null,
      url: null,
      publishedAt: null,
      error: "Offline: " + String(error)
    };
  }
  if (res.error) {
    return {
      online: false,
      tag: null,
      buildNumber: null,
      url: null,
      publishedAt: null,
      error: "Offline: " + res.error
    };
  }
  if (typeof res.status !== "number" || res.status < 200 || res.status >= 300) {
    return {
      online: false,
      tag: null,
      buildNumber: null,
      url: null,
      publishedAt: null,
      error: "GitHub API returned HTTP " + String(res.status ?? "unknown")
    };
  }
  try {
    const data = JSON.parse(res.body || "{}");
    const tag = typeof data.tag_name === "string" && data.tag_name.trim().length > 0 ? data.tag_name.trim() : null;
    const parsed = tag ? parseLlamaBuildNumber(tag) : { buildNumber: null };
    return {
      online: true,
      tag,
      buildNumber: parsed.buildNumber,
      url: typeof data.html_url === "string" ? data.html_url : null,
      publishedAt: typeof data.published_at === "string" ? data.published_at : null
    };
  } catch {
    return {
      online: false,
      tag: null,
      buildNumber: null,
      url: null,
      publishedAt: null,
      error: "Invalid GitHub release payload"
    };
  }
}
function* checkEngineUpdates(llamaBin) {
  const installedLlama = yield* probeLlamaVersion(llamaBin);
  const installedOllama = yield* probeOllamaVersion();
  const latestLlama = yield* fetchLatestLlamaRelease();
  let status = "unknown";
  if (!installedLlama.installed) {
    status = "not_installed";
  } else if (!latestLlama.online || !latestLlama.tag) {
    status = "offline";
  } else if (installedLlama.buildNumber !== null && latestLlama.buildNumber !== null) {
    status = installedLlama.buildNumber >= latestLlama.buildNumber ? "up_to_date" : "update_available";
  } else if (installedLlama.version && latestLlama.tag) {
    status = installedLlama.version === latestLlama.tag ? "up_to_date" : "update_available";
  }
  const parts = [];
  if (status === "update_available") {
    parts.push("llama.cpp update: " + (installedLlama.version || "installed") + " \u2192 " + (latestLlama.tag || "latest"));
  } else if (status === "up_to_date") {
    parts.push("llama.cpp up to date (" + (installedLlama.version || latestLlama.tag || "ok") + ")");
  } else if (status === "offline") {
    parts.push("llama.cpp " + (installedLlama.version || "installed") + " (offline \u2014 GitHub unreachable)");
  } else if (status === "not_installed") {
    parts.push("llama.cpp not installed" + (latestLlama.tag ? " (latest " + latestLlama.tag + ")" : ""));
  } else {
    parts.push("llama.cpp " + (installedLlama.version || "unknown"));
  }
  if (installedOllama.installed) {
    parts.push("Ollama " + (installedOllama.version || "installed"));
  } else {
    parts.push("Ollama not installed");
  }
  return {
    llamaCpp: {
      installed: installedLlama,
      latest: latestLlama,
      status
    },
    ollama: installedOllama,
    summary: parts.join(" \xB7 ")
  };
}

// local-inference/src/plugin.ts
var TRAY_CACHE_TTL_MS = 5e3;
var lastNotice = null;
var lastUpdateCheck = null;
var cachedTraySnapshot = null;
function nowMs() {
  return typeof host !== "undefined" && typeof host.unixNowMs === "function" ? host.unixNowMs() : 0;
}
function invalidateTrayCache() {
  cachedTraySnapshot = null;
}
function readSettingsRaw() {
  try {
    return host.settingsJson() || "";
  } catch {
    return "";
  }
}
function readSettings(raw) {
  try {
    const parsed = JSON.parse(raw !== void 0 ? raw : readSettingsRaw());
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}
function resolveLlamaConfigs(settings) {
  const configured = [];
  if (Array.isArray(settings.llamaServers)) {
    for (let i = 0; i < settings.llamaServers.length; i += 1) {
      const entry = settings.llamaServers[i];
      if (!entry || typeof entry !== "object") continue;
      const url = typeof entry.url === "string" ? entry.url.trim() : "";
      const name = typeof entry.name === "string" ? entry.name.trim() : "";
      if (!url && !name) continue;
      configured.push({
        name: name || "llama-" + String(i + 1),
        url: url || DEFAULT_LLAMA_SERVER_URL,
        launcher: typeof entry.launcher === "string" ? entry.launcher.trim() : void 0,
        contextSize: entry.contextSize,
        llamaServerBin: typeof entry.llamaServerBin === "string" ? entry.llamaServerBin.trim() : void 0,
        args: Array.isArray(entry.args) ? entry.args.filter((a) => typeof a === "string") : void 0,
        implicit: false
      });
    }
  }
  if (configured.length > 0) return configured;
  return [
    {
      name: "llama-server",
      url: DEFAULT_LLAMA_SERVER_URL,
      implicit: true
    }
  ];
}
function* collectSnapshot(settings) {
  const vram = yield* inspectVram();
  const ollama = yield* inspectOllama(settings.ollamaUrl);
  const configs = resolveLlamaConfigs(settings);
  const llamaServers = [];
  for (let i = 0; i < configs.length; i += 1) {
    llamaServers.push(yield* inspectLlamaServer(configs[i]));
  }
  return { vram, ollama, llamaServers };
}
function countActiveModels(snapshot) {
  let total = snapshot.ollama.models.length;
  for (let i = 0; i < snapshot.llamaServers.length; i += 1) {
    const server = snapshot.llamaServers[i];
    if (!server.running) continue;
    total += server.models.length > 0 ? server.models.length : 1;
  }
  return total;
}
function trayTone(_snapshot, activeCount) {
  if (activeCount > 0) return "ok";
  return "muted";
}
function buildOllamaItemDetail(model) {
  const parts = ["Ollama"];
  const vram = formatBytes(model.vramBytes ?? model.sizeBytes);
  if (vram) parts.push(vram + (model.vramBytes ? " VRAM" : ""));
  const ctx = formatContext(model.contextLength);
  if (ctx) parts.push(ctx);
  if (model.quantization) parts.push(model.quantization);
  return parts.join(" \xB7 ");
}
function buildLlamaItemDetail(server) {
  const parts = ["llama-server"];
  if (server.port !== null) parts.push(":" + String(server.port));
  const ctx = formatContext(server.contextLength);
  if (ctx) parts.push(ctx);
  parts.push(server.running ? "Running" : "Stopped");
  return parts.join(" \xB7 ");
}
function buildTrayStatus(snapshot, settings) {
  const activeCount = countActiveModels(snapshot);
  const tone = trayTone(snapshot, activeCount);
  const hasConfiguredLlama = snapshot.llamaServers.some((s) => s.configured);
  const showWhenIdle = settings.showWhenIdle !== false;
  const visible = showWhenIdle || activeCount > 0 || snapshot.vram.available || hasConfiguredLlama;
  let badge = "Idle";
  if (snapshot.vram.available && snapshot.vram.badge) {
    badge = snapshot.vram.badge;
  } else if (activeCount > 0) {
    badge = activeCount === 1 ? "1 model" : String(activeCount) + " models";
  }
  const engineLabels = [];
  if (snapshot.ollama.reachable) engineLabels.push("Ollama");
  if (snapshot.llamaServers.some((s) => s.running)) engineLabels.push("llama-server");
  const gpuLabel = snapshot.vram.gpus.length === 1 ? snapshot.vram.gpus[0].name : snapshot.vram.gpus.length > 1 ? String(snapshot.vram.gpus.length) + " GPUs" : null;
  const tooltipParts = [];
  if (snapshot.vram.available) tooltipParts.push("VRAM " + snapshot.vram.summary);
  else tooltipParts.push(snapshot.vram.summary);
  tooltipParts.push(
    activeCount === 0 ? "No models loaded" : activeCount === 1 ? "1 model loaded" : String(activeCount) + " models loaded"
  );
  if (gpuLabel) tooltipParts.push(gpuLabel);
  const defaultSubtitle = snapshot.vram.available ? (gpuLabel ? gpuLabel + " \xB7 " : "") + snapshot.vram.summary : activeCount > 0 ? (activeCount === 1 ? "1 active model" : String(activeCount) + " active models") + " \xB7 " + snapshot.vram.summary : snapshot.vram.summary;
  const subtitle = lastNotice || defaultSubtitle;
  const metrics = [
    { label: "VRAM", value: snapshot.vram.summary },
    {
      label: "Active",
      value: activeCount === 0 ? "Idle" : activeCount === 1 ? "1 model" : String(activeCount) + " models"
    },
    { label: "Engines", value: engineLabels.length > 0 ? engineLabels.join(" \xB7 ") : "None running" }
  ];
  const items = [];
  for (let i = 0; i < snapshot.ollama.models.length; i += 1) {
    const model = snapshot.ollama.models[i];
    items.push({
      id: "ollama:" + model.name,
      title: model.name,
      detail: buildOllamaItemDetail(model),
      tone: "ok",
      actions: [{ id: "unload", label: "Unload", tone: "warn" }]
    });
  }
  for (let i = 0; i < snapshot.llamaServers.length; i += 1) {
    const server = snapshot.llamaServers[i];
    if (!server.running && !server.configured) continue;
    const primaryModel = server.models.length > 0 ? server.models[0].id : null;
    const title = server.configured && primaryModel && primaryModel !== server.name ? server.name + " (" + primaryModel + ")" : primaryModel || server.name;
    const itemActions = [];
    if (server.running) {
      if (server.isLocal) itemActions.push({ id: "stop", label: "Stop", tone: "danger" });
    } else if (server.hasLauncher) {
      itemActions.push({ id: "start", label: "Start", tone: "accent" });
    }
    items.push({
      id: "llama:" + server.name,
      title,
      detail: buildLlamaItemDetail(server),
      tone: server.running ? "ok" : "muted",
      actions: itemActions
    });
  }
  if (items.length === 0) {
    items.push({
      id: "empty",
      title: "No local models running",
      detail: "Run private AI models on your own GPU. Ask Domios to recommend and install one for your machine.",
      tone: "muted",
      actions: []
    });
  }
  const askPrompt = gpuLabel ? `What local LLM models can I install and run well on this machine (${gpuLabel}, ${snapshot.vram.summary}) with llama.cpp or Ollama? Suggest concrete options and help me install one.` : "What local LLM models can I install and run well on this machine with llama.cpp or Ollama? Suggest concrete options and help me install one.";
  const actions = [
    {
      id: "ask-general",
      label: "Help pick a model",
      tone: activeCount === 0 ? "accent" : "default",
      args: { prompt: askPrompt }
    }
  ];
  if (snapshot.ollama.models.length > 0) {
    actions.push({ id: "unload-all", label: "Unload all", tone: "warn" });
  }
  return {
    visible,
    badge,
    tone,
    tooltip: tooltipParts.join(" \xB7 "),
    title: "Llama",
    subtitle,
    metrics,
    items,
    actions
  };
}
function findLlamaConfig(nameOrId, configs, servers) {
  const raw = String(nameOrId || "").trim();
  const stripped = raw.startsWith("llama:") ? raw.slice("llama:".length) : raw;
  const lower = stripped.toLowerCase();
  for (let i = 0; i < configs.length; i += 1) {
    if (configs[i].name.toLowerCase() === lower) return configs[i];
  }
  if (servers) {
    for (let i = 0; i < servers.length; i += 1) {
      const server = servers[i];
      if (server.models.some((m) => m.id.toLowerCase() === lower)) {
        const cfg = configs.find((c) => c.name === server.name);
        if (cfg) return cfg;
      }
    }
  }
  return null;
}
function* performStart(targetName, settings) {
  const raw = String(targetName || "").trim();
  if (!raw) return { ok: false, message: "Usage: start <name>" };
  if (raw.startsWith("ollama:")) {
    return yield* startOllamaModel(settings.ollamaUrl, raw.slice("ollama:".length));
  }
  const configs = resolveLlamaConfigs(settings);
  const llamaCfg = findLlamaConfig(raw, configs);
  if (llamaCfg && (raw.startsWith("llama:") || !llamaCfg.implicit)) {
    return yield* startLlamaServer(llamaCfg, settings.llamaServerBin);
  }
  return yield* startOllamaModel(settings.ollamaUrl, raw);
}
function* performStopOrUnload(mode, targetName, settings) {
  const raw = String(targetName || "").trim();
  if (!raw) return { ok: false, message: "Usage: " + mode + " <name>" };
  if (raw.toLowerCase() === "all") {
    const ollama = yield* inspectOllama(settings.ollamaUrl);
    if (ollama.models.length === 0) {
      return { ok: true, message: "No active Ollama models to unload." };
    }
    const unloaded = [];
    const failed = [];
    for (let i = 0; i < ollama.models.length; i += 1) {
      const res = yield* unloadOllamaModel(settings.ollamaUrl, ollama.models[i].name);
      if (res.ok) unloaded.push(ollama.models[i].name);
      else failed.push(ollama.models[i].name + " (" + res.message + ")");
    }
    if (failed.length > 0) {
      return { ok: false, message: "Unloaded " + String(unloaded.length) + "; failed: " + failed.join(", ") };
    }
    return { ok: true, message: "Unloaded " + String(unloaded.length) + " Ollama model(s): " + unloaded.join(", ") };
  }
  if (raw.startsWith("ollama:")) {
    return yield* unloadOllamaModel(settings.ollamaUrl, raw.slice("ollama:".length));
  }
  const configs = resolveLlamaConfigs(settings);
  const snapshot = yield* collectSnapshot(settings);
  const llamaCfg = findLlamaConfig(raw, configs, snapshot.llamaServers);
  if (raw.startsWith("llama:")) {
    if (!llamaCfg) return { ok: false, message: "Unknown llama-server endpoint: " + raw.slice("llama:".length) };
    return yield* stopLlamaServer(llamaCfg);
  }
  if (mode === "unload") {
    const activeOllama = snapshot.ollama.models.find((m) => m.name.toLowerCase() === raw.toLowerCase());
    if (activeOllama) {
      return yield* unloadOllamaModel(settings.ollamaUrl, activeOllama.name);
    }
    if (llamaCfg && (!llamaCfg.implicit || snapshot.llamaServers.some((s) => s.name === llamaCfg.name && s.running))) {
      return yield* stopLlamaServer(llamaCfg);
    }
    return yield* unloadOllamaModel(settings.ollamaUrl, raw);
  }
  if (llamaCfg && (!llamaCfg.implicit || snapshot.llamaServers.some((s) => s.name === llamaCfg.name && s.running))) {
    return yield* stopLlamaServer(llamaCfg);
  }
  return yield* unloadOllamaModel(settings.ollamaUrl, raw);
}
function* trayStatusGen(bypassCache = false) {
  const settingsRaw = readSettingsRaw();
  const settings = readSettings(settingsRaw);
  const currentMs = nowMs();
  if (!bypassCache && cachedTraySnapshot && cachedTraySnapshot.settingsRaw === settingsRaw && currentMs >= cachedTraySnapshot.atMs && currentMs - cachedTraySnapshot.atMs < TRAY_CACHE_TTL_MS) {
    return buildTrayStatus(cachedTraySnapshot.snapshot, settings);
  }
  const snapshot = yield* collectSnapshot(settings);
  cachedTraySnapshot = {
    atMs: nowMs(),
    settingsRaw,
    snapshot
  };
  return buildTrayStatus(snapshot, settings);
}
function* trayActionGen(actionId, itemId) {
  const settings = readSettings();
  const action = String(actionId || "").trim();
  if (action === "refresh") {
    invalidateTrayCache();
    const update = yield* checkEngineUpdates(settings.llamaServerBin);
    lastUpdateCheck = update;
    lastNotice = update.summary;
  } else if (action === "check-updates") {
    const update = yield* checkEngineUpdates(settings.llamaServerBin);
    lastUpdateCheck = update;
    lastNotice = update.summary;
    return yield* trayStatusGen(false);
  } else if (action === "start") {
    const outcome = yield* performStart(itemId || "", settings);
    lastNotice = outcome.message;
    invalidateTrayCache();
  } else if (action === "stop") {
    const outcome = yield* performStopOrUnload("stop", itemId || "", settings);
    lastNotice = outcome.message;
    invalidateTrayCache();
  } else if (action === "unload") {
    const outcome = yield* performStopOrUnload("unload", itemId || "", settings);
    lastNotice = outcome.message;
    invalidateTrayCache();
  } else if (action === "unload-all") {
    const outcome = yield* performStopOrUnload("unload", "all", settings);
    lastNotice = outcome.message;
    invalidateTrayCache();
  } else {
    lastNotice = "Unknown action: " + action;
    return yield* trayStatusGen(false);
  }
  return yield* trayStatusGen(true);
}
function* onAgentCommandGen(ctx) {
  const settings = readSettings();
  const verb = String(ctx.verb || "").trim().toLowerCase();
  const args = Array.isArray(ctx.args) ? ctx.args : [];
  if (verb === "status") {
    const snapshot = yield* collectSnapshot(settings);
    return {
      result: JSON.stringify({
        vram: snapshot.vram,
        ollama: snapshot.ollama,
        llamaServers: snapshot.llamaServers,
        activeModelCount: countActiveModels(snapshot),
        lastUpdateCheck
      })
    };
  }
  if (verb === "vram") {
    const vram = yield* inspectVram();
    return { result: JSON.stringify(vram) };
  }
  if (verb === "models") {
    const ollama = yield* inspectOllama(settings.ollamaUrl);
    const ollamaInstalled = ollama.reachable ? yield* listOllamaInstalledModels(settings.ollamaUrl) : [];
    const configs = resolveLlamaConfigs(settings);
    const llamaServers = [];
    for (let i = 0; i < configs.length; i += 1) {
      llamaServers.push(yield* inspectLlamaServer(configs[i]));
    }
    return {
      result: JSON.stringify({
        ollama: {
          url: normalizeOllamaBaseUrl(settings.ollamaUrl || DEFAULT_OLLAMA_URL),
          reachable: ollama.reachable,
          active: ollama.models,
          installed: ollamaInstalled,
          error: ollama.error
        },
        llamaServers
      })
    };
  }
  if (verb === "start") {
    const target = args.join(" ").trim();
    if (!target) return { error: "Usage: start <name>" };
    const outcome = yield* performStart(target, settings);
    invalidateTrayCache();
    return outcome.ok ? { result: JSON.stringify(outcome) } : { error: outcome.message };
  }
  if (verb === "stop") {
    const target = args.join(" ").trim();
    if (!target) return { error: "Usage: stop <name>" };
    const outcome = yield* performStopOrUnload("stop", target, settings);
    invalidateTrayCache();
    return outcome.ok ? { result: JSON.stringify(outcome) } : { error: outcome.message };
  }
  if (verb === "unload") {
    const target = args.join(" ").trim();
    if (!target) return { error: "Usage: unload <name>" };
    const outcome = yield* performStopOrUnload("unload", target, settings);
    invalidateTrayCache();
    return outcome.ok ? { result: JSON.stringify(outcome) } : { error: outcome.message };
  }
  if (verb === "check-updates") {
    const update = yield* checkEngineUpdates(settings.llamaServerBin);
    lastUpdateCheck = update;
    return { result: JSON.stringify(update) };
  }
  return {
    error: "Unsupported local-inference verb '" + verb + "'. Supported verbs: status, vram, models, start <name>, stop <name>, unload <name>, check-updates."
  };
}
var plugin = {
  trayStatus: () => host.io.run(trayStatusGen()),
  trayAction: (actionId, itemId) => host.io.run(trayActionGen(actionId, itemId)),
  onAgentCommand: (ctx) => host.io.run(onAgentCommandGen(ctx))
};
var plugin_default = plugin;
