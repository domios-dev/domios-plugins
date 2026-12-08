import { ioThen, ioValue, type ChatSessionInfo, type ChatTimelineMarker, type FetchResult, type HostIoSteps, type UsageTokens } from "@codeterm/plugin-sdk";

type TurnContext = NonNullable<ChatSessionInfo["context"]>;
import type { ChatTurn, ContextConfig, ContextMode, Endpoint, Profile } from "./types";
import {
  appendPersistedEvent,
  save,
  type CompactionState,
  type ContextOccupancy,
  type History,
  type PersistedTimelineEvent,
} from "./history";
import { findDeclaredModel, resolveCatalogContextWindow, resolveModelMaxOutputTokens } from "./catalog";
import { assertChatCapableEndpoint } from "./providers";
import { composedPrompt } from "./prompt";
import { offeredTools } from "./policy";
import { openAiTools } from "./toolspec";
import { truncateMiddle } from "./meter";
import { headUnits, malformedBodyRejection, repairJsonBody, utf8Length } from "./textCut";
import {
  IMAGE_ATTACHMENT_ESTIMATED_TOKENS,
  dropTurnImageParts,
  formatImagePlaceholder,
} from "./images";

export const DEFAULT_CONTEXT_MODE: ContextMode = "compact";
export const DEFAULT_COMPACT_THRESHOLD = 0.8;
export const DEFAULT_RESERVE_OUTPUT_TOKENS = 4096;
export const DEFAULT_MAX_OUTPUT_TOKENS = 32_768;
export const DEFAULT_KEEP_RECENT_TURNS = 4;
export const MAX_SUMMARY_CHARS = 16384;
export const MAX_COMPACTION_OUTPUT_TOKENS = 1024;
export const MAX_COMPACTION_TIMEOUT_MS = 30_000;
export const MAX_COMPACTION_INPUT_TOKENS = 24_000;
export const ELIDED_TOOL_MARKER_PREFIX = "[tool output elided";
const COMPACTION_TOOL_EXCERPT_CHARS = 1_200;
const COMPACTION_ARGS_EXCERPT_CHARS = 400;
const COMPACTION_TEXT_EXCERPT_CHARS = 2_400;
const MIN_COMPACTION_ENTRY_CHARS = 120;
const MIN_ELIDE_TOOL_CHARS = 160;
const MAX_REPORTED_TOKENS = 10_000_000;

export class ContextWindowError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ContextWindowError";
  }
}

export class CompactionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CompactionError";
  }
}

export interface ResolvedContextSettings {
  mode: ContextMode;
  contextWindow: number | null;
  compactThreshold: number;
  reserveOutputTokens: number;
  explicitReserveOutputTokens: boolean;
  usableWindow: number | null;
  compactionThresholdTokens: number | null;
  keepRecentTurns?: number;
  pinnedState?: string;
  pinInitialUserTurn: boolean;
  compactInstructions?: string;
}

export interface AtomicTurnGroup {
  turns: ChatTurn[];
  hasUnresolvedToolCalls: boolean;
  hasToolCalls: boolean;
  startIndex: number;
  endIndex: number;
}

export interface ContextPreparedPrompt {
  resolved: ResolvedContextSettings;
  offeredNames: string[];
  tools: unknown[];
  systemPrompt: string;
  systemPromptTokens: number;
  wireTurns: ChatTurn[];
  estimatedPromptTokens: number;
  maxOutputTokens: number;
  layerSummary: string;
}

export interface ContextPrepareInput {
  history: History;
  endpoint: Endpoint;
  key: string | null;
  contextWindow: number | null;
  deadline: number;
  tokensUsed: number;
  round: number;
  completedUsageLimit: number;
  unlimitedBudgets?: boolean;
  forceCompact?: { instructions?: string };
  onHistoryCommit?: (next: History, events: PersistedTimelineEvent[]) => void;
  onTokensSpent?: (tokens: number) => void;
}

export interface ManualCompactionInput {
  history: History;
  endpoint: Endpoint;
  key: string | null;
  contextWindow: number | null;
  deadline: number;
  tokensUsed: number;
  round: number;
  completedUsageLimit: number;
  unlimitedBudgets?: boolean;
  instructions?: string;
  onHistoryCommit?: (next: History, events: PersistedTimelineEvent[]) => void;
  onTokensSpent?: (tokens: number) => void;
}

export interface ChatBackendCompactReceipt {
  sessionId: string;
  compacted: boolean;
  summaryTokens?: number;
}

export interface ManualCompactionResult {
  compacted: boolean;
  fallbackTrimmed: boolean;
  queued?: boolean;
  usedTokens: number;
  windowTokens: number | null;
  compactedTurnCount: number;
  droppedTurnCount: number;
  reason?: string;
}

const byteLength = utf8Length;

function clampReportedTokens(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  return Math.min(MAX_REPORTED_TOKENS, Math.round(value));
}

export function extractContextConfig(profile: Profile): ContextConfig | null {
  if (profile.context && typeof profile.context === "object") {
    return profile.context;
  }
  return null;
}

export function resolveMaxOutputTokens(
  profile: Profile,
  endpoint: Endpoint,
): number {
  const declared = resolveModelMaxOutputTokens(endpoint, profile.model);
  if (declared !== null && Number.isSafeInteger(declared) && declared > 0) {
    return clampReportedTokens(declared);
  }
  const cfg = extractContextConfig(profile);
  if (
    cfg?.reserveOutputTokens !== undefined &&
    Number.isSafeInteger(cfg.reserveOutputTokens) &&
    cfg.reserveOutputTokens > DEFAULT_MAX_OUTPUT_TOKENS
  ) {
    return clampReportedTokens(cfg.reserveOutputTokens);
  }
  return DEFAULT_MAX_OUTPUT_TOKENS;
}

export function resolveContextWindow(
  profile: Profile,
  endpoint: Endpoint,
  discoveredContextWindow: number | null = null,
): number | null {
  const cfg = extractContextConfig(profile);
  if (cfg?.windowTokens !== undefined && Number.isSafeInteger(cfg.windowTokens) && cfg.windowTokens > 0) {
    return clampReportedTokens(cfg.windowTokens);
  }
  const declared = findDeclaredModel(endpoint, profile.model);
  if (declared && declared.contextWindow !== undefined) {
    return declared.contextWindow === null ? null : clampReportedTokens(declared.contextWindow);
  }
  if (
    discoveredContextWindow !== null &&
    Number.isSafeInteger(discoveredContextWindow) &&
    discoveredContextWindow > 0
  ) {
    return clampReportedTokens(discoveredContextWindow);
  }
  return null;
}

export function* resolveEffectiveContextWindow(
  profile: Profile,
  endpoint: Endpoint,
  allEndpoints?: readonly Endpoint[],
): HostIoSteps<number | null> {
  const cfg = extractContextConfig(profile);
  if (cfg?.windowTokens !== undefined && Number.isSafeInteger(cfg.windowTokens) && cfg.windowTokens > 0) {
    return clampReportedTokens(cfg.windowTokens);
  }
  const found = yield* resolveCatalogContextWindow(endpoint, profile.model, allEndpoints);
  return found === null ? null : clampReportedTokens(found);
}

export function resolveContextSettings(
  profile: Profile,
  endpoint: Endpoint,
  discoveredContextWindow: number | null = null,
): ResolvedContextSettings {
  const cfg = extractContextConfig(profile);
  const mode: ContextMode = cfg?.mode ?? DEFAULT_CONTEXT_MODE;
  const compactThreshold = cfg?.compactThreshold ?? DEFAULT_COMPACT_THRESHOLD;
  const contextWindow = resolveContextWindow(profile, endpoint, discoveredContextWindow);
  const explicitReserveOutputTokens = cfg?.reserveOutputTokens !== undefined;

  let reserveOutputTokens: number;
  if (cfg?.reserveOutputTokens !== undefined) {
    reserveOutputTokens = cfg.reserveOutputTokens;
  } else if (contextWindow !== null) {
    const desiredOutputTokens = resolveMaxOutputTokens(profile, endpoint);
    reserveOutputTokens = Math.min(desiredOutputTokens, Math.max(1, Math.floor(contextWindow * 0.25)));
  } else {
    reserveOutputTokens = DEFAULT_RESERVE_OUTPUT_TOKENS;
  }

  let usableWindow: number | null = null;
  let compactionThresholdTokens: number | null = null;
  if (contextWindow !== null) {
    usableWindow = contextWindow - reserveOutputTokens;
    if (usableWindow <= 0) {
      throw new ContextWindowError(
        `context reserveOutputTokens (${reserveOutputTokens}) must be smaller than effective contextWindow (${contextWindow})`,
      );
    }
    if (mode === "compact") {
      compactionThresholdTokens = Math.max(1, Math.min(contextWindow, Math.floor(usableWindow * compactThreshold)));
    }
  }

  return {
    mode,
    contextWindow,
    compactThreshold,
    reserveOutputTokens,
    explicitReserveOutputTokens,
    usableWindow,
    compactionThresholdTokens,
    keepRecentTurns: cfg?.keepRecentTurns,
    pinnedState: cfg?.pinnedState,
    pinInitialUserTurn: cfg?.pinInitialUserTurn === true,
    compactInstructions: cfg?.compactInstructions,
  };
}

export function assertContextConfiguration(resolved: ResolvedContextSettings): void {
  if (resolved.mode === "limited" && resolved.contextWindow === null) {
    throw new ContextWindowError(
      "limited context mode requires a known contextWindow (set profile.context.windowTokens or configure model contextWindow)",
    );
  }
  if (resolved.contextWindow !== null && (resolved.usableWindow === null || resolved.usableWindow <= 0)) {
    throw new ContextWindowError("usable context window must be positive");
  }
}

/** Projects Rotterdom occupancy/window/threshold to Gauge's shared TurnContext contract. */
export function buildTurnContext(
  occupancy: ContextOccupancy | undefined,
  resolved: ResolvedContextSettings,
  tokensPerSec?: number,
): TurnContext | undefined {
  const speed =
    tokensPerSec !== undefined && Number.isFinite(tokensPerSec) && tokensPerSec > 0
      ? { tokens_per_sec: Math.round(tokensPerSec * 10) / 10 }
      : {};
  if (resolved.contextWindow !== null) {
    const windowTokens = clampReportedTokens(resolved.contextWindow);
    const used = occupancy ? clampReportedTokens(occupancy.usedTokens) : 0;
    const rawThreshold =
      resolved.mode === "compact" && resolved.compactionThresholdTokens !== null
        ? Math.min(clampReportedTokens(resolved.compactionThresholdTokens), windowTokens)
        : undefined;
    const threshold = rawThreshold !== undefined && rawThreshold > 0 ? rawThreshold : undefined;
    return {
      used_tokens: used,
      window_tokens: windowTokens,
      ...(threshold !== undefined ? { compaction_threshold_tokens: threshold } : {}),
      cost_usd: null,
      ...speed,
      source: "rotterdom",
    };
  }
  if (occupancy !== undefined) {
    return {
      used_tokens: clampReportedTokens(occupancy.usedTokens),
      window_tokens: 0,
      cost_usd: null,
      ...speed,
      source: "rotterdom",
    };
  }
  return undefined;
}

export function estimateTextTokens(text: string): number {
  if (!text) return 0;
  return Math.ceil(byteLength(text) / 3);
}

export function estimateTurnTokens(turn: ChatTurn): number {
  let tokens = 6 + estimateTextTokens(turn.content);
  if (turn.meter) tokens += estimateTextTokens(turn.meter) + 1;
  if (turn.toolCallId) tokens += estimateTextTokens(turn.toolCallId);
  if (turn.attachments?.length) tokens += turn.attachments.length * IMAGE_ATTACHMENT_ESTIMATED_TOKENS;
  for (const call of turn.toolCalls ?? []) {
    tokens += 8 + estimateTextTokens(call.id) + estimateTextTokens(call.name) + estimateTextTokens(call.arguments);
  }
  return tokens;
}

export function estimateToolsTokens(tools: readonly unknown[]): number {
  if (!tools.length) return 0;
  return estimateTextTokens(JSON.stringify(tools));
}

export function estimateGroupTokens(group: AtomicTurnGroup): number {
  let total = 0;
  for (const turn of group.turns) total += estimateTurnTokens(turn);
  return total;
}

/** Partitions turns into indivisible atomic units so a tool call is never split from its results. */
export function groupAtomicTurns(turns: readonly ChatTurn[]): AtomicTurnGroup[] {
  const groups: AtomicTurnGroup[] = [];
  let i = 0;
  while (i < turns.length) {
    const current = turns[i];
    if (current.role === "assistant" && current.toolCalls?.length) {
      const start = i;
      const expectedIds = new Set(current.toolCalls.map((call) => call.id));
      const answeredIds = new Set<string>();
      const unit: ChatTurn[] = [current];
      i++;
      while (i < turns.length && turns[i].role === "tool") {
        const toolTurn = turns[i];
        unit.push(toolTurn);
        if (toolTurn.toolCallId && expectedIds.has(toolTurn.toolCallId)) {
          answeredIds.add(toolTurn.toolCallId);
        }
        i++;
      }
      groups.push({
        turns: unit,
        hasUnresolvedToolCalls: answeredIds.size < expectedIds.size,
        hasToolCalls: true,
        startIndex: start,
        endIndex: i,
      });
      continue;
    }
    if (current.role === "tool" && groups.length > 0) {
      const prev = groups[groups.length - 1];
      prev.turns.push(current);
      prev.endIndex = i + 1;
      i++;
      continue;
    }
    groups.push({
      turns: [current],
      hasUnresolvedToolCalls: false,
      hasToolCalls: false,
      startIndex: i,
      endIndex: i + 1,
    });
    i++;
  }
  return groups;
}

export function buildWireTurns(
  turns: readonly ChatTurn[],
  resolved: ResolvedContextSettings,
  compaction?: CompactionState,
): ChatTurn[] {
  const out: ChatTurn[] = [];
  if (resolved.pinnedState) {
    out.push({ role: "user", content: `[Pinned session state]\n${resolved.pinnedState}` });
  }
  const hasSummary = resolved.mode === "compact" && Boolean(compaction?.summary);
  if (resolved.pinInitialUserTurn && turns.length > 0 && turns[0].role === "user") {
    out.push(turns[0]);
    if (hasSummary) {
      out.push({ role: "user", content: `[Compacted conversation summary]\n${compaction!.summary}` });
    }
    for (let i = 1; i < turns.length; i++) out.push(turns[i]);
    return out;
  }
  if (hasSummary) {
    out.push({ role: "user", content: `[Compacted conversation summary]\n${compaction!.summary}` });
  }
  for (const turn of turns) out.push(turn);
  return out;
}

export function estimateFullPromptTokens(
  systemPrompt: string,
  wireTurns: readonly ChatTurn[],
  tools: readonly unknown[],
): { total: number; systemPromptTokens: number } {
  const systemPromptTokens = 8 + estimateTextTokens(systemPrompt) + estimateToolsTokens(tools);
  let turnTokens = 0;
  for (const turn of wireTurns) turnTokens += estimateTurnTokens(turn);
  return { total: systemPromptTokens + turnTokens, systemPromptTokens };
}

export function estimateRequestPromptTokens(
  systemPrompt: string,
  wireTurns: readonly ChatTurn[],
  tools: readonly unknown[],
  history: History,
): { estimatedPromptTokens: number; systemPromptTokens: number; deltaTokens: number; densityScale: number } {
  const full = estimateFullPromptTokens(systemPrompt, wireTurns, tools);
  const lastOcc = history.occupancy;
  const epoch = history.compaction?.epoch ?? 0;
  if (
    lastOcc &&
    lastOcc.measured &&
    lastOcc.compactionEpoch === epoch &&
    lastOcc.atTurnCount <= history.turns.length
  ) {
    let deltaTokens = 0;
    for (let i = lastOcc.atTurnCount; i < history.turns.length; i++) {
      deltaTokens += estimateTurnTokens(history.turns[i]);
    }
    const sysDelta =
      lastOcc.systemPromptTokens !== undefined
        ? Math.max(0, full.systemPromptTokens - lastOcc.systemPromptTokens)
        : 0;
    const prefixEstimated = Math.max(1, full.total - deltaTokens - sysDelta);
    const densityScale = Math.max(1, Math.min(4, lastOcc.usedTokens / prefixEstimated));
    return {
      estimatedPromptTokens: lastOcc.usedTokens + deltaTokens + sysDelta,
      systemPromptTokens: full.systemPromptTokens,
      deltaTokens,
      densityScale,
    };
  }
  return {
    estimatedPromptTokens: full.total,
    systemPromptTokens: full.systemPromptTokens,
    deltaTokens: 0,
    densityScale: 1,
  };
}

/** Finds the earliest group index that must stay verbatim (active tail + pending/unresolved tool group). */
function findMandatoryTailStart(groups: readonly AtomicTurnGroup[]): number {
  if (!groups.length) return 0;
  let start = groups.length - 1;
  // Pin only the single active/pending tail tool group (at end, or immediately before a trailing user follow-up).
  if (
    groups[start].turns.length === 1 &&
    groups[start].turns[0].role === "user" &&
    start > 0 &&
    groups[start - 1].hasToolCalls
  ) {
    start -= 1;
  }
  for (let i = 0; i < start; i++) {
    if (groups[i].hasUnresolvedToolCalls) {
      start = i;
      break;
    }
  }
  return start;
}

export interface PartitionPlan {
  pinnedInitial: AtomicTurnGroup | null;
  droppedGroups: AtomicTurnGroup[];
  keptTail: AtomicTurnGroup[];
}

export function planLimitedWindow(
  groups: readonly AtomicTurnGroup[],
  resolved: ResolvedContextSettings,
  fixedOverheadTokens: number,
): PartitionPlan {
  if (resolved.usableWindow === null) {
    throw new ContextWindowError("limited context mode requires a known contextWindow");
  }
  const hasPinnedInitial =
    resolved.pinInitialUserTurn &&
    groups.length > 0 &&
    groups[0].turns.length === 1 &&
    groups[0].turns[0].role === "user";
  const pinnedInitial = hasPinnedInitial ? groups[0] : null;
  const rest = hasPinnedInitial ? groups.slice(1) : [...groups];
  const pinnedTokens = fixedOverheadTokens + (pinnedInitial ? estimateGroupTokens(pinnedInitial) : 0);

  if (!rest.length) {
    if (pinnedTokens > resolved.usableWindow) {
      throw new ContextWindowError(
        `context window exceeded: pinned prompt and state require ~${pinnedTokens} tokens, exceeding usable window ${resolved.usableWindow}`,
      );
    }
    return { pinnedInitial, droppedGroups: [], keptTail: [] };
  }

  const mandatoryStart = findMandatoryTailStart(rest);
  const mandatoryTail = rest.slice(mandatoryStart);
  let tailTokens = 0;
  for (const g of mandatoryTail) tailTokens += estimateGroupTokens(g);

  if (pinnedTokens + tailTokens > resolved.usableWindow) {
    throw new ContextWindowError(
      `context window exceeded: pinned prompt/state and indivisible active turn group require ~${pinnedTokens + tailTokens} tokens, exceeding usable window ${resolved.usableWindow}`,
    );
  }

  const maxGroups =
    resolved.keepRecentTurns !== undefined
      ? Math.max(resolved.keepRecentTurns, mandatoryTail.length)
      : rest.length;

  let keptStart = mandatoryStart;
  for (let i = mandatoryStart - 1; i >= 0; i--) {
    const keptCount = rest.length - keptStart;
    if (keptCount >= maxGroups) break;
    const cost = estimateGroupTokens(rest[i]);
    if (pinnedTokens + tailTokens + cost > resolved.usableWindow) break;
    tailTokens += cost;
    keptStart = i;
  }

  return {
    pinnedInitial,
    droppedGroups: rest.slice(0, keptStart),
    keptTail: rest.slice(keptStart),
  };
}

export function planCompactionPartition(
  groups: readonly AtomicTurnGroup[],
  resolved: ResolvedContextSettings,
  fixedOverheadTokens: number,
  densityScale = 1,
): PartitionPlan {
  if (resolved.usableWindow === null) {
    throw new ContextWindowError("compaction requires a known contextWindow");
  }
  const hasPinnedInitial =
    resolved.pinInitialUserTurn &&
    groups.length > 0 &&
    groups[0].turns.length === 1 &&
    groups[0].turns[0].role === "user";
  const pinnedInitial = hasPinnedInitial ? groups[0] : null;
  const rest = hasPinnedInitial ? groups.slice(1) : [...groups];
  const scale = Number.isFinite(densityScale) && densityScale > 1 ? densityScale : 1;
  const pinnedTokens = Math.ceil((fixedOverheadTokens + (pinnedInitial ? estimateGroupTokens(pinnedInitial) : 0)) * scale);

  if (!rest.length) {
    return { pinnedInitial, droppedGroups: [], keptTail: [] };
  }

  const mandatoryStart = findMandatoryTailStart(rest);
  const mandatoryTail = rest.slice(mandatoryStart);
  let tailTokens = 0;
  for (const g of mandatoryTail) tailTokens += Math.ceil(estimateGroupTokens(g) * scale);

  const keepTarget = Math.max(resolved.keepRecentTurns ?? DEFAULT_KEEP_RECENT_TURNS, mandatoryTail.length);
  const thresholdCeiling = resolved.compactionThresholdTokens ?? resolved.usableWindow;
  const summaryReserve = Math.min(MAX_COMPACTION_OUTPUT_TOKENS, resolved.reserveOutputTokens);
  const tailBudget = Math.max(
    tailTokens,
    Math.floor(Math.max(0, thresholdCeiling - pinnedTokens - summaryReserve) * 0.65),
  );

  let keptStart = mandatoryStart;
  for (let i = mandatoryStart - 1; i >= 0; i--) {
    const keptCount = rest.length - keptStart;
    if (keptCount >= keepTarget) break;
    const cost = Math.ceil(estimateGroupTokens(rest[i]) * scale);
    if (tailTokens + cost > tailBudget) break;
    tailTokens += cost;
    keptStart = i;
  }

  // Compaction only runs when occupancy crossed the threshold: never skip compaction by keeping
  // all older completed groups before the active tail.
  if (keptStart === 0 && mandatoryStart > 0) {
    keptStart = Math.max(1, Math.ceil(mandatoryStart / 2));
  }

  return {
    pinnedInitial,
    droppedGroups: rest.slice(0, keptStart),
    keptTail: rest.slice(keptStart),
  };
}

function formatTurnEntryForSummary(
  turn: ChatTurn,
  caps?: { toolChars: number; argsChars: number; textChars: number },
): string {
  if (turn.role === "assistant" && turn.toolCalls?.length) {
    const calls = turn.toolCalls
      .map((c) => {
        const args = caps ? truncateMiddle(c.arguments, caps.argsChars) : c.arguments;
        return `${c.name}(${args})`;
      })
      .join("; ");
    const content = turn.content
      ? `${caps ? truncateMiddle(turn.content, caps.textChars) : turn.content}\n`
      : "";
    return `ASSISTANT: ${content}[tool_calls: ${calls}]`;
  }
  if (turn.role === "tool") {
    const content = caps ? truncateMiddle(turn.content, caps.toolChars) : turn.content;
    return `TOOL(${turn.toolCallId ?? ""}): ${content}`;
  }
  const content = caps ? truncateMiddle(turn.content, caps.textChars) : turn.content;
  const images = turn.attachments?.length
    ? turn.attachments.map(formatImagePlaceholder).join(" ")
    : "";
  const combined = content && images ? `${content} ${images}` : content || images;
  return `${turn.role.toUpperCase()}: ${combined}`;
}

function formatTurnsForSummary(priorSummary: string | undefined, groups: readonly AtomicTurnGroup[]): string {
  const parts: string[] = [];
  if (priorSummary) {
    parts.push("Prior summary:\n" + priorSummary);
  }
  parts.push("Conversation turns to fold into the updated summary:");
  for (const group of groups) {
    for (const turn of group.turns) {
      parts.push(formatTurnEntryForSummary(turn));
    }
  }
  return parts.join("\n\n");
}

/** Computes a hard input token budget for the compaction request so it always fits inside contextWindow. */
export function computeCompactionInputBudget(
  contextWindow: number | null,
  systemPrompt: string,
  maxOutputTokens: number,
): number {
  const effectiveMaxOutput = Math.max(1, Math.min(MAX_COMPACTION_OUTPUT_TOKENS, maxOutputTokens));
  if (contextWindow === null) {
    return MAX_COMPACTION_INPUT_TOKENS;
  }
  const systemTokens = 16 + estimateTextTokens(systemPrompt);
  const margin = Math.max(32, Math.floor(contextWindow * 0.15));
  const hardAvailable = Math.max(64, contextWindow - effectiveMaxOutput - systemTokens - margin);
  const scaledWindowBudget = Math.max(64, Math.floor((contextWindow - effectiveMaxOutput) * 0.75) - systemTokens);
  return Math.max(64, Math.min(MAX_COMPACTION_INPUT_TOKENS, hardAvailable, scaledWindowBudget));
}

function clampToTokenBudget(text: string, tokenBudget: number): string {
  let result = text;
  for (let attempt = 0; attempt < 8 && estimateTextTokens(result) > tokenBudget; attempt++) {
    const est = estimateTextTokens(result);
    const ratio = (tokenBudget * 0.9) / Math.max(1, est);
    const nextChars = Math.max(32, Math.floor(result.length * ratio) - 48);
    if (nextChars >= result.length) {
      result = headUnits(result, Math.max(1, Math.floor(result.length * 0.8)));
    } else {
      result = truncateMiddle(result, nextChars);
    }
  }
  if (estimateTextTokens(result) > tokenBudget) {
    // Hard byte-safe fallback when multi-byte UTF-8 still exceeds the token budget.
    let lo = 0;
    let hi = result.length;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (estimateTextTokens(headUnits(result, mid)) <= tokenBudget) lo = mid;
      else hi = mid - 1;
    }
    result = headUnits(result, lo);
  }
  return result;
}

/**
 * Formats dropped turns + optional prior summary for a compaction call strictly under `inputTokenBudget`.
 * Keeps full text when it already fits; otherwise excerpts tool outputs/args to head/tail slices and
 * bounds entry count so the summarization request can never exceed the model window.
 */
export function formatTurnsForSummaryBounded(
  priorSummary: string | undefined,
  groups: readonly AtomicTurnGroup[],
  inputTokenBudget: number,
): string {
  const budget = Math.max(64, Math.floor(inputTokenBudget));
  const raw = formatTurnsForSummary(priorSummary, groups);
  if (estimateTextTokens(raw) <= budget) {
    return raw;
  }

  const headerParts: string[] = [];
  if (priorSummary) {
    const priorCharCap = Math.max(200, Math.floor(budget * 0.35 * 2.5));
    headerParts.push("Prior summary:\n" + truncateMiddle(priorSummary, priorCharCap));
  }
  headerParts.push("Conversation turns to fold into the updated summary:");

  const allTurns = groups.flatMap((g) => g.turns);

  // Pass 1: excerpt bulky tool outputs, large tool arguments, and long prose turns.
  const pass1Parts = [
    ...headerParts,
    ...allTurns.map((turn) =>
      formatTurnEntryForSummary(turn, {
        toolChars: COMPACTION_TOOL_EXCERPT_CHARS,
        argsChars: COMPACTION_ARGS_EXCERPT_CHARS,
        textChars: COMPACTION_TEXT_EXCERPT_CHARS,
      }),
    ),
  ];
  const pass1 = pass1Parts.join("\n\n");
  if (estimateTextTokens(pass1) <= budget) {
    return pass1;
  }

  // Pass 2: shrink per-entry budgets proportionally; if turn count is still huge, keep oldest + newest segments.
  const headerText = headerParts.join("\n\n");
  const remainingTokens = Math.max(32, budget - estimateTextTokens(headerText) - 8);
  const perEntryChars = Math.floor((remainingTokens * 2.4) / Math.max(1, allTurns.length));

  if (perEntryChars >= MIN_COMPACTION_ENTRY_CHARS) {
    const pass2Parts = [
      ...headerParts,
      ...allTurns.map((turn) =>
        formatTurnEntryForSummary(turn, {
          toolChars: perEntryChars,
          argsChars: Math.max(80, Math.floor(perEntryChars * 0.4)),
          textChars: perEntryChars,
        }),
      ),
    ];
    const pass2 = pass2Parts.join("\n\n");
    if (estimateTextTokens(pass2) <= budget) {
      return pass2;
    }
    return clampToTokenBudget(pass2, budget);
  }

  const maxEntries = Math.max(2, Math.floor((remainingTokens * 2.4) / (MIN_COMPACTION_ENTRY_CHARS + 32)));
  const entryCaps = {
    toolChars: MIN_COMPACTION_ENTRY_CHARS,
    argsChars: 80,
    textChars: MIN_COMPACTION_ENTRY_CHARS,
  };
  let selectedParts: string[];
  if (allTurns.length <= maxEntries) {
    selectedParts = allTurns.map((turn) => formatTurnEntryForSummary(turn, entryCaps));
  } else {
    const headCount = Math.max(1, Math.ceil(maxEntries / 2));
    const tailCount = Math.max(1, maxEntries - headCount);
    const omitted = allTurns.length - headCount - tailCount;
    selectedParts = [
      ...allTurns.slice(0, headCount).map((turn) => formatTurnEntryForSummary(turn, entryCaps)),
      `[${omitted} intermediate turns omitted to fit compaction input budget]`,
      ...allTurns.slice(allTurns.length - tailCount).map((turn) => formatTurnEntryForSummary(turn, entryCaps)),
    ];
  }
  return clampToTokenBudget([...headerParts, ...selectedParts].join("\n\n"), budget);
}

function allocateEvent(
  history: History,
  spec: { content: string; systemSubtype: string; timelineMarker?: ChatTimelineMarker },
): PersistedTimelineEvent {
  const seq = history.nextRow ?? 0;
  history.nextRow = seq + 1;
  const event: PersistedTimelineEvent = {
    id: `row_${history.id}_${seq}`,
    type: "system",
    content: spec.content,
    systemSubtype: spec.systemSubtype,
    ...(spec.timelineMarker ? { timelineMarker: spec.timelineMarker } : {}),
    seq,
  };
  appendPersistedEvent(history, event);
  return event;
}

const DEFAULT_COMPACTION_SYSTEM_PROMPT =
  "Produce one concise, factual continuation summary for this session. Preserve active goals, decisions, touched file paths and edits, command/Domios outcomes, and open items. Do not invent facts or call tools.";

/** The retry after an empty or unusable summary: shorter input, a stricter format and no thinking. */
const STRICT_COMPACTION_SYSTEM_PROMPT =
  "Write the continuation summary of the conversation below now. Output only short plain bullet points under the headings Goals, Decisions, Files, Open tasks; at most 250 words. No preamble, no reasoning, no tool calls.";

export function buildCompactionSystemPrompt(compactInstructions?: string): string {
  const custom = compactInstructions?.trim();
  if (!custom) return DEFAULT_COMPACTION_SYSTEM_PROMPT;
  return `${DEFAULT_COMPACTION_SYSTEM_PROMPT}\n\nDomain-specific compaction instructions:\n${custom}`;
}

/**
 * Why a summary request produced no summary; `answered` failures (the model replied, unusably) are retried. An
 * answer that was parsed still spent `tokens` (and reported `usage`): they count against the budgets.
 */
class SummaryFailure extends CompactionError {
  constructor(
    message: string,
    readonly answered: boolean,
    readonly reasoned = false,
    readonly tokens = 0,
    readonly usage?: UsageTokens,
  ) {
    super(message);
  }
}

/** Removes inline thinking (`<think>…</think>`, or an unclosed one cut off by the output limit) from an answer. */
export function stripThinking(text: string): string {
  return text.replace(/<think>[\s\S]*?<\/think>/g, "").replace(/<think>[\s\S]*$/, "").trim();
}

/** Reasoning the endpoint returned beside the answer (`reasoning_content` / `reasoning`), and the finish reason. */
function responseShape(body: string): { reasoning: boolean; finish: string | null } {
  try {
    const data = JSON.parse(body) as { choices?: { finish_reason?: unknown; message?: Record<string, unknown> }[] };
    const choice = data.choices?.[0];
    const message = choice?.message ?? {};
    const reasoning = [message.reasoning_content, message.reasoning].some((value) => typeof value === "string" && value.trim() !== "");
    return { reasoning, finish: typeof choice?.finish_reason === "string" ? choice.finish_reason : null };
  } catch {
    return { reasoning: false, finish: null };
  }
}

function* runSummarizationRequest(
  endpoint: Endpoint,
  profile: Profile,
  key: string | null,
  priorSummary: string | undefined,
  groups: readonly AtomicTurnGroup[],
  maxTokens: number,
  timeoutMs: number,
  contextWindow: number | null,
  compactInstructions?: string,
  strict?: { noThinking: boolean },
): HostIoSteps<{ summary: string; tokens: number; usage?: UsageTokens }> {
  const adapter = assertChatCapableEndpoint(endpoint, profile.model);
  const systemPrompt = strict ? STRICT_COMPACTION_SYSTEM_PROMPT : buildCompactionSystemPrompt(compactInstructions);
  const effectiveMaxTokens = Math.max(1, Math.min(MAX_COMPACTION_OUTPUT_TOKENS, maxTokens));
  const fullBudget = computeCompactionInputBudget(contextWindow, systemPrompt, effectiveMaxTokens);
  const inputBudget = strict ? Math.max(64, Math.floor(fullBudget / 2)) : fullBudget;
  const userContent = formatTurnsForSummaryBounded(priorSummary, groups, inputBudget);
  // A summary needs no thinking: a thinking model can spend the whole output budget reasoning and answer nothing.
  // Thinking is switched off where the endpoint is known to take the switch (configured, or seen reasoning).
  const noThinking = strict?.noThinking || profile.params?.enable_thinking !== undefined;
  const req = adapter.buildChatRequest!({
    endpoint,
    model: profile.model,
    systemPrompt,
    turns: [{ role: "user", content: userContent }],
    tools: [],
    maxTokens: effectiveMaxTokens,
    timeoutMs: Math.max(1, Math.min(MAX_COMPACTION_TIMEOUT_MS, timeoutMs)),
    stream: false,
    params: { temperature: 0, ...(noThinking ? { enable_thinking: false } : {}) },
    key,
  });
  // The retry after a failure sends its text in the repaired, ASCII-escaped form: a server that could not parse
  // the first body gets one it can.
  if (strict) req.body = repairJsonBody(req.body);

  let result: FetchResult;
  try {
    result = yield* ioThen(host.io.fetch(req), (reply: FetchResult) => reply);
  } catch (error) {
    throw new SummaryFailure(`compaction request failed: ${String(error)}`, false);
  }

  if (result.error || !result.status || result.status < 200 || result.status >= 300) {
    // A request the server refused as too large or malformed is retried shorter (and repaired); an unreachable
    // server is not. A host job that was lost before it answered ("job not found": a plugin reload drops the
    // jobs of the VM it replaces) is tried once more as well.
    const retryable = result.error
      ? /^job not found$/i.test(result.error.trim())
      : result.status === 400 ||
        result.status === 413 ||
        result.status === 422 ||
        malformedBodyRejection(result.status, result.body);
    throw new SummaryFailure(
      result.error
        ? `compaction failed: ${result.error}`
        : `compaction failed with HTTP ${result.status ?? "unknown"}`,
      retryable,
    );
  }

  const shape = responseShape(result.body || "");
  let parsed: { turn: ChatTurn; tokens: number; usage?: UsageTokens };
  try {
    parsed = adapter.parseChatResponse!(result.body || "");
  } catch (error) {
    throw new SummaryFailure(`compaction response invalid: ${String(error)}`, true, shape.reasoning);
  }

  if (parsed.turn.toolCalls?.length) {
    throw new SummaryFailure("compaction response unexpectedly emitted tool calls", true, shape.reasoning, parsed.tokens, parsed.usage);
  }
  const raw = parsed.turn.content ?? "";
  const reasoned = shape.reasoning || raw.includes("<think>");
  const summary = headUnits(stripThinking(raw), MAX_SUMMARY_CHARS);
  if (!summary) {
    const why = reasoned
      ? `only reasoning${shape.finish === "length" ? " before the output limit" : ""}`
      : shape.finish === "length"
        ? "nothing before the output limit"
        : "an empty summary";
    throw new SummaryFailure(`compaction response returned ${why}`, true, reasoned, parsed.tokens, parsed.usage);
  }
  return { summary, tokens: parsed.tokens, usage: parsed.usage };
}

const EXTRACT_TEXT_CHARS = 280;
const EXTRACT_ITEMS = 8;
const EXTRACT_FILES = 40;
/** An earlier summary is never cut below a model summary's cap. */
const EXTRACT_PRIOR_CHARS = MAX_SUMMARY_CHARS;
const EXTRACT_MAX_CHARS = 8000;
/** What an extractive summary adds to a kept earlier summary at least (when its budget does not allow more). */
const EXTRACT_MIN_NEW_TOKENS = 128;
/** The extractive summary's heading and the earlier summary's label. */
const EXTRACT_HEAD_TOKENS = 32;
/** What fallback trimming gives the new facts of its summary at least, where the window has room. */
const FALLBACK_SUMMARY_MIN_TOKENS = 64;
const PATH_ARG_KEYS = ["path", "file_path", "filePath", "file", "target", "cwd"];

function oneLine(text: string, chars: number): string {
  return truncateMiddle(text.replace(/\s+/g, " ").trim(), chars);
}

/**
 * A deterministic summary of turns leaving the context, for when the model returns none: the earlier summary,
 * the user's goals, the assistant's latest conclusions, files touched and commands run, and the open request.
 */
export function extractiveSummary(
  priorSummary: string | undefined,
  groups: readonly AtomicTurnGroup[],
  maxTokens = MAX_COMPACTION_OUTPUT_TOKENS,
): string {
  const turns = groups.flatMap((group) => group.turns);
  const asks = turns.filter((turn) => turn.role === "user" && !turn.synthetic && turn.content.trim());
  const answers = turns.filter((turn) => turn.role === "assistant" && turn.content.trim());
  const files = new Map<string, Set<string>>();
  const commands: string[] = [];
  const failures: string[] = [];
  const names = new Map<string, string>();
  for (const turn of turns) {
    for (const call of turn.toolCalls ?? []) {
      names.set(call.id, call.name);
      let args: unknown;
      try {
        args = JSON.parse(call.arguments);
      } catch {
        continue;
      }
      if (!args || typeof args !== "object") continue;
      const record = args as Record<string, unknown>;
      for (const key of PATH_ARG_KEYS) {
        const value = record[key];
        if (typeof value === "string" && value.trim() && value.length <= 400) {
          if (!files.has(value)) files.set(value, new Set());
          files.get(value)!.add(call.name);
        }
      }
      for (const key of ["command", "cmd"]) {
        const value = record[key];
        if (typeof value === "string" && value.trim()) commands.push(oneLine(value, 160));
      }
    }
    if (turn.role === "tool" && turn.toolCallId && /^\s*\{\s*"error"/.test(turn.content)) {
      failures.push(`${names.get(turn.toolCallId) ?? "tool"}: ${oneLine(turn.content, 160)}`);
    }
  }

  const parts: string[] = [];
  if (asks.length) {
    const picked = asks.length > EXTRACT_ITEMS ? [asks[0], ...asks.slice(-(EXTRACT_ITEMS - 1))] : asks;
    parts.push(`Goals and requests:\n${picked.map((turn) => `- ${oneLine(turn.content, EXTRACT_TEXT_CHARS)}`).join("\n")}`);
  }
  if (answers.length) {
    parts.push(`Decisions and findings:\n${answers.slice(-EXTRACT_ITEMS).map((turn) => `- ${oneLine(turn.content, EXTRACT_TEXT_CHARS)}`).join("\n")}`);
  }
  if (files.size) {
    const listed = [...files].slice(-EXTRACT_FILES).map(([path, tools]) => `- ${path} (${[...tools].join(", ")})`);
    parts.push(`Files touched:\n${listed.join("\n")}`);
  }
  if (commands.length) parts.push(`Commands run:\n${commands.slice(-EXTRACT_ITEMS).map((command) => `- ${command}`).join("\n")}`);
  if (failures.length) parts.push(`Failed tool calls:\n${failures.slice(-EXTRACT_ITEMS).map((line) => `- ${line}`).join("\n")}`);
  const last = asks[asks.length - 1];
  if (last) parts.push(`Open task (latest request in this span): ${oneLine(last.content, EXTRACT_TEXT_CHARS * 2)}`);

  // The earlier summary stays whole (it is the only record of older turns); the new facts take what the budget
  // leaves. Only an earlier summary larger than the whole budget is cut.
  const head = `Extractive summary of ${turns.length} earlier turns (the model returned no summary).`;
  const prior = priorSummary?.trim();
  const fixed = prior ? `${head}\n\nEarlier summary:\n${truncateMiddle(prior, EXTRACT_PRIOR_CHARS)}` : head;
  const room = maxTokens - estimateTextTokens(fixed) - 1;
  if (!parts.length || room < 8) return clampToTokenBudget(fixed, Math.max(1, maxTokens));
  return `${fixed}\n\n${clampToTokenBudget(truncateMiddle(parts.join("\n\n"), EXTRACT_MAX_CHARS), room)}`;
}

/** The size an extractive summary may take in place of a model summary limited to `maxTokens` output tokens. */
function extractiveBudget(priorSummary: string | undefined, maxTokens: number): number {
  const limit = Math.max(1, Math.min(MAX_COMPACTION_OUTPUT_TOKENS, maxTokens));
  // The earlier summary was already in the prompt and is kept whole, so the summary may exceed the limit by it.
  const prior = priorSummary?.trim();
  return prior ? Math.max(limit, estimateTextTokens(prior) + EXTRACT_MIN_NEW_TOKENS) : limit;
}

/**
 * The summary of `groups` folded into the prior one: the model's, retried once with a strict prompt (and no
 * thinking when the endpoint reasons) after an unusable answer, then an extractive one. `failure` is set when the
 * summary is not the model's; a request that reached no answer (server down, refused) keeps throwing. `budget`
 * is what the run has left (null: unlimited); an unusable answer is paid from it before the retry.
 */
export function* summarizeWithFallback(
  args: Parameters<typeof runSummarizationRequest>,
  budget: { tokens: number | null; deadline: number | null },
): HostIoSteps<{ summary: string; tokens: number; usage: UsageTokens[]; failure?: string }> {
  let first: SummaryFailure;
  try {
    const done = yield* runSummarizationRequest(...args);
    return { summary: done.summary, tokens: done.tokens, usage: done.usage ? [done.usage] : [] };
  } catch (error) {
    if (!(error instanceof SummaryFailure)) throw error;
    first = error;
  }
  if (!first.answered) throw first;
  // The unusable answer was paid for: it counts, and the retry gets only what the budgets have left.
  let tokens = first.tokens;
  const usage = first.usage ? [first.usage] : [];
  const extractive = (failure: string) => ({
    summary: extractiveSummary(args[3], args[4], extractiveBudget(args[3], args[5])),
    tokens,
    usage,
    failure,
  });
  const tokensLeft = budget.tokens === null ? null : budget.tokens - tokens;
  const msLeft = budget.deadline === null ? args[6] : budget.deadline - host.unixNowMs();
  if ((tokensLeft !== null && tokensLeft <= 0) || msLeft <= 0) {
    return extractive(`${first.message}; no ${msLeft <= 0 ? "time" : "tokens"} left for a retry`);
  }
  const strictArgs = [...args] as Parameters<typeof runSummarizationRequest>;
  if (tokensLeft !== null) strictArgs[5] = Math.min(args[5], tokensLeft);
  strictArgs[6] = Math.min(args[6], msLeft);
  strictArgs[9] = { noThinking: first.reasoned };
  try {
    const done = yield* runSummarizationRequest(...strictArgs);
    return { summary: done.summary, tokens: tokens + done.tokens, usage: done.usage ? [...usage, done.usage] : usage };
  } catch (error) {
    if (!(error instanceof SummaryFailure)) throw error;
    tokens += error.tokens;
    if (error.usage) usage.push(error.usage);
    return extractive(error.answered ? error.message : first.message);
  }
}

function elideToolOutput(turn: ChatTurn): { turn: ChatTurn; elided: boolean } {
  if (turn.role !== "tool") return { turn, elided: false };
  if (turn.content.startsWith(ELIDED_TOOL_MARKER_PREFIX)) return { turn, elided: false };
  if (turn.content.length <= MIN_ELIDE_TOOL_CHARS) return { turn, elided: false };
  const marker = `${ELIDED_TOOL_MARKER_PREFIX} (${turn.content.length} chars) after compaction failed; re-read if needed]`;
  return { turn: { ...turn, content: marker }, elided: true };
}

function truncateOversizedTailTools(
  turns: readonly ChatTurn[],
  resolved: ResolvedContextSettings,
  compaction: CompactionState | undefined,
  promptText: string,
  tools: readonly unknown[],
  usableWindow: number,
): { turns: ChatTurn[]; postFull: { total: number; systemPromptTokens: number }; truncatedCount: number } {
  let candidate = [...turns];
  let postFull = estimateFullPromptTokens(promptText, buildWireTurns(candidate, resolved, compaction), tools);
  let truncatedCount = 0;
  if (postFull.total <= usableWindow) {
    return { turns: candidate, postFull, truncatedCount };
  }
  const toolIndices: number[] = [];
  for (let i = 0; i < candidate.length; i++) {
    if (candidate[i].role === "tool" && candidate[i].content.length > MIN_ELIDE_TOOL_CHARS) {
      toolIndices.push(i);
    }
  }
  if (!toolIndices.length) {
    return { turns: candidate, postFull, truncatedCount };
  }
  const touched = new Set<number>();
  for (let attempt = 0; attempt < 8 && postFull.total > usableWindow; attempt++) {
    const excessTokens = postFull.total - usableWindow;
    const totalToolTokens = toolIndices.reduce((sum, idx) => sum + estimateTextTokens(candidate[idx].content), 0);
    if (totalToolTokens <= 0) break;
    const targetToolTokens = Math.max(toolIndices.length * 40, totalToolTokens - excessTokens - 64);
    const ratio = Math.max(0.05, Math.min(0.85, targetToolTokens / totalToolTokens));
    let changed = false;
    const next = [...candidate];
    for (const idx of toolIndices) {
      const cur = next[idx].content;
      const nextBudget = Math.max(MIN_ELIDE_TOOL_CHARS, Math.floor(cur.length * ratio));
      if (nextBudget < cur.length) {
        next[idx] = { ...next[idx], content: truncateMiddle(cur, nextBudget) };
        touched.add(idx);
        changed = true;
      }
    }
    if (!changed) break;
    candidate = next;
    postFull = estimateFullPromptTokens(promptText, buildWireTurns(candidate, resolved, compaction), tools);
  }
  truncatedCount = touched.size;
  return { turns: candidate, postFull, truncatedCount };
}

function planManualUnknownWindowPartition(
  groups: readonly AtomicTurnGroup[],
  resolved: ResolvedContextSettings,
): PartitionPlan {
  const hasPinnedInitial =
    resolved.pinInitialUserTurn &&
    groups.length > 0 &&
    groups[0].turns.length === 1 &&
    groups[0].turns[0].role === "user";
  const pinnedInitial = hasPinnedInitial ? groups[0] : null;
  const rest = hasPinnedInitial ? groups.slice(1) : [...groups];
  if (!rest.length) {
    return { pinnedInitial, droppedGroups: [], keptTail: [] };
  }
  const mandatoryStart = findMandatoryTailStart(rest);
  const keepTarget = Math.max(resolved.keepRecentTurns ?? DEFAULT_KEEP_RECENT_TURNS, rest.length - mandatoryStart);
  let keptStart = Math.max(0, rest.length - keepTarget);
  if (keptStart > mandatoryStart) keptStart = mandatoryStart;
  if (keptStart === 0 && mandatoryStart > 0) {
    keptStart = Math.max(1, Math.ceil(mandatoryStart / 2));
  }
  return {
    pinnedInitial,
    droppedGroups: rest.slice(0, keptStart),
    keptTail: rest.slice(keptStart),
  };
}

function mergeCompactInstructions(base?: string, extra?: string): string | undefined {
  const a = base?.trim();
  const b = extra?.trim();
  if (!a && !b) return undefined;
  if (!b) return a;
  if (!a) return headUnits(b, 4096);
  return headUnits(`${a}\n${b}`, 4096);
}

function* applyDeterministicFallbackTrimming(params: {
  history: History;
  groups: readonly AtomicTurnGroup[];
  plan: PartitionPlan;
  resolved: ResolvedContextSettings;
  promptText: string;
  tools: readonly unknown[];
  densityScale: number;
  reason: string;
  onHistoryCommit?: (next: History, events: PersistedTimelineEvent[]) => void;
}): HostIoSteps<{
  history: History;
  wireTurns: ChatTurn[];
  estimatedPromptTokens: number;
  systemPromptTokens: number;
  droppedCount: number;
  elidedCount: number;
}> {
  const { history, groups, plan, resolved, promptText, tools, densityScale, reason, onHistoryCommit } = params;
  const usableWindow = resolved.usableWindow;
  const hasPinnedInitial = plan.pinnedInitial !== null;
  const rest = hasPinnedInitial ? groups.slice(1) : [...groups];
  const mandatoryStart = findMandatoryTailStart(rest);
  const olderBeforeMandatory = rest.slice(0, mandatoryStart);
  const mandatoryTail = rest.slice(mandatoryStart);

  const nextEpoch = (history.compaction?.epoch ?? 0) + 1;
  const now = host.unixNowMs();
  const baseCompaction: CompactionState = {
    mode: "compact",
    epoch: nextEpoch,
    ...(history.compaction?.summary !== undefined ? { summary: history.compaction.summary } : {}),
    compactedTurnCount: history.compaction?.compactedTurnCount ?? 0,
    ...(history.compaction?.compactedAt !== undefined ? { compactedAt: history.compaction.compactedAt } : {}),
    ...(history.compaction?.evictedTurnCount !== undefined
      ? { evictedTurnCount: history.compaction.evictedTurnCount, evictedAt: history.compaction.evictedAt }
      : {}),
  };

  // Stage 1: elide bulky older tool outputs and drop old image parts down to `[image: <path>]` text
  // while preserving conversation structure, summary, and recent tail.
  let elidedCount = 0;
  let droppedImagesCount = 0;
  const newlyElidedPerGroup: number[] = [];
  const pinnedInitialTurns = plan.pinnedInitial
    ? plan.pinnedInitial.turns.map((turn) => {
        if (turn.attachments?.length) {
          droppedImagesCount += turn.attachments.length;
          return dropTurnImageParts(turn);
        }
        return turn;
      })
    : [];
  const elidedOlderGroups: AtomicTurnGroup[] = olderBeforeMandatory.map((group) => {
    let groupElided = 0;
    const turns = group.turns.map((turn) => {
      if (turn.attachments?.length) {
        droppedImagesCount += turn.attachments.length;
        return dropTurnImageParts(turn);
      }
      const res = elideToolOutput(turn);
      if (res.elided) {
        elidedCount++;
        groupElided++;
      }
      return res.turn;
    });
    newlyElidedPerGroup.push(groupElided);
    return { ...group, turns };
  });

  const buildCandidateTurns = (dropBefore: number): ChatTurn[] => [
    ...pinnedInitialTurns,
    ...elidedOlderGroups.slice(dropBefore).flatMap((g) => g.turns),
    ...mandatoryTail.flatMap((g) => g.turns),
  ];

  let dropEnd = 0;
  let droppedCount = 0;
  let candidateTurns = buildCandidateTurns(0);
  let postFull = estimateFullPromptTokens(promptText, buildWireTurns(candidateTurns, resolved, baseCompaction), tools);

  const targetTokens =
    resolved.compactionThresholdTokens !== null
      ? Math.max(1, Math.floor(resolved.compactionThresholdTokens * 0.85))
      : usableWindow;
  const scale = Number.isFinite(densityScale) && densityScale > 1 ? densityScale : 1;

  // Stage 2: if no older tool outputs/images were elidable or prompt still exceeds target/usableWindow, drop older groups.
  const exceedsTarget = () =>
    (targetTokens !== null && Math.ceil(postFull.total * scale) > targetTokens) ||
    (usableWindow !== null && postFull.total > usableWindow);
  if (olderBeforeMandatory.length > 0 && (elidedCount + droppedImagesCount === 0 || exceedsTarget())) {
    const initialDrop = Math.min(mandatoryStart, plan.droppedGroups.length);
    if (initialDrop > 0) {
      dropEnd = initialDrop;
      droppedCount = olderBeforeMandatory.slice(0, dropEnd).reduce((acc, g) => acc + g.turns.length, 0);
      candidateTurns = buildCandidateTurns(dropEnd);
      postFull = estimateFullPromptTokens(promptText, buildWireTurns(candidateTurns, resolved, baseCompaction), tools);
    }
    while (dropEnd < mandatoryStart && exceedsTarget()) {
      droppedCount += olderBeforeMandatory[dropEnd].turns.length;
      dropEnd++;
      candidateTurns = buildCandidateTurns(dropEnd);
      postFull = estimateFullPromptTokens(promptText, buildWireTurns(candidateTurns, resolved, baseCompaction), tools);
    }
  }

  // Turns never leave the window without a summary: dropped ones fold into an extractive one. It replaces the
  // earlier summary (kept whole inside it, already in the prompt) and adds what the target leaves, between 64
  // tokens and a model summary's size; the tail stage below makes room for it in the window.
  const droppedGroups = elidedOlderGroups.slice(0, dropEnd);
  const priorTokens = estimateTextTokens(baseCompaction.summary?.trim() ?? "");
  const spare = targetTokens === null ? MAX_COMPACTION_OUTPUT_TOKENS : targetTokens - postFull.total;
  const summaryTokens =
    priorTokens + EXTRACT_HEAD_TOKENS + Math.min(MAX_COMPACTION_OUTPUT_TOKENS, Math.max(FALLBACK_SUMMARY_MIN_TOKENS, spare));
  const summarized = (tokens: number): CompactionState =>
    droppedCount === 0
      ? baseCompaction
      : {
          ...baseCompaction,
          summary: extractiveSummary(baseCompaction.summary, droppedGroups, tokens),
          compactedTurnCount: (baseCompaction.compactedTurnCount ?? 0) + droppedCount,
          compactedAt: now,
        };
  let nextCompaction = summarized(summaryTokens);

  // Stage 3: if active tail itself still exceeds usableWindow, middle-truncate oversized tail tool outputs.
  let truncatedTailTools = 0;
  if (usableWindow !== null) {
    const tailTrim = truncateOversizedTailTools(candidateTurns, resolved, nextCompaction, promptText, tools, usableWindow);
    candidateTurns = tailTrim.turns;
    postFull = tailTrim.postFull;
    truncatedTailTools = tailTrim.truncatedCount;

    // A prompt at the window's limit: the summary's minimum never pushes it over. The summary shrinks by what the
    // window lacks, at the limit even below the earlier summary's size (the window wins over keeping it whole).
    let tokens = summaryTokens;
    for (let attempt = 0; attempt < 4 && droppedCount > 0 && postFull.total > usableWindow && tokens > EXTRACT_HEAD_TOKENS; attempt++) {
      tokens = Math.max(EXTRACT_HEAD_TOKENS, tokens - (postFull.total - usableWindow) - 8);
      nextCompaction = summarized(tokens);
      postFull = estimateFullPromptTokens(promptText, buildWireTurns(candidateTurns, resolved, nextCompaction), tools);
    }

    if (postFull.total > usableWindow) {
      throw new ContextWindowError(
        `context window exceeded after fallback trimming (~${postFull.total} > ${usableWindow})`,
      );
    }
  }

  const nextWireTurns = buildWireTurns(candidateTurns, resolved, nextCompaction);
  const finalFull = estimateFullPromptTokens(promptText, nextWireTurns, tools);

  const keptElidedCount = newlyElidedPerGroup.slice(dropEnd).reduce((sum, n) => sum + n, 0);
  const actions: string[] = [];
  if (keptElidedCount > 0) {
    actions.push(`elided ${keptElidedCount} older tool ${keptElidedCount === 1 ? "output" : "outputs"}`);
  }
  if (droppedCount > 0) {
    actions.push(`folded ${droppedCount} older ${droppedCount === 1 ? "turn" : "turns"} into an extractive summary`);
  }
  if (truncatedTailTools > 0) {
    actions.push(
      `shortened ${truncatedTailTools} oversized recent tool ${truncatedTailTools === 1 ? "output" : "outputs"}`,
    );
  }
  const actionSummary = actions.length ? actions.join(" and ") : "trimmed older context";

  const nextHistory: History = {
    ...history,
    turns: candidateTurns,
    compaction: nextCompaction,
    occupancy: {
      usedTokens: finalFull.total,
      windowTokens: resolved.contextWindow,
      compactionThresholdTokens: resolved.compactionThresholdTokens,
      mode: "compact",
      updatedAt: now,
      atTurnCount: candidateTurns.length,
      compactionEpoch: nextEpoch,
      measured: false,
      systemPromptTokens: finalFull.systemPromptTokens,
    },
    events: [...(history.events ?? [])],
  };

  const warningEvent = allocateEvent(nextHistory, {
    content: `Context compaction failed (${reason}); ${actionSummary} to stay within the context window and continue.`,
    systemSubtype: "warning",
  });

  yield* save(nextHistory);
  onHistoryCommit?.(nextHistory, [warningEvent]);

  return {
    history: nextHistory,
    wireTurns: nextWireTurns,
    estimatedPromptTokens: finalFull.total,
    systemPromptTokens: finalFull.systemPromptTokens,
    droppedCount,
    elidedCount: keptElidedCount,
  };
}

function* runCompactModeStep(params: {
  history: History;
  endpoint: Endpoint;
  key: string | null;
  deadline: number;
  tokensUsed: number;
  round: number;
  completedUsageLimit: number;
  unlimitedBudgets?: boolean;
  resolved: ResolvedContextSettings;
  groups: readonly AtomicTurnGroup[];
  baseOverheadTokens: number;
  promptText: string;
  tools: readonly unknown[];
  wireTurns: ChatTurn[];
  estimate: { estimatedPromptTokens: number; systemPromptTokens: number; deltaTokens: number; densityScale: number };
  manual: boolean;
  extraInstructions?: string;
  onHistoryCommit?: (next: History, events: PersistedTimelineEvent[]) => void;
  onTokensSpent?: (tokens: number) => void;
}): HostIoSteps<{
  history: History;
  wireTurns: ChatTurn[];
  estimate: { estimatedPromptTokens: number; systemPromptTokens: number; deltaTokens: number; densityScale: number };
  tokensUsed: number;
  compacted: boolean;
  fallbackTrimmed: boolean;
  compactedTurnCount: number;
  droppedTurnCount: number;
  reason?: string;
}> {
  const {
    endpoint,
    key,
    deadline,
    round,
    completedUsageLimit,
    unlimitedBudgets,
    resolved,
    groups,
    baseOverheadTokens,
    promptText,
    tools,
    manual,
    extraInstructions,
    onHistoryCommit,
    onTokensSpent,
  } = params;
  let history = params.history;
  let wireTurns = params.wireTurns;
  let estimate = params.estimate;
  let tokensUsed = params.tokensUsed;

  const plan =
    resolved.usableWindow !== null
      ? planCompactionPartition(groups, resolved, baseOverheadTokens, estimate.densityScale)
      : planManualUnknownWindowPartition(groups, resolved);

  if (plan.droppedGroups.length > 0) {
    const remainingTokens = unlimitedBudgets
      ? resolved.reserveOutputTokens
      : history.profile.budgets.tokens - tokensUsed;
    if (!unlimitedBudgets && remainingTokens <= 0) {
      throw new CompactionError("token budget exhausted before compaction");
    }
    const remainingMs = unlimitedBudgets
      ? history.profile.budgets.deadlineMs
      : deadline - host.unixNowMs();
    if (!unlimitedBudgets && remainingMs <= 0) {
      throw new CompactionError("deadline budget exhausted before compaction");
    }

    let summarized: { summary: string; tokens: number; usage: UsageTokens[]; failure?: string } | null = null;
    let compactionFailureReason: string | null = null;
    try {
      summarized = yield* summarizeWithFallback(
        [
          endpoint,
          history.profile,
          key,
          history.compaction?.summary,
          plan.droppedGroups,
          Math.min(remainingTokens, resolved.reserveOutputTokens),
          remainingMs,
          resolved.contextWindow,
          mergeCompactInstructions(resolved.compactInstructions, extraInstructions),
        ],
        unlimitedBudgets ? { tokens: null, deadline: null } : { tokens: remainingTokens, deadline },
      );
    } catch (error) {
      // Building, sending or reading the summary request never ends the turn: whatever fails (a URIError on a
      // malformed text, a host error) falls back to deterministic trimming, which shows a warning row.
      compactionFailureReason =
        error instanceof CompactionError
          ? error.message
          : `compaction failed: ${error instanceof Error ? error.message : String(error)}`;
    }

    if (compactionFailureReason !== null || summarized === null) {
      const trimmed = yield* applyDeterministicFallbackTrimming({
        history,
        groups,
        plan,
        resolved,
        promptText,
        tools,
        densityScale: estimate.densityScale,
        reason: compactionFailureReason ?? "compaction failed",
        onHistoryCommit,
      });
      return {
        history: trimmed.history,
        wireTurns: trimmed.wireTurns,
        estimate: {
          estimatedPromptTokens: trimmed.estimatedPromptTokens,
          systemPromptTokens: trimmed.systemPromptTokens,
          deltaTokens: 0,
          densityScale: 1,
        },
        tokensUsed,
        compacted: true,
        fallbackTrimmed: true,
        compactedTurnCount: 0,
        droppedTurnCount: trimmed.droppedCount,
      };
    }

    tokensUsed += summarized.tokens;
    onTokensSpent?.(summarized.tokens);
    const updatedUsage = [...(history.usage ?? [])];
    const usageId = `${history.run}:${round}:compact:${(history.compaction?.epoch ?? 0) + 1}`;
    summarized.usage.forEach((tokens, attempt) => {
      updatedUsage.push({
        response_id: attempt ? `${usageId}:${attempt + 1}` : usageId,
        timestamp: Math.floor(host.unixNowMs() / 1000),
        model: history.profile.model,
        tokens,
      });
    });
    const boundedUsage = updatedUsage.slice(-completedUsageLimit);

    if (!unlimitedBudgets && tokensUsed > history.profile.budgets.tokens) {
      if (summarized.usage.length) {
        const withUsage: History = { ...history, usage: boundedUsage };
        yield* save(withUsage);
        onHistoryCommit?.(withUsage, []);
      }
      throw new CompactionError("token budget exhausted during compaction");
    }

    const compactedCount = plan.droppedGroups.reduce((acc, g) => acc + g.turns.length, 0);
    // Compaction drops old image parts down to `[image: <path>]` text on any pinned/older kept turns;
    // only an active un-answered trailing turn keeps live image attachments.
    const restAll = plan.pinnedInitial ? groups.slice(1) : [...groups];
    const mandatoryStartInRest = findMandatoryTailStart(restAll);
    const mandatoryCount = restAll.length - mandatoryStartInRest;
    const keptOlderCount = Math.max(0, plan.keptTail.length - mandatoryCount);
    let nextTurns = [
      ...(plan.pinnedInitial ? plan.pinnedInitial.turns.map(dropTurnImageParts) : []),
      ...plan.keptTail.slice(0, keptOlderCount).flatMap((g) => g.turns.map(dropTurnImageParts)),
      ...plan.keptTail.slice(keptOlderCount).flatMap((g) => g.turns),
    ];
    const nextEpoch = (history.compaction?.epoch ?? 0) + 1;
    const now = host.unixNowMs();
    const nextCompaction: CompactionState = {
      mode: "compact",
      epoch: nextEpoch,
      summary: summarized.summary,
      compactedTurnCount: (history.compaction?.compactedTurnCount ?? 0) + compactedCount,
      compactedAt: now,
      ...(history.compaction?.evictedTurnCount !== undefined
        ? { evictedTurnCount: history.compaction.evictedTurnCount, evictedAt: history.compaction.evictedAt }
        : {}),
    };

    let nextWireTurns = buildWireTurns(nextTurns, resolved, nextCompaction);
    let postFull = estimateFullPromptTokens(promptText, nextWireTurns, tools);
    let shortenedTailTools = 0;
    if (resolved.usableWindow !== null && postFull.total > resolved.usableWindow) {
      const tailTrim = truncateOversizedTailTools(
        nextTurns,
        resolved,
        nextCompaction,
        promptText,
        tools,
        resolved.usableWindow,
      );
      if (tailTrim.truncatedCount > 0 && tailTrim.postFull.total <= resolved.usableWindow) {
        nextTurns = tailTrim.turns;
        nextWireTurns = buildWireTurns(nextTurns, resolved, nextCompaction);
        postFull = estimateFullPromptTokens(promptText, nextWireTurns, tools);
        shortenedTailTools = tailTrim.truncatedCount;
      }
    }
    if (resolved.usableWindow !== null && postFull.total > resolved.usableWindow) {
      if (summarized.usage.length) {
        const withUsage: History = { ...history, usage: boundedUsage };
        yield* save(withUsage);
        onHistoryCommit?.(withUsage, []);
      }
      throw new ContextWindowError(
        `context window exceeded after compaction (~${postFull.total} > ${resolved.usableWindow})`,
      );
    }
    const nextHistory: History = {
      ...history,
      turns: nextTurns,
      compaction: nextCompaction,
      occupancy: {
        usedTokens: postFull.total,
        windowTokens: resolved.contextWindow,
        compactionThresholdTokens: resolved.compactionThresholdTokens,
        mode: "compact",
        updatedAt: now,
        atTurnCount: nextTurns.length,
        compactionEpoch: nextEpoch,
        measured: false,
        systemPromptTokens: postFull.systemPromptTokens,
      },
      ...(boundedUsage.length ? { usage: boundedUsage } : {}),
      events: [...(history.events ?? [])],
    };

    const dividerEvent = allocateEvent(nextHistory, {
      content: `Context compacted (${compactedCount} turns summarized)`,
      systemSubtype: "contextCompaction",
      timelineMarker: { kind: "context_compaction" },
    });
    const summaryEvent = allocateEvent(nextHistory, {
      content: summarized.summary,
      systemSubtype: "compact_summary",
    });
    const committedEvents: PersistedTimelineEvent[] = [dividerEvent, summaryEvent];
    if (summarized.failure) {
      committedEvents.push(
        allocateEvent(nextHistory, {
          content: `The model returned no usable compaction summary (${summarized.failure}), even on a stricter retry; ${compactedCount} older turns were compacted into an extractive summary (goals, decisions, files, open tasks).`,
          systemSubtype: "warning",
        }),
      );
    }
    if (shortenedTailTools > 0) {
      committedEvents.push(
        allocateEvent(nextHistory, {
          content: `Shortened ${shortenedTailTools} oversized recent tool ${shortenedTailTools === 1 ? "output" : "outputs"} after compaction to fit within the context window.`,
          systemSubtype: "warning",
        }),
      );
    }

    yield* save(nextHistory);
    onHistoryCommit?.(nextHistory, committedEvents);
    return {
      history: nextHistory,
      wireTurns: nextWireTurns,
      estimate: {
        estimatedPromptTokens: postFull.total,
        systemPromptTokens: postFull.systemPromptTokens,
        deltaTokens: 0,
        densityScale: 1,
      },
      tokensUsed,
      compacted: true,
      fallbackTrimmed: false,
      compactedTurnCount: compactedCount,
      droppedTurnCount: 0,
    };
  }

  if (resolved.usableWindow !== null && estimate.estimatedPromptTokens > resolved.usableWindow) {
    const full = estimateFullPromptTokens(promptText, wireTurns, tools);
    if (full.total > resolved.usableWindow) {
      const tailTrim = truncateOversizedTailTools(
        history.turns,
        resolved,
        history.compaction,
        promptText,
        tools,
        resolved.usableWindow,
      );
      if (tailTrim.truncatedCount > 0 && tailTrim.postFull.total <= resolved.usableWindow) {
        const nextEpoch = (history.compaction?.epoch ?? 0) + 1;
        const now = host.unixNowMs();
        const nextCompaction: CompactionState = {
          mode: "compact",
          epoch: nextEpoch,
          ...(history.compaction?.summary !== undefined ? { summary: history.compaction.summary } : {}),
          compactedTurnCount: history.compaction?.compactedTurnCount ?? 0,
          ...(history.compaction?.compactedAt !== undefined ? { compactedAt: history.compaction.compactedAt } : {}),
          ...(history.compaction?.evictedTurnCount !== undefined
            ? { evictedTurnCount: history.compaction.evictedTurnCount, evictedAt: history.compaction.evictedAt }
            : {}),
        };
        const nextWireTurns = buildWireTurns(tailTrim.turns, resolved, nextCompaction);
        const nextFull = estimateFullPromptTokens(promptText, nextWireTurns, tools);
        const nextHistory: History = {
          ...history,
          turns: tailTrim.turns,
          compaction: nextCompaction,
          occupancy: {
            usedTokens: nextFull.total,
            windowTokens: resolved.contextWindow,
            compactionThresholdTokens: resolved.compactionThresholdTokens,
            mode: "compact",
            updatedAt: now,
            atTurnCount: tailTrim.turns.length,
            compactionEpoch: nextEpoch,
            measured: false,
            systemPromptTokens: nextFull.systemPromptTokens,
          },
          events: [...(history.events ?? [])],
        };
        const warningEvent = allocateEvent(nextHistory, {
          content: `Recent tool outputs exceeded the context window; shortened ${tailTrim.truncatedCount} oversized tool ${tailTrim.truncatedCount === 1 ? "output" : "outputs"} to stay within the window and continue.`,
          systemSubtype: "warning",
        });
        yield* save(nextHistory);
        onHistoryCommit?.(nextHistory, [warningEvent]);
        return {
          history: nextHistory,
          wireTurns: nextWireTurns,
          estimate: {
            estimatedPromptTokens: nextFull.total,
            systemPromptTokens: nextFull.systemPromptTokens,
            deltaTokens: 0,
            densityScale: 1,
          },
          tokensUsed,
          compacted: true,
          fallbackTrimmed: true,
          compactedTurnCount: 0,
          droppedTurnCount: 0,
        };
      }
      throw new ContextWindowError(
        `context window exceeded with no older completed turns to compact (~${full.total} > ${resolved.usableWindow})`,
      );
    }
    estimate = {
      estimatedPromptTokens: full.total,
      systemPromptTokens: full.systemPromptTokens,
      deltaTokens: 0,
      densityScale: 1,
    };
  }

  return {
    history,
    wireTurns,
    estimate,
    tokensUsed,
    compacted: false,
    fallbackTrimmed: false,
    compactedTurnCount: 0,
    droppedTurnCount: 0,
    ...(manual ? { reason: "nothing older to compact" } : {}),
  };
}

/** Runs manual compaction on demand at any occupancy (including 100% / over-window) using the same bounded summarization + trimming fallback. */
export function* compactContextNow(input: ManualCompactionInput): HostIoSteps<ManualCompactionResult> {
  const { endpoint, key, deadline, round, completedUsageLimit, unlimitedBudgets, instructions } = input;
  const history = input.history;
  const resolved = resolveContextSettings(history.profile, endpoint, input.contextWindow);
  assertContextConfiguration(resolved);

  const rootWritable = yield* ioValue<boolean>({ op: "projectWriteAllowed", root: history.profile.root });
  const offeredNames = offeredTools(history.profile, rootWritable);
  const tools = openAiTools(offeredNames, history.profile);
  const prompt = composedPrompt(history.profile, offeredNames);
  const baseOverheadTokens =
    8 +
    estimateTextTokens(prompt.text) +
    estimateToolsTokens(tools) +
    (resolved.pinnedState
      ? estimateTurnTokens({ role: "user", content: `[Pinned session state]\n${resolved.pinnedState}` })
      : 0);

  const wireTurns = buildWireTurns(history.turns, resolved, history.compaction);
  const estimate = estimateRequestPromptTokens(prompt.text, wireTurns, tools, history);
  const groups = groupAtomicTurns(history.turns);

  if (groups.some((g) => g.hasUnresolvedToolCalls)) {
    throw new CompactionError("cannot compact while tool calls are unresolved");
  }
  if (!history.turns.length) {
    return {
      compacted: false,
      fallbackTrimmed: false,
      usedTokens: estimate.estimatedPromptTokens,
      windowTokens: resolved.contextWindow,
      compactedTurnCount: 0,
      droppedTurnCount: 0,
      reason: "nothing older to compact",
    };
  }

  if (resolved.mode === "limited") {
    const plan = planLimitedWindow(groups, resolved, baseOverheadTokens);
    const hasPinnedInitial = plan.pinnedInitial !== null;
    const rest = hasPinnedInitial ? groups.slice(1) : [...groups];
    const mandatoryStart = findMandatoryTailStart(rest);
    const droppedGroups =
      plan.droppedGroups.length > 0
        ? plan.droppedGroups
        : mandatoryStart > 0
          ? rest.slice(0, Math.max(1, Math.ceil(mandatoryStart / 2)))
          : [];
    if (!droppedGroups.length) {
      return {
        compacted: false,
        fallbackTrimmed: false,
        usedTokens: estimate.estimatedPromptTokens,
        windowTokens: resolved.contextWindow,
        compactedTurnCount: 0,
        droppedTurnCount: 0,
        reason: "nothing older to compact",
      };
    }
    const keptTail = rest.slice(droppedGroups.length);
    const evictedCount = droppedGroups.reduce((acc, g) => acc + g.turns.length, 0);
    const nextTurns = [
      ...(plan.pinnedInitial ? plan.pinnedInitial.turns.map(dropTurnImageParts) : []),
      ...keptTail.flatMap((g) => g.turns),
    ];
    const nextEpoch = (history.compaction?.epoch ?? 0) + 1;
    const now = host.unixNowMs();
    const nextCompaction: CompactionState = {
      mode: "limited",
      epoch: nextEpoch,
      compactedTurnCount: history.compaction?.compactedTurnCount ?? 0,
      evictedTurnCount: (history.compaction?.evictedTurnCount ?? 0) + evictedCount,
      evictedAt: now,
    };
    const nextWireTurns = buildWireTurns(nextTurns, resolved, nextCompaction);
    const postFull = estimateFullPromptTokens(prompt.text, nextWireTurns, tools);
    if (resolved.usableWindow !== null && postFull.total > resolved.usableWindow) {
      throw new ContextWindowError(
        `context window exceeded after eviction (~${postFull.total} > ${resolved.usableWindow})`,
      );
    }
    const nextHistory: History = {
      ...history,
      turns: nextTurns,
      compaction: nextCompaction,
      occupancy: {
        usedTokens: postFull.total,
        windowTokens: resolved.contextWindow,
        compactionThresholdTokens: null,
        mode: "limited",
        updatedAt: now,
        atTurnCount: nextTurns.length,
        compactionEpoch: nextEpoch,
        measured: false,
        systemPromptTokens: postFull.systemPromptTokens,
      },
      events: [...(history.events ?? [])],
    };
    const event = allocateEvent(nextHistory, {
      content: `Context trimmed (${evictedCount} older turns evicted without summarization)`,
      systemSubtype: "context_epoch_boundary",
    });
    yield* save(nextHistory);
    input.onHistoryCommit?.(nextHistory, [event]);
    return {
      compacted: true,
      fallbackTrimmed: true,
      usedTokens: postFull.total,
      windowTokens: resolved.contextWindow,
      compactedTurnCount: 0,
      droppedTurnCount: evictedCount,
    };
  }

  const out = yield* runCompactModeStep({
    history,
    endpoint,
    key,
    deadline,
    tokensUsed: input.tokensUsed,
    round,
    completedUsageLimit,
    unlimitedBudgets,
    resolved,
    groups,
    baseOverheadTokens,
    promptText: prompt.text,
    tools,
    wireTurns,
    estimate,
    manual: true,
    extraInstructions: instructions,
    onHistoryCommit: input.onHistoryCommit,
    onTokensSpent: input.onTokensSpent,
  });

  return {
    compacted: out.compacted,
    fallbackTrimmed: out.fallbackTrimmed,
    usedTokens: out.estimate.estimatedPromptTokens,
    windowTokens: resolved.contextWindow,
    compactedTurnCount: out.compactedTurnCount,
    droppedTurnCount: out.droppedTurnCount,
    ...(out.reason ? { reason: out.reason } : {}),
  };
}

export function* prepareContextForRequest(
  input: ContextPrepareInput,
): HostIoSteps<ContextPreparedPrompt> {
  const { endpoint, key, deadline, round, completedUsageLimit } = input;
  let history = input.history;
  let tokensUsed = input.tokensUsed;
  const resolved = resolveContextSettings(history.profile, endpoint, input.contextWindow);
  assertContextConfiguration(resolved);

  const rootWritable = yield* ioValue<boolean>({ op: "projectWriteAllowed", root: history.profile.root });
  const offeredNames = offeredTools(history.profile, rootWritable);
  const tools = openAiTools(offeredNames, history.profile);
  const prompt = composedPrompt(history.profile, offeredNames);
  const layerSummary = prompt.layers.map((layer) => `${layer.name}:${layer.bytes}B/${layer.chars}c`).join(",");

  const baseOverheadTokens =
    8 +
    estimateTextTokens(prompt.text) +
    estimateToolsTokens(tools) +
    (resolved.pinnedState ? estimateTurnTokens({ role: "user", content: `[Pinned session state]\n${resolved.pinnedState}` }) : 0);

  let wireTurns = buildWireTurns(history.turns, resolved, history.compaction);
  let estimate = estimateRequestPromptTokens(prompt.text, wireTurns, tools, history);
  const groups = groupAtomicTurns(history.turns);

  if (resolved.mode === "limited") {
    const plan = planLimitedWindow(groups, resolved, baseOverheadTokens);
    if (plan.droppedGroups.length > 0) {
      const evictedCount = plan.droppedGroups.reduce((acc, g) => acc + g.turns.length, 0);
      const nextTurns = [
        ...(plan.pinnedInitial ? plan.pinnedInitial.turns.map(dropTurnImageParts) : []),
        ...plan.keptTail.flatMap((g) => g.turns),
      ];
      const nextEpoch = (history.compaction?.epoch ?? 0) + 1;
      const now = host.unixNowMs();
      const nextCompaction: CompactionState = {
        mode: "limited",
        epoch: nextEpoch,
        compactedTurnCount: history.compaction?.compactedTurnCount ?? 0,
        evictedTurnCount: (history.compaction?.evictedTurnCount ?? 0) + evictedCount,
        evictedAt: now,
      };
      const nextWireTurns = buildWireTurns(nextTurns, resolved, nextCompaction);
      const postFull = estimateFullPromptTokens(prompt.text, nextWireTurns, tools);
      if (postFull.total > resolved.usableWindow!) {
        throw new ContextWindowError(
          `context window exceeded after eviction (~${postFull.total} > ${resolved.usableWindow})`,
        );
      }
      const nextHistory: History = {
        ...history,
        turns: nextTurns,
        compaction: nextCompaction,
        occupancy: {
          usedTokens: postFull.total,
          windowTokens: resolved.contextWindow,
          compactionThresholdTokens: null,
          mode: "limited",
          updatedAt: now,
          atTurnCount: nextTurns.length,
          compactionEpoch: nextEpoch,
          measured: false,
          systemPromptTokens: postFull.systemPromptTokens,
        },
        events: [...(history.events ?? [])],
      };
      const event = allocateEvent(nextHistory, {
        content: `Context window limit reached (${evictedCount} older turns evicted without summarization)`,
        systemSubtype: "context_epoch_boundary",
      });
      yield* save(nextHistory);
      history = nextHistory;
      input.onHistoryCommit?.(nextHistory, [event]);
      wireTurns = nextWireTurns;
      estimate = {
        estimatedPromptTokens: postFull.total,
        systemPromptTokens: postFull.systemPromptTokens,
        deltaTokens: 0,
        densityScale: 1,
      };
    } else if (estimate.estimatedPromptTokens > resolved.usableWindow!) {
      // Measured occupancy exceeded usable window without eviction candidates: recheck full prompt tokens.
      const full = estimateFullPromptTokens(prompt.text, wireTurns, tools);
      if (full.total > resolved.usableWindow!) {
        throw new ContextWindowError(
          `context window exceeded: active prompt requires ~${full.total} tokens, exceeding usable window ${resolved.usableWindow}`,
        );
      }
      estimate = {
        estimatedPromptTokens: full.total,
        systemPromptTokens: full.systemPromptTokens,
        deltaTokens: 0,
        densityScale: 1,
      };
    }
  } else if (
    !groups.some((g) => g.hasUnresolvedToolCalls) &&
    (Boolean(input.forceCompact) ||
      (resolved.contextWindow !== null &&
        resolved.compactionThresholdTokens !== null &&
        (estimate.estimatedPromptTokens >= resolved.compactionThresholdTokens ||
          estimate.estimatedPromptTokens + resolved.reserveOutputTokens > resolved.contextWindow)))
  ) {
    const out = yield* runCompactModeStep({
      history,
      endpoint,
      key,
      deadline,
      tokensUsed,
      round,
      completedUsageLimit,
      unlimitedBudgets: input.unlimitedBudgets,
      resolved,
      groups,
      baseOverheadTokens,
      promptText: prompt.text,
      tools,
      wireTurns,
      estimate,
      manual: Boolean(input.forceCompact),
      extraInstructions: input.forceCompact?.instructions,
      onHistoryCommit: input.onHistoryCommit,
      onTokensSpent: input.onTokensSpent,
    });
    history = out.history;
    wireTurns = out.wireTurns;
    estimate = out.estimate;
    tokensUsed = out.tokensUsed;
  }

  const remainingRunBudget = input.unlimitedBudgets
    ? Number.MAX_SAFE_INTEGER
    : history.profile.budgets.tokens - tokensUsed;
  if (!input.unlimitedBudgets && remainingRunBudget <= 0) {
    throw new Error("token budget exhausted");
  }
  const desiredOutputTokens = resolveMaxOutputTokens(history.profile, endpoint);
  const remainingContext =
    resolved.contextWindow !== null
      ? Math.max(1, resolved.contextWindow - estimate.estimatedPromptTokens)
      : Number.MAX_SAFE_INTEGER;
  const maxOutputTokens = Math.max(1, Math.min(remainingRunBudget, remainingContext, desiredOutputTokens));

  return {
    resolved,
    offeredNames,
    tools,
    systemPrompt: prompt.text,
    systemPromptTokens: estimate.systemPromptTokens,
    wireTurns,
    estimatedPromptTokens: estimate.estimatedPromptTokens,
    maxOutputTokens,
    layerSummary,
  };
}
