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

export const DEFAULT_CONTEXT_MODE: ContextMode = "compact";
export const DEFAULT_COMPACT_THRESHOLD = 0.8;
export const DEFAULT_RESERVE_OUTPUT_TOKENS = 4096;
export const DEFAULT_MAX_OUTPUT_TOKENS = 32_768;
export const DEFAULT_KEEP_RECENT_TURNS = 4;
export const MAX_SUMMARY_CHARS = 16384;
export const MAX_COMPACTION_OUTPUT_TOKENS = 1024;
export const MAX_COMPACTION_TIMEOUT_MS = 30_000;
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
  onHistoryCommit?: (next: History, events: PersistedTimelineEvent[]) => void;
  onTokensSpent?: (tokens: number) => void;
}

const byteLength = (text: string): number => unescape(encodeURIComponent(text)).length;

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
    reserveOutputTokens = Math.min(DEFAULT_RESERVE_OUTPUT_TOKENS, Math.max(1, Math.floor(contextWindow * 0.25)));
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
): { estimatedPromptTokens: number; systemPromptTokens: number } {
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
    return {
      estimatedPromptTokens: lastOcc.usedTokens + deltaTokens + sysDelta,
      systemPromptTokens: full.systemPromptTokens,
    };
  }
  return { estimatedPromptTokens: full.total, systemPromptTokens: full.systemPromptTokens };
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
  const pinnedTokens = fixedOverheadTokens + (pinnedInitial ? estimateGroupTokens(pinnedInitial) : 0);

  if (!rest.length) {
    return { pinnedInitial, droppedGroups: [], keptTail: [] };
  }

  const mandatoryStart = findMandatoryTailStart(rest);
  const mandatoryTail = rest.slice(mandatoryStart);
  let tailTokens = 0;
  for (const g of mandatoryTail) tailTokens += estimateGroupTokens(g);

  const keepTarget = Math.max(resolved.keepRecentTurns ?? DEFAULT_KEEP_RECENT_TURNS, mandatoryTail.length);
  const tailBudget = Math.max(tailTokens, Math.floor(Math.max(0, resolved.usableWindow - pinnedTokens) * 0.6));

  let keptStart = mandatoryStart;
  for (let i = mandatoryStart - 1; i >= 0; i--) {
    const keptCount = rest.length - keptStart;
    if (keptCount >= keepTarget) break;
    const cost = estimateGroupTokens(rest[i]);
    if (tailTokens + cost > tailBudget) break;
    tailTokens += cost;
    keptStart = i;
  }

  return {
    pinnedInitial,
    droppedGroups: rest.slice(0, keptStart),
    keptTail: rest.slice(keptStart),
  };
}

function formatTurnsForSummary(priorSummary: string | undefined, groups: readonly AtomicTurnGroup[]): string {
  const parts: string[] = [];
  if (priorSummary) {
    parts.push("Prior summary:\n" + priorSummary);
  }
  parts.push("Conversation turns to fold into the updated summary:");
  for (const group of groups) {
    for (const turn of group.turns) {
      if (turn.role === "assistant" && turn.toolCalls?.length) {
        const calls = turn.toolCalls.map((c) => `${c.name}(${c.arguments})`).join("; ");
        parts.push(`ASSISTANT: ${turn.content ? `${turn.content}\n` : ""}[tool_calls: ${calls}]`);
      } else if (turn.role === "tool") {
        parts.push(`TOOL(${turn.toolCallId ?? ""}): ${turn.content}`);
      } else {
        parts.push(`${turn.role.toUpperCase()}: ${turn.content}`);
      }
    }
  }
  return parts.join("\n\n");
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

export function buildCompactionSystemPrompt(compactInstructions?: string): string {
  const custom = compactInstructions?.trim();
  if (!custom) return DEFAULT_COMPACTION_SYSTEM_PROMPT;
  return `${DEFAULT_COMPACTION_SYSTEM_PROMPT}\n\nDomain-specific compaction instructions:\n${custom}`;
}

function* runSummarizationRequest(
  endpoint: Endpoint,
  profile: Profile,
  key: string | null,
  priorSummary: string | undefined,
  groups: readonly AtomicTurnGroup[],
  maxTokens: number,
  timeoutMs: number,
  compactInstructions?: string,
): HostIoSteps<{ summary: string; tokens: number; usage?: UsageTokens }> {
  const adapter = assertChatCapableEndpoint(endpoint, profile.model);
  const req = adapter.buildChatRequest!({
    endpoint,
    model: profile.model,
    systemPrompt: buildCompactionSystemPrompt(compactInstructions),
    turns: [{ role: "user", content: formatTurnsForSummary(priorSummary, groups) }],
    tools: [],
    maxTokens: Math.max(1, Math.min(MAX_COMPACTION_OUTPUT_TOKENS, maxTokens)),
    timeoutMs: Math.max(1, Math.min(MAX_COMPACTION_TIMEOUT_MS, timeoutMs)),
    stream: false,
    params: { temperature: 0 },
    key,
  });

  let result: FetchResult;
  try {
    result = yield* ioThen(host.io.fetch(req), (reply: FetchResult) => reply);
  } catch (error) {
    throw new CompactionError(`compaction request failed: ${String(error)}`);
  }

  if (result.error || !result.status || result.status < 200 || result.status >= 300) {
    throw new CompactionError(
      result.error
        ? `compaction failed: ${result.error}`
        : `compaction failed with HTTP ${result.status ?? "unknown"}`,
    );
  }

  let parsed: { turn: ChatTurn; tokens: number; usage?: UsageTokens };
  try {
    parsed = adapter.parseChatResponse!(result.body || "");
  } catch (error) {
    throw new CompactionError(`compaction response invalid: ${String(error)}`);
  }

  if (parsed.turn.toolCalls?.length) {
    throw new CompactionError("compaction response unexpectedly emitted tool calls");
  }
  const summary = parsed.turn.content.trim().slice(0, MAX_SUMMARY_CHARS);
  if (!summary) {
    throw new CompactionError("compaction response returned an empty summary");
  }
  return { summary, tokens: parsed.tokens, usage: parsed.usage };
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
        ...(plan.pinnedInitial ? plan.pinnedInitial.turns : []),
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
      estimate = { estimatedPromptTokens: postFull.total, systemPromptTokens: postFull.systemPromptTokens };
    } else if (estimate.estimatedPromptTokens > resolved.usableWindow!) {
      // Measured occupancy exceeded usable window without eviction candidates: recheck full prompt tokens.
      const full = estimateFullPromptTokens(prompt.text, wireTurns, tools);
      if (full.total > resolved.usableWindow!) {
        throw new ContextWindowError(
          `context window exceeded: active prompt requires ~${full.total} tokens, exceeding usable window ${resolved.usableWindow}`,
        );
      }
      estimate = { estimatedPromptTokens: full.total, systemPromptTokens: full.systemPromptTokens };
    }
  } else if (
    resolved.contextWindow !== null &&
    resolved.compactionThresholdTokens !== null &&
    !groups.some((g) => g.hasUnresolvedToolCalls) &&
    estimate.estimatedPromptTokens >= resolved.compactionThresholdTokens
  ) {
    const plan = planCompactionPartition(groups, resolved, baseOverheadTokens);
    if (plan.droppedGroups.length > 0) {
      const remainingTokens = input.unlimitedBudgets
        ? resolved.reserveOutputTokens
        : history.profile.budgets.tokens - tokensUsed;
      if (!input.unlimitedBudgets && remainingTokens <= 0) {
        throw new CompactionError("token budget exhausted before compaction");
      }
      const remainingMs = input.unlimitedBudgets
        ? history.profile.budgets.deadlineMs
        : deadline - host.unixNowMs();
      if (!input.unlimitedBudgets && remainingMs <= 0) {
        throw new CompactionError("deadline budget exhausted before compaction");
      }

      const summarized = yield* runSummarizationRequest(
        endpoint,
        history.profile,
        key,
        history.compaction?.summary,
        plan.droppedGroups,
        Math.min(remainingTokens, resolved.reserveOutputTokens),
        remainingMs,
        resolved.compactInstructions,
      );

      tokensUsed += summarized.tokens;
      input.onTokensSpent?.(summarized.tokens);
      const updatedUsage = [...(history.usage ?? [])];
      if (summarized.usage) {
        updatedUsage.push({
          response_id: `${history.run}:${round}:compact`,
          timestamp: Math.floor(host.unixNowMs() / 1000),
          model: history.profile.model,
          tokens: summarized.usage,
        });
      }
      const boundedUsage = updatedUsage.slice(-completedUsageLimit);

      if (!input.unlimitedBudgets && tokensUsed > history.profile.budgets.tokens) {
        if (summarized.usage) {
          const withUsage: History = { ...history, usage: boundedUsage };
          yield* save(withUsage);
          input.onHistoryCommit?.(withUsage, []);
        }
        throw new CompactionError("token budget exhausted during compaction");
      }

      const compactedCount = plan.droppedGroups.reduce((acc, g) => acc + g.turns.length, 0);
      const nextTurns = [
        ...(plan.pinnedInitial ? plan.pinnedInitial.turns : []),
        ...plan.keptTail.flatMap((g) => g.turns),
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

      const nextWireTurns = buildWireTurns(nextTurns, resolved, nextCompaction);
      const postFull = estimateFullPromptTokens(prompt.text, nextWireTurns, tools);
      if (postFull.total > resolved.usableWindow!) {
        if (summarized.usage) {
          const withUsage: History = { ...history, usage: boundedUsage };
          yield* save(withUsage);
          input.onHistoryCommit?.(withUsage, []);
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

      yield* save(nextHistory);
      history = nextHistory;
      input.onHistoryCommit?.(nextHistory, [dividerEvent, summaryEvent]);
      wireTurns = nextWireTurns;
      estimate = { estimatedPromptTokens: postFull.total, systemPromptTokens: postFull.systemPromptTokens };
    } else if (estimate.estimatedPromptTokens > resolved.usableWindow!) {
      const full = estimateFullPromptTokens(prompt.text, wireTurns, tools);
      if (full.total > resolved.usableWindow!) {
        throw new ContextWindowError(
          `context window exceeded with no older completed turns to compact (~${full.total} > ${resolved.usableWindow})`,
        );
      }
      estimate = { estimatedPromptTokens: full.total, systemPromptTokens: full.systemPromptTokens };
    }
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
