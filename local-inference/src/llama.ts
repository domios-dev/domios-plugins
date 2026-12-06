import type { ExecResult, FetchResult, HostIoSteps } from "@codeterm/plugin-sdk";
import {
  osKind,
  parseHttpUrl,
  type ActionOutcome,
  type LlamaLoadedModel,
  type LlamaServerConfig,
  type LlamaServerStatus,
} from "./types";

export const DEFAULT_LLAMA_SERVER_URL = "http://127.0.0.1:18084";

interface RawOpenAiModel {
  id?: unknown;
  meta?: {
    n_ctx_train?: unknown;
    context_length?: unknown;
  };
  n_ctx?: unknown;
  context_length?: unknown;
  max_model_len?: unknown;
}

export function normalizeLlamaBaseUrl(raw: string): string {
  const parsed = parseHttpUrl(raw);
  if (!parsed) return raw.trim().replace(/\/+$/, "");
  return parsed.normalizedBase.replace(/\/v1\/models$/, "").replace(/\/v1$/, "");
}

function parsePositiveInt(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) return Math.round(value);
  if (typeof value === "string" && /^\d+$/.test(value.trim())) {
    const n = parseInt(value.trim(), 10);
    return n > 0 ? n : null;
  }
  return null;
}

export function parseLlamaModelsBody(body: string): LlamaLoadedModel[] {
  let parsed: { data?: unknown; models?: unknown };
  try {
    parsed = JSON.parse(body) as { data?: unknown; models?: unknown };
  } catch {
    return [];
  }
  const list = Array.isArray(parsed?.data)
    ? parsed.data
    : Array.isArray(parsed?.models)
      ? parsed.models
      : [];
  const models: LlamaLoadedModel[] = [];
  for (let i = 0; i < list.length; i += 1) {
    const item = list[i] as RawOpenAiModel;
    if (!item || typeof item !== "object") continue;
    const id = typeof item.id === "string" && item.id.trim().length > 0 ? item.id.trim() : "";
    if (!id) continue;
    const ctx =
      parsePositiveInt(item.n_ctx) ??
      parsePositiveInt(item.context_length) ??
      parsePositiveInt(item.max_model_len) ??
      parsePositiveInt(item.meta?.n_ctx_train) ??
      parsePositiveInt(item.meta?.context_length);
    models.push({ id, contextLength: ctx });
  }
  return models;
}

export function parseLlamaPropsContext(body: string): number | null {
  try {
    const parsed = JSON.parse(body) as {
      default_generation_settings?: { n_ctx?: unknown };
      n_ctx?: unknown;
    };
    return (
      parsePositiveInt(parsed?.default_generation_settings?.n_ctx) ??
      parsePositiveInt(parsed?.n_ctx)
    );
  } catch {
    return null;
  }
}

export const LOCAL_LLAMA_PROBE_TIMEOUT_MS = 600;
export const REMOTE_LLAMA_PROBE_TIMEOUT_MS = 2000;
export const LOCAL_LLAMA_PROPS_TIMEOUT_MS = 500;
export const REMOTE_LLAMA_PROPS_TIMEOUT_MS = 1200;

export function* inspectLlamaServer(config: LlamaServerConfig): HostIoSteps<LlamaServerStatus> {
  const baseUrl = normalizeLlamaBaseUrl(config.url || DEFAULT_LLAMA_SERVER_URL);
  const parsed = parseHttpUrl(baseUrl);
  const configuredCtx = parsePositiveInt(config.contextSize);
  const launcher = typeof config.launcher === "string" && config.launcher.trim().length > 0 ? config.launcher.trim() : null;
  const base: LlamaServerStatus = {
    name: String(config.name || "llama-server").trim() || "llama-server",
    url: baseUrl,
    port: parsed?.port ?? null,
    isLocal: parsed?.isLocal ?? false,
    configured: !config.implicit,
    hasLauncher: launcher !== null || (Array.isArray(config.args) && config.args.length > 0),
    launcher,
    running: false,
    models: [],
    contextLength: configuredCtx,
  };

  const isLocal = parsed?.isLocal ?? false;
  let res: FetchResult;
  try {
    res = yield* host.io.fetch({
      url: baseUrl + "/v1/models",
      method: "GET",
      timeoutMs: isLocal ? LOCAL_LLAMA_PROBE_TIMEOUT_MS : REMOTE_LLAMA_PROBE_TIMEOUT_MS,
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
  let liveCtx: number | null = null;
  // Best-effort /props read for live n_ctx (llama.cpp server native endpoint).
  try {
    const propsRes = yield* host.io.fetch({
      url: baseUrl + "/props",
      method: "GET",
      timeoutMs: isLocal ? LOCAL_LLAMA_PROPS_TIMEOUT_MS : REMOTE_LLAMA_PROPS_TIMEOUT_MS,
    });
    if (!propsRes.error && propsRes.status === 200 && propsRes.body) {
      liveCtx = parseLlamaPropsContext(propsRes.body);
    }
  } catch {
    // Ignore optional /props failure.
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
    contextLength: effectiveCtx,
  };
}

export function* startLlamaServer(config: LlamaServerConfig, globalBin?: string): HostIoSteps<ActionOutcome> {
  const name = String(config.name || "llama-server").trim() || "llama-server";
  const launcher = typeof config.launcher === "string" ? config.launcher.trim() : "";

  if (launcher.length > 0) {
    const platform = osKind();
    const isPs1 = /\.ps1$/i.test(launcher) || (platform === "windows" && !/\.sh$/i.test(launcher));
    const bin = isPs1 ? "powershell" : "sh";
    const escapedLauncher = launcher.replace(/'/g, "''");
    const args = isPs1
      ? [
          "-NoProfile",
          "-NonInteractive",
          "-Command",
          `Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = 'powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "${escapedLauncher}"' } | Out-Null`,
        ]
      : [launcher];
    let res: ExecResult;
    try {
      res = yield* host.io.exec({
        bin,
        args,
        detach: true,
        timeoutMs: 5000,
      });
    } catch (error) {
      return { ok: false, message: "Failed to start " + name + ": " + String(error) };
    }
    if (res.error || (typeof res.code === "number" && res.code !== 0)) {
      const err = (res.stderr || res.error || "exit " + String(res.code)).trim();
      return { ok: false, message: "Failed to start " + name + ": " + err };
    }
    return { ok: true, message: "Started " + name + " via " + launcher };
  }

  if (Array.isArray(config.args) && config.args.length > 0) {
    const bin = (config.llamaServerBin || globalBin || "llama-server").trim() || "llama-server";
    let res: ExecResult;
    try {
      res = yield* host.io.exec({
        bin,
        args: config.args,
        detach: true,
        timeoutMs: 5000,
      });
    } catch (error) {
      return { ok: false, message: "Failed to start " + name + ": " + String(error) };
    }
    if (res.error || (typeof res.code === "number" && res.code !== 0)) {
      const err = (res.stderr || res.error || "exit " + String(res.code)).trim();
      return { ok: false, message: "Failed to start " + name + ": " + err };
    }
    return { ok: true, message: "Started " + name + " (" + bin + ")" };
  }

  return {
    ok: false,
    message:
      "No launcher configured for " +
      name +
      ". Set `launcher` (e.g. C:/Developer/local-ai/Start-Qwen4.ps1) in local-inference settings.",
  };
}

export function* stopLlamaServer(config: LlamaServerConfig): HostIoSteps<ActionOutcome> {
  const name = String(config.name || "llama-server").trim() || "llama-server";
  const baseUrl = normalizeLlamaBaseUrl(config.url || DEFAULT_LLAMA_SERVER_URL);
  const parsed = parseHttpUrl(baseUrl);
  if (!parsed || !parsed.isLocal) {
    return {
      ok: false,
      message: "Cannot locally stop remote endpoint " + name + " (" + baseUrl + ").",
    };
  }
  const port = parsed.port;
  if (!port || !Number.isInteger(port) || port < 1 || port > 65535) {
    return { ok: false, message: "Endpoint " + name + " has no explicit port to stop." };
  }

  const platform = osKind();
  let res: ExecResult;
  if (platform === "windows") {
    const script =
      "$ErrorActionPreference='Stop';" +
      "$pids = @(Get-NetTCPConnection -LocalPort " +
      String(port) +
      " -State Listen -ErrorAction SilentlyContinue | Select-Object -ExpandProperty OwningProcess -Unique);" +
      "if (-not $pids.Count) { Write-Output 'NOT_RUNNING'; exit 0 };" +
      "$stopped = 0;" +
      "foreach ($p in $pids) {" +
      "  $proc = Get-Process -Id $p -ErrorAction SilentlyContinue;" +
      "  if ($proc -and $proc.ProcessName -match 'llama') { Stop-Process -Id $p -Force; $stopped++ }" +
      "};" +
      "if ($stopped -eq 0) { Write-Error 'Listener on port " +
      String(port) +
      " is not llama-server'; exit 2 };" +
      "Write-Output ('STOPPED:' + $stopped)";
    try {
      res = yield* host.io.exec({
        bin: "powershell",
        args: ["-NoProfile", "-Command", script],
        timeoutMs: 8000,
      });
    } catch (error) {
      return { ok: false, message: "Failed to stop " + name + ": " + String(error) };
    }
  } else {
    const cmd =
      "pids=$(lsof -tiTCP:" +
      String(port) +
      " -sTCP:LISTEN 2>/dev/null || true); " +
      "if [ -z \"$pids\" ]; then echo NOT_RUNNING; exit 0; fi; " +
      "stopped=0; " +
      "for p in $pids; do " +
      "  comm=$(ps -p \"$p\" -o comm= 2>/dev/null || true); " +
      "  case \"$comm\" in *llama*) kill \"$p\" 2>/dev/null && stopped=$((stopped+1)) ;; esac; " +
      "done; " +
      "if [ \"$stopped\" -eq 0 ]; then echo 'Listener on port " +
      String(port) +
      " is not llama-server' >&2; exit 2; fi; " +
      "echo STOPPED:$stopped";
    try {
      res = yield* host.io.exec({
        bin: "sh",
        args: ["-c", cmd],
        timeoutMs: 8000,
      });
    } catch (error) {
      return { ok: false, message: "Failed to stop " + name + ": " + String(error) };
    }
  }

  if (res.error || (typeof res.code === "number" && res.code !== 0)) {
    const err = (res.stderr || res.error || "exit " + String(res.code)).trim();
    return { ok: false, message: "Failed to stop " + name + ": " + err };
  }
  const out = String(res.stdout || "").trim();
  if (out.indexOf("NOT_RUNNING") !== -1) {
    return { ok: true, message: name + " was already stopped (port " + String(port) + ")" };
  }
  return { ok: true, message: "Stopped " + name + " (port " + String(port) + ")" };
}
