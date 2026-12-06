import type { ExecResult, FetchResult, HostIoSteps } from "@codeterm/plugin-sdk";
import type { EngineVersionInfo, LatestReleaseInfo, UpdateCheckResult } from "./types";

const LLAMA_CPP_LATEST_RELEASE_URL = "https://api.github.com/repos/ggml-org/llama.cpp/releases/latest";

export function parseLlamaBuildNumber(text: string): { version: string | null; buildNumber: number | null } {
  const s = String(text || "");
  // Common llama-server --version formats:
  //   "version: 5123 (abc1234)"
  //   "version: b13007 (abc1234)"
  //   "b13007"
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

export function parseOllamaVersion(text: string): string | null {
  const s = String(text || "");
  const m = s.match(/ollama version is\s+([0-9][0-9A-Za-z._-]*)/i);
  if (m) return m[1];
  const semver = s.match(/\bv?(\d+\.\d+\.\d+(?:[-+][0-9A-Za-z._-]+)?)\b/);
  if (semver) return semver[1];
  return null;
}

function* probeLlamaVersion(llamaBin?: string): HostIoSteps<EngineVersionInfo> {
  const bin = (llamaBin || "llama-server").trim() || "llama-server";
  let res: ExecResult;
  try {
    res = yield* host.io.exec({
      bin,
      args: ["--version"],
      timeoutMs: 4000,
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
    raw: combined.slice(0, 200),
  };
}

function* probeOllamaVersion(): HostIoSteps<EngineVersionInfo> {
  let res: ExecResult;
  try {
    res = yield* host.io.exec({
      bin: "ollama",
      args: ["--version"],
      timeoutMs: 4000,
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
    raw: combined.slice(0, 200),
  };
}

function* fetchLatestLlamaRelease(): HostIoSteps<LatestReleaseInfo> {
  let res: FetchResult;
  try {
    res = yield* host.io.fetch({
      url: LLAMA_CPP_LATEST_RELEASE_URL,
      method: "GET",
      headers: {
        Accept: "application/vnd.github+json",
        "User-Agent": "domios-local-inference",
      },
      timeoutMs: 5000,
    });
  } catch (error) {
    return {
      online: false,
      tag: null,
      buildNumber: null,
      url: null,
      publishedAt: null,
      error: "Offline: " + String(error),
    };
  }

  if (res.error) {
    return {
      online: false,
      tag: null,
      buildNumber: null,
      url: null,
      publishedAt: null,
      error: "Offline: " + res.error,
    };
  }
  if (typeof res.status !== "number" || res.status < 200 || res.status >= 300) {
    return {
      online: false,
      tag: null,
      buildNumber: null,
      url: null,
      publishedAt: null,
      error: "GitHub API returned HTTP " + String(res.status ?? "unknown"),
    };
  }

  try {
    const data = JSON.parse(res.body || "{}") as {
      tag_name?: unknown;
      html_url?: unknown;
      published_at?: unknown;
    };
    const tag = typeof data.tag_name === "string" && data.tag_name.trim().length > 0 ? data.tag_name.trim() : null;
    const parsed = tag ? parseLlamaBuildNumber(tag) : { buildNumber: null };
    return {
      online: true,
      tag,
      buildNumber: parsed.buildNumber,
      url: typeof data.html_url === "string" ? data.html_url : null,
      publishedAt: typeof data.published_at === "string" ? data.published_at : null,
    };
  } catch {
    return {
      online: false,
      tag: null,
      buildNumber: null,
      url: null,
      publishedAt: null,
      error: "Invalid GitHub release payload",
    };
  }
}

export function* checkEngineUpdates(llamaBin?: string): HostIoSteps<UpdateCheckResult> {
  const installedLlama = yield* probeLlamaVersion(llamaBin);
  const installedOllama = yield* probeOllamaVersion();
  const latestLlama = yield* fetchLatestLlamaRelease();

  let status: UpdateCheckResult["llamaCpp"]["status"] = "unknown";
  if (!installedLlama.installed) {
    status = "not_installed";
  } else if (!latestLlama.online || !latestLlama.tag) {
    status = "offline";
  } else if (installedLlama.buildNumber !== null && latestLlama.buildNumber !== null) {
    status = installedLlama.buildNumber >= latestLlama.buildNumber ? "up_to_date" : "update_available";
  } else if (installedLlama.version && latestLlama.tag) {
    status = installedLlama.version === latestLlama.tag ? "up_to_date" : "update_available";
  }

  const parts: string[] = [];
  if (status === "update_available") {
    parts.push("llama.cpp update: " + (installedLlama.version || "installed") + " → " + (latestLlama.tag || "latest"));
  } else if (status === "up_to_date") {
    parts.push("llama.cpp up to date (" + (installedLlama.version || latestLlama.tag || "ok") + ")");
  } else if (status === "offline") {
    parts.push("llama.cpp " + (installedLlama.version || "installed") + " (offline — GitHub unreachable)");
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
      status,
    },
    ollama: installedOllama,
    summary: parts.join(" · "),
  };
}
