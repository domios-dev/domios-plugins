import { defineProviderIo, type AgentCommandCtx, type ChatBackendOpenSessionCtx, type HostIoSteps, type Model, type ModelGroupUsage } from "@codeterm/plugin-sdk";
import decisionModel from "./decision";
import * as harness from "./harness";
import { resolve, settings } from "./config";
import type { Profile, PromptMode } from "./types";
import { permitted, offeredTools, relativePath, inside, edited, globPattern } from "./policy";
import { request, response } from "./adapters";
import {
  CALL_FINGERPRINT_LIMIT,
  HISTORY_VERSION,
  LEDGER_RECENT_LIMIT,
  callSignature,
  claim,
  complete,
  createHistory,
  HISTORY_CONTEXT_LOAD_BYTES,
  HISTORY_FIRST_PAGE_ROWS,
  HISTORY_LOAD_IO_BUDGET,
  HISTORY_PAGE_IO_BUDGET,
  HISTORY_REWRITE_SEGMENT_BYTES,
  HISTORY_SEGMENT_BYTES,
  HistoryIoBudgetError,
  decodeHistoryLog,
  decodeTranscript,
  digestCallSignature,
  encodeHistoryLog,
  recover,
} from "./history";
import {
  DEFAULT_MAX_OUTPUT_TOKENS,
  ELIDED_TOOL_MARKER_PREFIX,
  MAX_COMPACTION_INPUT_TOKENS,
  buildTurnContext,
  buildWireTurns,
  computeCompactionInputBudget,
  estimateRequestPromptTokens,
  formatTurnsForSummaryBounded,
  groupAtomicTurns,
  planCompactionPartition,
  planLimitedWindow,
  resolveContextSettings,
  resolveContextWindow,
  resolveMaxOutputTokens,
} from "./context";
import { MAX_CONSECUTIVE_TRUNCATIONS } from "./loop";
import { INBOUND_CLAIM_LIMIT, INBOUND_RECEIPT_LIMIT, RELEASED_RECEIPTS_KEPT } from "./inbound";
import { finishToolCalls, openAiMessage, partialJsonObject, toolCallScope } from "./toolwire";
import { dropTurnImageParts } from "./images";
import { parseEndpointPropsVision, propsUrlForEndpoint } from "./providers";
import { formatStatusLine, shrinkShellValue, spillText, truncateMiddle } from "./meter";
import { predefinedProfiles } from "./profiles";
import { composedPrompt } from "./prompt";
import { BUILTIN_TOOL_NAMES, BUILTIN_WRITER_NAMES, TOOL_SPECS, openAiTools } from "./toolspec";
import { domiosCommand, nativeOutcome } from "./domios";
import { runAgentTask, abortAgentTask } from "./agent";
import { listCatalog, listPluginModels, clearCatalogCache, resolveModelVision } from "./catalog";
import { clearBalanceCache, isDeepseekEndpoint, listModelGroupUsage, parseDeepseekBalanceCents } from "./balance";
import {
  loadProfileRevisions,
  type SessionIdentity,
  type SessionSpecialization,
  type StoredProfileRevision,
} from "./specializations";
import { handleProfileCommand, type InspectableProfile } from "./profileCommands";

interface OpenSessionExtended extends ChatBackendOpenSessionCtx {
  customPrompt?: string;
  promptMode?: PromptMode;
  bindingNonce?: string;
  specialization?: SessionSpecialization;
  identity?: SessionIdentity;
}

const FORBIDDEN_CONFIG_KEYS = new Set(["systemPrompt", "customPrompt", "promptMode", "specialization", "identity"]);
const DOMIOS_TOOL_META = new Map(
  TOOL_SPECS.filter((t) => t.domios).map((t) => [t.name, { effect: t.effect, ...(t.target ? { target: t.target } : {}) }]),
);

function toInspectable(p: Profile): InspectableProfile {
  return {
    id: p.id,
    displayName: p.name,
    summary: p.summary ?? "",
    source: p.source ?? "user",
    revision: p.revision ?? 1,
    endpoint: p.endpoint,
    model: p.model,
    root: p.root,
    ...(p.basePrompt !== undefined ? { basePrompt: p.basePrompt } : {}),
    systemPrompt: p.systemPrompt,
    ...(p.customPrompt !== undefined ? { customPrompt: p.customPrompt } : {}),
    promptMode: p.promptMode ?? "normal",
    toolPolicy: p.toolPolicy ?? "default",
    allow: [...p.allow],
    deny: [...p.deny],
    ...(p.readOnly !== undefined ? { readOnly: p.readOnly } : {}),
    ...(p.context && typeof p.context === "object" ? { context: p.context } : {}),
    ...(p.pluginVerbs ? { pluginVerbs: [...p.pluginVerbs] } : {}),
    ...(p.params ? { params: { ...p.params } } : {}),
    budgets: { ...p.budgets },
    ...(p.targets ? { targets: { ...p.targets } } : {}),
  };
}

export default defineProviderIo({
  ...decisionModel,
  runAgentTask,
  abortAgentTask,

  *openSession(ctx: ChatBackendOpenSessionCtx): HostIoSteps<{ sessionId: string }> {
    const config = (ctx.config || {}) as Record<string, unknown>;
    if ("systemPrompt" in config) throw new Error("session custom text must use customPrompt");
    for (const key of FORBIDDEN_CONFIG_KEYS) {
      if (key in config) throw new Error(`openSession field '${key}' must be passed at top level, not under config`);
    }
    const opening = ctx as OpenSessionExtended;
    if (ctx.mode === "watcher") throw new Error("watcher mode is unsupported");
    if (
      opening.bindingNonce !== undefined &&
      (typeof opening.bindingNonce !== "string" || !opening.bindingNonce || opening.bindingNonce.length > 256)
    ) {
      throw new Error("invalid host session binding");
    }

    let revisions: Record<string, StoredProfileRevision> = {};
    try {
      revisions = yield* loadProfileRevisions();
    } catch {
      revisions = {};
    }

    const selected = resolve({
      id: (config.profile as string | undefined) || ctx.preset || (config.preset as string | undefined),
      model: ctx.model || (config.model as string | undefined),
      customPrompt: opening.customPrompt,
      hostContext: ctx.systemPrompt,
      promptMode: opening.promptMode,
      specialization: opening.specialization,
      identity: opening.identity,
      revisions,
    });

    const ownTab: Profile["ownTab"] = opening.bindingNonce
      ? { id: opening.identity?.tabId ?? ctx.tabId, bindingNonce: opening.bindingNonce }
      : undefined;

    const allEndpoints = settings().endpoints;
    return {
      sessionId: yield* harness.open(
        ctx.tabId,
        selected.profile,
        selected.endpoint,
        "auto",
        ownTab,
        {
          ...(opening.customPrompt !== undefined ? { customPrompt: opening.customPrompt } : {}),
          ...(opening.promptMode !== undefined ? { promptMode: opening.promptMode } : {}),
        },
        allEndpoints,
      ),
    };
  },

  sendMessage: harness.send,
  compactSession: harness.compact,
  pump: harness.pump,
  poll: harness.poll,
  historyPage: harness.historyPage,
  cancelTurn: harness.cancelTurn,
  closeSession: harness.close,
  sessionInfo: harness.info,
  completedUsage: harness.completedUsage,
  inboundBoundary: harness.inboundBoundary,
  consumeInboundBoundary: harness.consumeInboundBoundary,
  inboundBoundaryStatus: harness.inboundBoundaryStatus,
  setSessionPrompt: harness.setSessionPrompt,
  setModel: harness.setModel,

  *listModels(): HostIoSteps<Model[]> {
    const s = settings();
    return yield* listPluginModels(s.endpoints);
  },

  *modelGroupUsage(): HostIoSteps<ModelGroupUsage[]> {
    const s = settings();
    return yield* listModelGroupUsage(s.endpoints);
  },

  listPresets() {
    return settings().profiles.map((p) => ({
      id: p.id,
      name: p.name,
      ...(p.summary ? { description: p.summary } : {}),
    }));
  },

  *onAgentCommand(ctx: AgentCommandCtx): HostIoSteps<{ result: string; catalogueChanged?: boolean } | { error: string }> {
    return yield* handleProfileCommand(ctx, {
      endpoints: () => settings().endpoints,
      configuredProfiles: () => settings().profiles.map(toInspectable),
      knownBuiltIns: BUILTIN_TOOL_NAMES,
      builtInWriters: BUILTIN_WRITER_NAMES,
      domiosMeta: DOMIOS_TOOL_META,
      builtInToolSpecs: (names) => openAiTools(names),
      composePreview: (inspectable, offered, identity) => {
        const previewProfile: Profile = {
          id: inspectable.id,
          name: inspectable.displayName,
          summary: inspectable.summary,
          source: inspectable.source,
          revision: inspectable.revision,
          endpoint: inspectable.endpoint,
          model: inspectable.model,
          root: inspectable.root,
          ...(inspectable.basePrompt !== undefined ? { basePrompt: inspectable.basePrompt } : {}),
          systemPrompt: inspectable.systemPrompt,
          ...(inspectable.customPrompt !== undefined ? { customPrompt: inspectable.customPrompt } : {}),
          promptMode: inspectable.promptMode,
          toolPolicy: inspectable.toolPolicy,
          allow: inspectable.allow,
          deny: inspectable.deny,
          ...(inspectable.readOnly !== undefined ? { readOnly: inspectable.readOnly } : {}),
          ...(inspectable.context !== undefined ? { context: inspectable.context } : {}),
          ...(inspectable.pluginVerbs ? { pluginVerbs: [...inspectable.pluginVerbs] } : {}),
          ...(inspectable.params ? { params: inspectable.params } : {}),
          budgets: inspectable.budgets,
          ...(inspectable.targets ? { targets: inspectable.targets } : {}),
          identity,
        };
        // Uses Rotterdom's single 4-layer prompt composer boundary directly.
        const composed = composedPrompt(previewProfile, offered);
        return {
          mode: previewProfile.promptMode ?? "normal",
          text: composed.text,
          layers: composed.layers,
        };
      },
    });
  },

  __test: defineProviderIo(
    {
      permitted,
      offeredTools,
      relativePath,
      inside,
      edited,
      globPattern,
      request,
      response,
      callSignature,
      claim,
      complete,
      createHistory,
      digestCallSignature,
      recover,
      decodeHistoryLog,
      decodeTranscript,
      encodeHistoryLog: (history: Parameters<typeof encodeHistoryLog>[0]) => encodeHistoryLog(history).text,
      HISTORY_VERSION,
      HISTORY_SEGMENT_BYTES,
      HISTORY_REWRITE_SEGMENT_BYTES,
      HISTORY_CONTEXT_LOAD_BYTES,
      HISTORY_FIRST_PAGE_ROWS,
      HISTORY_LOAD_IO_BUDGET,
      HISTORY_PAGE_IO_BUDGET,
      HistoryIoBudgetError,
      partialJsonObject,
      LEDGER_RECENT_LIMIT,
      CALL_FINGERPRINT_LIMIT,
      INBOUND_CLAIM_LIMIT,
      INBOUND_RECEIPT_LIMIT,
      RELEASED_RECEIPTS_KEPT,
      DEFAULT_MAX_OUTPUT_TOKENS,
      ELIDED_TOOL_MARKER_PREFIX,
      MAX_COMPACTION_INPUT_TOKENS,
      MAX_CONSECUTIVE_TRUNCATIONS,
      resolveContextWindow,
      resolveContextSettings,
      resolveMaxOutputTokens,
      buildTurnContext,
      buildWireTurns,
      computeCompactionInputBudget,
      estimateRequestPromptTokens,
      formatTurnsForSummaryBounded,
      groupAtomicTurns,
      planCompactionPartition,
      planLimitedWindow,
      finishToolCalls,
      openAiMessage,
      toolCallScope,
      dropTurnImageParts,
      propsUrlForEndpoint,
      parseEndpointPropsVision,
      resolveModelVision,
      formatStatusLine,
      truncateMiddle,
      shrinkShellValue,
      spillText,
      composedPrompt,
      TOOL_SPECS,
      predefinedProfiles,
      domiosCommand,
      nativeOutcome,
      listCatalog,
      clearCatalogCache,
      isDeepseekEndpoint,
      parseDeepseekBalanceCents,
      listModelGroupUsage,
      clearBalanceCache,
    },
    () => host.io,
  ),
}, () => host.io);
