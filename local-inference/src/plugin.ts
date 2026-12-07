import type { AgentCommandCtx, HostIoSteps, PluginModule } from "@codeterm/plugin-sdk";
import { inspectVram } from "./gpu";
import {
  DEFAULT_LLAMA_SERVER_URL,
  inspectLlamaServer,
  startLlamaServer,
  stopLlamaServer,
} from "./llama";
import {
  DEFAULT_OLLAMA_URL,
  inspectOllama,
  listOllamaInstalledModels,
  normalizeOllamaBaseUrl,
  startOllamaModel,
  unloadOllamaModel,
} from "./ollama";
import {
  formatBytes,
  formatContext,
  type ActionOutcome,
  type LlamaServerConfig,
  type LlamaServerStatus,
  type LocalInferenceSettings,
  type OllamaStatus,
  type TrayAction,
  type TrayItem,
  type TrayMetric,
  type TrayStatus,
  type TrayTone,
  type UpdateCheckResult,
  type VramStatus,
} from "./types";
import { checkEngineUpdates } from "./updates";

interface InferenceSnapshot {
  vram: VramStatus;
  ollama: OllamaStatus;
  llamaServers: LlamaServerStatus[];
}

interface CachedTraySnapshot {
  atMs: number;
  settingsRaw: string;
  snapshot: InferenceSnapshot;
}

const TRAY_CACHE_TTL_MS = 5000;

let lastNotice: string | null = null;
let lastUpdateCheck: UpdateCheckResult | null = null;
let cachedTraySnapshot: CachedTraySnapshot | null = null;

function nowMs(): number {
  return typeof host !== "undefined" && typeof host.unixNowMs === "function" ? host.unixNowMs() : 0;
}

function invalidateTrayCache(): void {
  cachedTraySnapshot = null;
}

function readSettingsRaw(): string {
  try {
    return host.settingsJson() || "";
  } catch {
    return "";
  }
}

function readSettings(raw?: string): LocalInferenceSettings {
  try {
    const parsed = JSON.parse(raw !== undefined ? raw : readSettingsRaw()) as LocalInferenceSettings;
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function resolveLlamaConfigs(settings: LocalInferenceSettings): LlamaServerConfig[] {
  const configured: LlamaServerConfig[] = [];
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
        launcher: typeof entry.launcher === "string" ? entry.launcher.trim() : undefined,
        contextSize: entry.contextSize,
        llamaServerBin: typeof entry.llamaServerBin === "string" ? entry.llamaServerBin.trim() : undefined,
        args: Array.isArray(entry.args) ? entry.args.filter((a): a is string => typeof a === "string") : undefined,
        implicit: false,
      });
    }
  }
  if (configured.length > 0) return configured;
  return [
    {
      name: "llama-server",
      url: DEFAULT_LLAMA_SERVER_URL,
      implicit: true,
    },
  ];
}

function* collectSnapshot(settings: LocalInferenceSettings): HostIoSteps<InferenceSnapshot> {
  const vram = yield* inspectVram();
  const ollama = yield* inspectOllama(settings.ollamaUrl);
  const configs = resolveLlamaConfigs(settings);
  const llamaServers: LlamaServerStatus[] = [];
  for (let i = 0; i < configs.length; i += 1) {
    llamaServers.push(yield* inspectLlamaServer(configs[i]));
  }
  return { vram, ollama, llamaServers };
}

function countActiveModels(snapshot: InferenceSnapshot): number {
  let total = snapshot.ollama.models.length;
  for (let i = 0; i < snapshot.llamaServers.length; i += 1) {
    const server = snapshot.llamaServers[i];
    if (!server.running) continue;
    total += server.models.length > 0 ? server.models.length : 1;
  }
  return total;
}

function trayTone(_snapshot: InferenceSnapshot, activeCount: number): TrayTone {
  if (activeCount > 0) return "ok";
  return "muted";
}

function buildOllamaItemDetail(model: OllamaStatus["models"][number]): string {
  const parts: string[] = ["Ollama"];
  const vram = formatBytes(model.vramBytes ?? model.sizeBytes);
  if (vram) parts.push(vram + (model.vramBytes ? " VRAM" : ""));
  const ctx = formatContext(model.contextLength);
  if (ctx) parts.push(ctx);
  if (model.quantization) parts.push(model.quantization);
  return parts.join(" · ");
}

function buildLlamaItemDetail(server: LlamaServerStatus): string {
  const parts: string[] = ["llama-server"];
  if (server.port !== null) parts.push(":" + String(server.port));
  const ctx = formatContext(server.contextLength);
  if (ctx) parts.push(ctx);
  parts.push(server.running ? "Running" : "Stopped");
  return parts.join(" · ");
}

function buildTrayStatus(snapshot: InferenceSnapshot, settings: LocalInferenceSettings): TrayStatus {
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

  const engineLabels: string[] = [];
  if (snapshot.ollama.reachable) engineLabels.push("Ollama");
  if (snapshot.llamaServers.some((s) => s.running)) engineLabels.push("llama-server");

  const gpuLabel =
    snapshot.vram.gpus.length === 1
      ? snapshot.vram.gpus[0].name
      : snapshot.vram.gpus.length > 1
        ? String(snapshot.vram.gpus.length) + " GPUs"
        : null;

  const tooltipParts: string[] = [];
  if (snapshot.vram.available) tooltipParts.push("VRAM " + snapshot.vram.summary);
  else tooltipParts.push(snapshot.vram.summary);
  tooltipParts.push(
    activeCount === 0
      ? "No models loaded"
      : activeCount === 1
        ? "1 model loaded"
        : String(activeCount) + " models loaded",
  );
  if (gpuLabel) tooltipParts.push(gpuLabel);

  // The GPU names the machine; its memory is the VRAM fact below, so the subtitle does not repeat it.
  const defaultSubtitle = snapshot.vram.available
    ? (gpuLabel || snapshot.vram.summary)
    : activeCount > 0
      ? (activeCount === 1 ? "1 active model" : String(activeCount) + " active models") + " · " + snapshot.vram.summary
      : snapshot.vram.summary;

  const subtitle = lastNotice || defaultSubtitle;

  const metrics: TrayMetric[] = [
    { label: "VRAM", value: snapshot.vram.summary },
    {
      label: "Active",
      value: activeCount === 0 ? "Idle" : activeCount === 1 ? "1 model" : String(activeCount) + " models",
    },
    { label: "Engines", value: engineLabels.length > 0 ? engineLabels.join(" · ") : "None running" },
  ];

  const items: TrayItem[] = [];
  for (let i = 0; i < snapshot.ollama.models.length; i += 1) {
    const model = snapshot.ollama.models[i];
    items.push({
      id: "ollama:" + model.name,
      title: model.name,
      detail: buildOllamaItemDetail(model),
      tone: "ok",
      actions: [{ id: "unload", label: "Unload", tone: "warn" }],
    });
  }

  for (let i = 0; i < snapshot.llamaServers.length; i += 1) {
    const server = snapshot.llamaServers[i];
    if (!server.running && !server.configured) continue;
    const primaryModel = server.models.length > 0 ? server.models[0].id : null;
    const title =
      server.configured && primaryModel && primaryModel !== server.name
        ? server.name + " (" + primaryModel + ")"
        : primaryModel || server.name;
    const itemActions: TrayAction[] = [];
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
      actions: itemActions,
    });
  }

  if (items.length === 0) {
    items.push({
      id: "empty",
      title: "No local models running",
      detail: "Run private AI models on your own GPU. Ask Domios to recommend and install one for your machine.",
      tone: "muted",
      actions: [],
    });
  }

  const askPrompt = gpuLabel
    ? `What local LLM models can I install and run well on this machine (${gpuLabel}, ${snapshot.vram.summary}) with llama.cpp or Ollama? Suggest concrete options and help me install one.`
    : "What local LLM models can I install and run well on this machine with llama.cpp or Ollama? Suggest concrete options and help me install one.";

  const actions: TrayAction[] = [
    {
      id: "ask-general",
      label: "Help pick a model",
      tone: activeCount === 0 ? "accent" : "default",
      args: { prompt: askPrompt },
    },
  ];
  if (snapshot.ollama.models.length > 0) {
    actions.push({ id: "unload-all", label: "Unload all", tone: "warn" });
  }

  return {
    visible,
    badge,
    tone,
    tooltip: tooltipParts.join(" · "),
    title: "Llama",
    subtitle,
    metrics,
    items,
    actions,
  };
}

function findLlamaConfig(nameOrId: string, configs: LlamaServerConfig[], servers?: LlamaServerStatus[]): LlamaServerConfig | null {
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

function* performStart(targetName: string, settings: LocalInferenceSettings): HostIoSteps<ActionOutcome> {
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

  // Otherwise try loading an Ollama model by name.
  return yield* startOllamaModel(settings.ollamaUrl, raw);
}

function* performStopOrUnload(
  mode: "stop" | "unload",
  targetName: string,
  settings: LocalInferenceSettings,
): HostIoSteps<ActionOutcome> {
  const raw = String(targetName || "").trim();
  if (!raw) return { ok: false, message: "Usage: " + mode + " <name>" };

  if (raw.toLowerCase() === "all") {
    const ollama = yield* inspectOllama(settings.ollamaUrl);
    if (ollama.models.length === 0) {
      return { ok: true, message: "No active Ollama models to unload." };
    }
    const unloaded: string[] = [];
    const failed: string[] = [];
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
    // Prefer active Ollama match first when unloading.
    const activeOllama = snapshot.ollama.models.find((m) => m.name.toLowerCase() === raw.toLowerCase());
    if (activeOllama) {
      return yield* unloadOllamaModel(settings.ollamaUrl, activeOllama.name);
    }
    if (llamaCfg && (!llamaCfg.implicit || snapshot.llamaServers.some((s) => s.name === llamaCfg.name && s.running))) {
      return yield* stopLlamaServer(llamaCfg);
    }
    return yield* unloadOllamaModel(settings.ollamaUrl, raw);
  }

  // mode === "stop": prefer llama-server match, else fall back to Ollama unload.
  if (llamaCfg && (!llamaCfg.implicit || snapshot.llamaServers.some((s) => s.name === llamaCfg.name && s.running))) {
    return yield* stopLlamaServer(llamaCfg);
  }
  return yield* unloadOllamaModel(settings.ollamaUrl, raw);
}

function* trayStatusGen(bypassCache = false): HostIoSteps<TrayStatus> {
  const settingsRaw = readSettingsRaw();
  const settings = readSettings(settingsRaw);
  const currentMs = nowMs();
  if (
    !bypassCache &&
    cachedTraySnapshot &&
    cachedTraySnapshot.settingsRaw === settingsRaw &&
    currentMs >= cachedTraySnapshot.atMs &&
    currentMs - cachedTraySnapshot.atMs < TRAY_CACHE_TTL_MS
  ) {
    return buildTrayStatus(cachedTraySnapshot.snapshot, settings);
  }
  const snapshot = yield* collectSnapshot(settings);
  cachedTraySnapshot = {
    atMs: nowMs(),
    settingsRaw,
    snapshot,
  };
  return buildTrayStatus(snapshot, settings);
}

function* trayActionGen(actionId: string, itemId?: string): HostIoSteps<TrayStatus> {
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

function* onAgentCommandGen(ctx: AgentCommandCtx): HostIoSteps<{ result: string } | { error: string }> {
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
        lastUpdateCheck,
      }),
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
    const llamaServers: LlamaServerStatus[] = [];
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
          error: ollama.error,
        },
        llamaServers,
      }),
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
    error:
      "Unsupported local-inference verb '" +
      verb +
      "'. Supported verbs: status, vram, models, start <name>, stop <name>, unload <name>, check-updates.",
  };
}

const plugin: PluginModule = {
  trayStatus: () => host.io.run(trayStatusGen()),
  trayAction: (actionId: string, itemId?: string) => host.io.run(trayActionGen(actionId, itemId)),
  onAgentCommand: (ctx: AgentCommandCtx) => host.io.run(onAgentCommandGen(ctx)),
};

export default plugin;
