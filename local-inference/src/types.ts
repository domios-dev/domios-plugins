import type { Tone } from "@codeterm/plugin-sdk";

export type TrayTone = Tone;

export interface TrayAction {
  id: string;
  label: string;
  tone?: TrayTone;
  args?: Record<string, unknown>;
}

export interface TrayMetric {
  label: string;
  value: string;
}

export interface TrayItem {
  id: string;
  title: string;
  detail: string;
  tone: TrayTone;
  actions: TrayAction[];
}

export interface TrayStatus {
  visible: boolean;
  badge: string;
  tone: TrayTone;
  tooltip: string;
  title: string;
  subtitle: string;
  metrics: TrayMetric[];
  items: TrayItem[];
  actions: TrayAction[];
}

export interface LlamaServerConfig {
  name: string;
  url: string;
  launcher?: string;
  contextSize?: string | number;
  llamaServerBin?: string;
  args?: string[];
  implicit?: boolean;
}

export interface LocalInferenceSettings {
  ollamaUrl?: string;
  llamaServerBin?: string;
  showWhenIdle?: boolean;
  llamaServers?: LlamaServerConfig[];
}

export interface GpuDevice {
  index: number;
  name: string;
  usedMiB: number;
  totalMiB: number;
  percent: number;
}

export interface VramStatus {
  available: boolean;
  platform: "windows" | "linux" | "macos";
  gpus: GpuDevice[];
  usedMiB: number;
  totalMiB: number;
  percent: number;
  badge: string | null;
  summary: string;
  reason?: string;
}

export interface OllamaLoadedModel {
  name: string;
  model: string;
  sizeBytes: number | null;
  vramBytes: number | null;
  contextLength: number | null;
  quantization: string | null;
  parameterSize: string | null;
  expiresAt: string | null;
}

export interface OllamaStatus {
  url: string;
  reachable: boolean;
  models: OllamaLoadedModel[];
  error?: string;
}

export interface LlamaLoadedModel {
  id: string;
  contextLength: number | null;
}

export interface LlamaServerStatus {
  name: string;
  url: string;
  port: number | null;
  isLocal: boolean;
  configured: boolean;
  hasLauncher: boolean;
  launcher: string | null;
  running: boolean;
  models: LlamaLoadedModel[];
  contextLength: number | null;
  error?: string;
}

export interface EngineVersionInfo {
  installed: boolean;
  version: string | null;
  buildNumber: number | null;
  raw?: string;
  error?: string;
}

export interface LatestReleaseInfo {
  online: boolean;
  tag: string | null;
  buildNumber: number | null;
  url: string | null;
  publishedAt: string | null;
  error?: string;
}

export interface UpdateCheckResult {
  llamaCpp: {
    installed: EngineVersionInfo;
    latest: LatestReleaseInfo;
    status: "up_to_date" | "update_available" | "not_installed" | "offline" | "unknown";
  };
  ollama: EngineVersionInfo;
  summary: string;
}

export interface ActionOutcome {
  ok: boolean;
  message: string;
}

export function osKind(): "windows" | "macos" | "linux" {
  const p = String((typeof host !== "undefined" && host.platform ? host.platform() : "") || "").toLowerCase();
  if (p.indexOf("win") !== -1) return "windows";
  if (p.indexOf("mac") !== -1 || p.indexOf("darwin") !== -1 || p.indexOf("osx") !== -1) return "macos";
  return "linux";
}

export function formatGiBFromMiB(mib: number): string {
  const gib = mib / 1024;
  if (!Number.isFinite(gib) || gib <= 0) return "0.0";
  return gib.toFixed(1);
}

export function formatCompactGiB(mib: number): string {
  const gib = mib / 1024;
  if (!Number.isFinite(gib) || gib < 0.05) return "0G";
  return gib.toFixed(1) + "G";
}

export function formatBytes(bytes: number | null): string | null {
  if (typeof bytes !== "number" || !Number.isFinite(bytes) || bytes <= 0) return null;
  const gib = bytes / (1024 * 1024 * 1024);
  if (gib >= 0.1) return gib.toFixed(1) + " GB";
  const mib = bytes / (1024 * 1024);
  return Math.round(mib) + " MB";
}

export function formatContext(ctx: number | null): string | null {
  if (typeof ctx !== "number" || !Number.isFinite(ctx) || ctx <= 0) return null;
  if (ctx >= 1024 && ctx % 1024 === 0) return String(ctx / 1024) + "k ctx";
  if (ctx >= 1000) return Math.round(ctx / 1024) + "k ctx";
  return String(ctx) + " ctx";
}

export interface ParsedHttpUrl {
  scheme: string;
  host: string;
  port: number | null;
  isLocal: boolean;
  origin: string;
  normalizedBase: string;
}

export function parseHttpUrl(raw: string): ParsedHttpUrl | null {
  const trimmed = String(raw || "").trim();
  const match = trimmed.match(/^(https?):\/\/(\[[0-9a-fA-F:]+\]|[^/:?#]+)(?::(\d+))?(\/[^?#]*)?/);
  if (!match) return null;
  const scheme = match[1].toLowerCase();
  const host = match[2];
  const port = match[3] ? parseInt(match[3], 10) : null;
  if (port !== null && (!Number.isFinite(port) || port < 1 || port > 65535)) return null;
  const hostLower = host.toLowerCase();
  const isLocal = hostLower === "127.0.0.1" || hostLower === "localhost" || hostLower === "[::1]";
  const pathPart = (match[4] || "").replace(/\/+$/, "");
  const origin = scheme + "://" + host + (port !== null ? ":" + String(port) : "");
  return {
    scheme,
    host,
    port,
    isLocal,
    origin,
    normalizedBase: origin + pathPart,
  };
}
