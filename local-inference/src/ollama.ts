import type { ExecResult, FetchResult, HostIoSteps } from "@codeterm/plugin-sdk";
import { parseHttpUrl, type ActionOutcome, type OllamaLoadedModel, type OllamaStatus } from "./types";

export const DEFAULT_OLLAMA_URL = "http://127.0.0.1:11434";

interface RawOllamaPsModel {
  name?: unknown;
  model?: unknown;
  size?: unknown;
  size_vram?: unknown;
  context_length?: unknown;
  expires_at?: unknown;
  details?: {
    parameter_size?: unknown;
    quantization_level?: unknown;
  };
}

export function normalizeOllamaBaseUrl(raw?: string): string {
  const parsed = parseHttpUrl(raw || DEFAULT_OLLAMA_URL);
  if (!parsed) return DEFAULT_OLLAMA_URL;
  return parsed.normalizedBase.replace(/\/api\/(ps|tags|generate)$/, "").replace(/\/v1$/, "");
}

function asPositiveNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null;
}

export function parseOllamaPsBody(body: string): OllamaLoadedModel[] {
  let parsed: { models?: unknown };
  try {
    parsed = JSON.parse(body) as { models?: unknown };
  } catch {
    return [];
  }
  if (!parsed || !Array.isArray(parsed.models)) return [];
  const out: OllamaLoadedModel[] = [];
  for (let i = 0; i < parsed.models.length; i += 1) {
    const entry = parsed.models[i] as RawOllamaPsModel;
    if (!entry || typeof entry !== "object") continue;
    const name =
      typeof entry.name === "string" && entry.name.trim().length > 0
        ? entry.name.trim()
        : typeof entry.model === "string" && entry.model.trim().length > 0
          ? entry.model.trim()
          : "";
    if (!name) continue;
    const model = typeof entry.model === "string" && entry.model.trim().length > 0 ? entry.model.trim() : name;
    const details = entry.details && typeof entry.details === "object" ? entry.details : undefined;
    out.push({
      name,
      model,
      sizeBytes: asPositiveNumber(entry.size),
      vramBytes: asPositiveNumber(entry.size_vram),
      contextLength: asPositiveNumber(entry.context_length),
      quantization: typeof details?.quantization_level === "string" ? details.quantization_level : null,
      parameterSize: typeof details?.parameter_size === "string" ? details.parameter_size : null,
      expiresAt: typeof entry.expires_at === "string" ? entry.expires_at : null,
    });
  }
  return out;
}

export const LOCAL_PROBE_TIMEOUT_MS = 600;
export const REMOTE_PROBE_TIMEOUT_MS = 2500;

function probeTimeoutMs(baseUrl: string): number {
  const parsed = parseHttpUrl(baseUrl);
  return parsed && parsed.isLocal ? LOCAL_PROBE_TIMEOUT_MS : REMOTE_PROBE_TIMEOUT_MS;
}

export function* inspectOllama(rawBaseUrl?: string): HostIoSteps<OllamaStatus> {
  const baseUrl = normalizeOllamaBaseUrl(rawBaseUrl);
  let res: FetchResult;
  try {
    res = yield* host.io.fetch({
      url: baseUrl + "/api/ps",
      method: "GET",
      timeoutMs: probeTimeoutMs(baseUrl),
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
      error: "HTTP " + String(res.status ?? "unknown"),
    };
  }
  return {
    url: baseUrl,
    reachable: true,
    models: parseOllamaPsBody(res.body || ""),
  };
}

export function* listOllamaInstalledModels(rawBaseUrl?: string): HostIoSteps<string[]> {
  const baseUrl = normalizeOllamaBaseUrl(rawBaseUrl);
  let res: FetchResult;
  try {
    res = yield* host.io.fetch({
      url: baseUrl + "/api/tags",
      method: "GET",
      timeoutMs: probeTimeoutMs(baseUrl),
    });
  } catch {
    return [];
  }
  if (res.error || typeof res.status !== "number" || res.status < 200 || res.status >= 300) return [];
  try {
    const parsed = JSON.parse(res.body || "{}") as { models?: Array<{ name?: unknown }> };
    if (!Array.isArray(parsed.models)) return [];
    const names: string[] = [];
    for (let i = 0; i < parsed.models.length; i += 1) {
      const name = parsed.models[i]?.name;
      if (typeof name === "string" && name.trim().length > 0) names.push(name.trim());
    }
    return names;
  } catch {
    return [];
  }
}

export function* unloadOllamaModel(rawBaseUrl: string | undefined, modelName: string): HostIoSteps<ActionOutcome> {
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
      timeoutMs: 10000,
    });
    if (!res.error && typeof res.status === "number" && res.status >= 200 && res.status < 300) {
      return { ok: true, message: "Unloaded Ollama model " + name };
    }
    httpErr = res.error || "HTTP " + String(res.status ?? "error");
  } catch (error) {
    httpErr = String(error);
  }

  // Fallback to `ollama stop <name>` for localhost when HTTP unload was unavailable.
  const parsed = parseHttpUrl(baseUrl);
  if (parsed && parsed.isLocal) {
    let execRes: ExecResult;
    try {
      execRes = yield* host.io.exec({
        bin: "ollama",
        args: ["stop", name],
        timeoutMs: 10000,
      });
    } catch (error) {
      return { ok: false, message: "Failed to unload " + name + ": " + httpErr + "; cli: " + String(error) };
    }
    if (!execRes.error && (execRes.code === undefined || execRes.code === 0)) {
      return { ok: true, message: "Unloaded Ollama model " + name };
    }
    const cliErr = (execRes.stderr || execRes.error || "exit " + String(execRes.code)).trim();
    return { ok: false, message: "Failed to unload " + name + ": " + cliErr };
  }

  return { ok: false, message: "Failed to unload " + name + " via " + baseUrl + ": " + httpErr };
}

export function* startOllamaModel(rawBaseUrl: string | undefined, modelName: string): HostIoSteps<ActionOutcome> {
  const name = String(modelName || "").trim();
  if (!name) return { ok: false, message: "Model name is required to start." };
  const baseUrl = normalizeOllamaBaseUrl(rawBaseUrl);

  try {
    const res = yield* host.io.fetch({
      url: baseUrl + "/api/generate",
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model: name, keep_alive: "10m", prompt: "" }),
      timeoutMs: 30000,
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
