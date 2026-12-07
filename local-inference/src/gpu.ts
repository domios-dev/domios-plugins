import type { ExecResult, HostIoSteps } from "@codeterm/plugin-sdk";
import {
  formatCompactGiB,
  formatGiBFromMiB,
  osKind,
  type GpuDevice,
  type VramStatus,
} from "./types";

const NVIDIA_SMI_ARGS = [
  "--query-gpu=memory.used,memory.total,name",
  "--format=csv,noheader,nounits",
];

export function parseNvidiaSmiOutput(stdout: string): GpuDevice[] {
  const lines = String(stdout || "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  const gpus: GpuDevice[] = [];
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
    const percent = Math.min(100, Math.max(0, Math.round((clampedUsed / total) * 100)));
    gpus.push({
      index: gpus.length,
      name: name || "NVIDIA GPU",
      usedMiB: Math.round(clampedUsed),
      totalMiB: Math.round(total),
      percent,
    });
  }
  return gpus;
}

function unavailableVram(platform: "windows" | "linux" | "macos", reason: string): VramStatus {
  return {
    available: false,
    platform,
    gpus: [],
    usedMiB: 0,
    totalMiB: 0,
    percent: 0,
    badge: null,
    summary: reason,
    reason,
  };
}

export function* inspectVram(): HostIoSteps<VramStatus> {
  const platform = osKind();
  if (platform === "macos") {
    return unavailableVram(platform, "Unified memory (macOS)");
  }

  let res: ExecResult;
  try {
    res = yield* host.io.exec({
      bin: "nvidia-smi",
      args: NVIDIA_SMI_ARGS,
      timeoutMs: 1500,
    });
  } catch (error) {
    return unavailableVram(platform, "nvidia-smi unavailable: " + String(error));
  }

  if (res.error || (typeof res.code === "number" && res.code !== 0)) {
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
  const percent = totalMiB > 0 ? Math.min(100, Math.round((usedMiB / totalMiB) * 100)) : 0;
  const badge = formatCompactGiB(usedMiB);
  const summary =
    formatGiBFromMiB(usedMiB) +
    " / " +
    formatGiBFromMiB(totalMiB) +
    " GB (" +
    String(percent) +
    "%)";

  return {
    available: true,
    platform,
    gpus,
    usedMiB,
    totalMiB,
    percent,
    badge,
    summary,
  };
}
