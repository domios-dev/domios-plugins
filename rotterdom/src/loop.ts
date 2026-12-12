import type { HostIoSteps, UsageTokens } from "@codeterm/plugin-sdk";
import type { ChatTurn, Endpoint, NativeToolCall } from "./types";
import { buildPreparedRequest, endpointKey } from "./adapters";
import {
  EffectUnconfirmed,
  callSignature,
  claim,
  complete,
  recover,
  save,
  type History,
  type PersistedTimelineEvent,
} from "./history";
import { execute } from "./runtime";
import { isValidToolCallId, isValidToolName, toolCallScope } from "./toolwire";
import type { TruncatedToolCall } from "./stream";
import { nativeOutcome } from "./domios";
import { isEffectful } from "./toolspec";
import {
  CATALOG_CACHE_TTL_MS,
  assertModelChatCapable,
  cachedDiscoveredContextWindow,
  resolveModelVision,
} from "./catalog";
import { assertChatCapableEndpoint } from "./providers";
import {
  assertContextConfiguration,
  prepareContextForRequest,
  resolveContextSettings,
  resolveContextWindow,
  resolveEffectiveContextWindow,
  type ResolvedContextSettings,
} from "./context";
import { hydrateCachedImages, resolveImageUrlForWire, type ImageDataCache } from "./images";
import { TOOL_RESULT_CHARS, boundShellResult, formatStatusLine, statusLineParts } from "./meter";
import { headUnits } from "./textCut";

export const COMPLETED_USAGE_LIMIT = 1024;
export const MAX_CONSECUTIVE_TRUNCATIONS = 3;
export const TRUNCATED_TEXT_CONTINUE_PROMPT = "continue exactly where you stopped";

/**
 * Waits before each automatic retry of a model request that failed in transport (about 2 minutes in all).
 * A local model server that is down or restarting announces nothing when it comes back, so the only way to
 * notice is to try again; the bound keeps a server that stays down from holding the turn open for long.
 */
export const TRANSIENT_RETRY_DELAYS_MS = [5_000, 15_000, 30_000, 60_000] as const;

/**
 * The cause of a model request failure that may pass on its own (the server is down, restarting, overloaded or
 * cut the answer off), or null for one that will not. Every such failure happens before the response completed,
 * so before any of its tool calls ran: the model request is not an effect and sending it again is safe.
 */
export function transientModelFailure(classification: string, hostError?: string): string | null {
  switch (classification) {
    case "transport_failed":
      if (hostError && /refused/i.test(hostError)) return "connection refused";
      if (hostError && /reset/i.test(hostError)) return "connection reset";
      if (hostError && /timed? ?out/i.test(hostError)) return "timed out";
      return "no connection";
    case "body_read_failed":
      return "connection lost mid-response";
    case "invalid_sse":
      return "invalid event stream";
    case "incomplete_response":
      return "incomplete response";
    case "http_status_unavailable":
      return "no response status";
  }
  const http = /^http_(\d+)$/.exec(classification);
  const status = http ? Number(http[1]) : 0;
  return status === 429 || (status >= 500 && status <= 599) ? `HTTP ${status}` : null;
}

/** "Model server unreachable (http://127.0.0.1:18084, qwen): connection refused": endpoint origin, model, cause. */
export function modelServerFailureText(baseUrl: string, model: string, cause: string): string {
  const origin = /^[a-z][a-z0-9+.-]*:\/\/[^/?#]*/i.exec(baseUrl)?.[0] ?? baseUrl;
  const what = /^(?:connection|no connection|timed out)/.test(cause) ? "Model server unreachable" : "Model server failed";
  return `${what} (${origin}, ${model}): ${cause}`;
}

export function truncatedToolErrorText(limitTokens: number): string {
  return `your tool call was cut off at the output limit (${limitTokens} tokens); nothing was executed; split the content into smaller calls (for example write a skeleton, then edit_file section by section)`;
}

export function truncatedReasoningRetryPrompt(limitTokens: number): string {
  return `Your previous response hit the output token limit (${limitTokens} tokens) before producing visible output or a tool call. Keep reasoning brief and emit your answer or next small tool call directly.`;
}

export function effectiveOutputLimit(requestedMaxTokens: number, usage?: UsageTokens): number {
  return usage?.output && usage.output > 0
    ? Math.min(requestedMaxTokens, usage.output)
    : requestedMaxTokens;
}

export function collectKnownCallIds(history: History): Set<string> {
  const known = new Set<string>(Object.keys(history.ledger));
  for (const fp of history.callFingerprints ?? []) known.add(fp.id);
  for (const turn of history.turns) {
    for (const call of turn.toolCalls ?? []) known.add(call.id);
    if (turn.toolCallId) known.add(turn.toolCallId);
  }
  return known;
}

export function buildSyntheticTruncatedCalls(
  calls: readonly TruncatedToolCall[],
  scope: string,
  existingIds: ReadonlySet<string>,
): { slotIndex: number; call: NativeToolCall }[] {
  const used = new Set<string>(existingIds);
  const out: { slotIndex: number; call: NativeToolCall }[] = [];
  for (const slot of calls) {
    if (!isValidToolName(slot.name)) continue;
    let id = slot.id && isValidToolCallId(slot.id) && !used.has(slot.id)
      ? slot.id
      : `call_${scope}_${slot.index}`;
    let suffix = 1;
    while (used.has(id)) {
      id = `call_${scope}_${slot.index}_${suffix++}`;
    }
    used.add(id);
    out.push({
      slotIndex: slot.index,
      call: { id, name: slot.name, arguments: "{}" },
    });
  }
  return out;
}

export interface LoopState {
  history: History;
  endpoint: Endpoint;
  allEndpoints?: Endpoint[];
  contextWindow: number | null;
  contextResolvedAtMs?: number;
  deadline: number;
  tokens: number;
  rounds: number;
  consecutiveTruncations?: number;
  unlimitedBudgets?: boolean;
  lastSystemPromptTokens?: number;
  forceCompact?: { instructions?: string };
  imageCache?: ImageDataCache;
  onHistoryCommit?: (next: History, events: PersistedTimelineEvent[]) => void;
}

export interface PreparedRequest {
  opts: {
    method: string;
    body: string;
    timeoutMs: number;
    url: string;
    headers: Record<string, string>;
  };
  scope: string;
  maxOutputTokens: number;
  /** The prompt's estimated size in tokens, for the status shown while the server reads it. */
  promptTokens: number;
}

export type ToolStepOutcome =
  | { kind: "cached"; raw: string }
  | { kind: "pending"; jobId: string; domios: boolean }
  | { kind: "immediate"; value: unknown; effectUnconfirmed: boolean };

export interface FinalizedToolOutcome {
  raw: string;
  confirmedNative: boolean;
  unconfirmed: boolean;
}

export function syncOccupancyContextWindow(
  history: History,
  resolved: ResolvedContextSettings,
): void {
  if (!history.occupancy) return;
  history.occupancy = {
    ...history.occupancy,
    windowTokens: resolved.contextWindow,
    compactionThresholdTokens: resolved.compactionThresholdTokens,
    mode: resolved.mode,
  };
}

/**
 * Keeps the session's effective context window aligned with live server capacity:
 * - Within TTL: synchronously adopts any fresh discovery cache entry (zero network).
 * - After TTL (or clock rollback): refreshes via `resolveEffectiveContextWindow` (uses the TTL cache).
 */
export function* refreshSessionContextWindow(state: LoopState): HostIoSteps<void> {
  const now = host.unixNowMs();
  const profile = state.history.profile;
  const endpoint = state.endpoint;
  const allEndpoints = state.allEndpoints;

  const lastResolvedAt = state.contextResolvedAtMs;
  const ttlExpired =
    lastResolvedAt === undefined ||
    now - lastResolvedAt < 0 ||
    now - lastResolvedAt >= CATALOG_CACHE_TTL_MS;

  if (!ttlExpired) {
    const cached = cachedDiscoveredContextWindow(endpoint, profile.model, allEndpoints);
    if (cached !== undefined) {
      const nextWindow = resolveContextWindow(profile, endpoint, cached);
      if (
        nextWindow !== state.contextWindow ||
        (state.history.occupancy && state.history.occupancy.windowTokens !== nextWindow)
      ) {
        const nextResolved = resolveContextSettings(profile, endpoint, cached);
        assertContextConfiguration(nextResolved);
        state.contextWindow = nextWindow;
        syncOccupancyContextWindow(state.history, nextResolved);
      }
    }
    return;
  }

  const nextWindow = yield* resolveEffectiveContextWindow(profile, endpoint, allEndpoints);
  const nextResolved = resolveContextSettings(profile, endpoint, nextWindow);
  assertContextConfiguration(nextResolved);
  state.contextWindow = nextWindow;
  state.contextResolvedAtMs = host.unixNowMs();
  syncOccupancyContextWindow(state.history, nextResolved);
}

/**
 * Gives the last tool result of a just-completed tool round the harness status line, once. It is stored on the turn
 * (not recomputed per request) so every later request repeats the same bytes and the cached prompt prefix holds.
 */
export function attachStatusLine(state: LoopState, completedRound: number): void {
  const history = state.history;
  if (history.profile.statusLine === false) return;
  const last = history.turns[history.turns.length - 1];
  if (!last || last.role !== "tool" || last.meter !== undefined) return;
  const lastUsage = history.usage?.[history.usage.length - 1];
  const usage = lastUsage && lastUsage.response_id === `${history.run}:${completedRound}` ? lastUsage.tokens : undefined;
  let windowTokens: number | null = null;
  try {
    windowTokens = resolveContextSettings(history.profile, state.endpoint, state.contextWindow).contextWindow;
  } catch {
    windowTokens = null;
  }
  const startedAt = state.deadline - history.profile.budgets.deadlineMs;
  const elapsed = host.unixNowMs() - startedAt;
  const meter = formatStatusLine(
    statusLineParts(completedRound, usage, windowTokens, Number.isFinite(elapsed) && elapsed >= 0 ? elapsed : undefined),
  );
  // A new object, so history persistence (which diffs turns by identity) records the change.
  history.turns[history.turns.length - 1] = { ...last, meter };
}

export function* prepareModelRequest(
  state: LoopState,
  stream: boolean,
): HostIoSteps<PreparedRequest> {
  if (host.unixNowMs() >= state.deadline) throw new Error("deadline budget exhausted");
  const completedRound = state.rounds;
  if (!state.unlimitedBudgets) {
    if (++state.rounds > state.history.profile.budgets.turns) throw new Error("turn budget exhausted");
    if (state.history.profile.budgets.tokens - state.tokens <= 0) throw new Error("token budget exhausted");
  } else {
    state.rounds++;
  }

  assertChatCapableEndpoint(state.endpoint, state.history.profile.model);
  assertModelChatCapable(state.endpoint, state.history.profile.model);
  yield* refreshSessionContextWindow(state);
  attachStatusLine(state, completedRound);

  const forceCompact = state.forceCompact;
  state.forceCompact = undefined;
  const key = yield* endpointKey(state.endpoint);
  const prepared = yield* prepareContextForRequest({
    history: state.history,
    endpoint: state.endpoint,
    key,
    contextWindow: state.contextWindow,
    deadline: state.deadline,
    tokensUsed: state.tokens,
    round: state.rounds,
    completedUsageLimit: COMPLETED_USAGE_LIMIT,
    unlimitedBudgets: state.unlimitedBudgets,
    ...(forceCompact ? { forceCompact } : {}),
    onHistoryCommit: (next, events) => {
      state.history = next;
      state.onHistoryCommit?.(next, events);
    },
    onTokensSpent: (spent) => {
      state.tokens += spent;
    },
  });
  state.lastSystemPromptTokens = prepared.systemPromptTokens;

  if (!state.unlimitedBudgets && state.history.profile.budgets.tokens - state.tokens <= 0) {
    throw new Error("token budget exhausted");
  }

  const hasImageAttachments = prepared.wireTurns.some((t) => t.role === "user" && Boolean(t.attachments?.length));
  let resolveImageUrl: ((ref: import("./types").ImageAttachmentRef) => string | null) | undefined;
  if (hasImageAttachments) {
    const vision = yield* resolveModelVision(state.endpoint, state.history.profile.model, state.allEndpoints);
    const cache = state.imageCache ?? (state.imageCache = new Map());
    if (vision) {
      yield* hydrateCachedImages(prepared.wireTurns, true, cache);
    }
    resolveImageUrl = (ref) => resolveImageUrlForWire(ref, vision, cache);
  }

  const opts = buildPreparedRequest(
    state.endpoint,
    state.history.profile,
    key,
    prepared,
    stream,
    state.history.id,
    resolveImageUrl,
  );
  opts.timeoutMs = Math.max(1, Math.min(opts.timeoutMs, state.deadline - host.unixNowMs()));
  const scope = toolCallScope(state.history.id, state.history.run, state.rounds);
  return { opts, scope, maxOutputTokens: prepared.maxOutputTokens, promptTokens: prepared.estimatedPromptTokens };
}

export function* recordAssistantCompletion(
  state: LoopState,
  completed: { turn: ChatTurn; tokens: number; usage?: UsageTokens },
): HostIoSteps<void> {
  state.tokens += completed.tokens;
  if (completed.usage) {
    (state.history.usage ??= []).push({
      response_id: `${state.history.run}:${state.rounds}`,
      timestamp: Math.floor(host.unixNowMs() / 1000),
      model: state.history.profile.model,
      tokens: completed.usage,
    });
    state.history.usage = state.history.usage.slice(-COMPLETED_USAGE_LIMIT);

    const resolved = resolveContextSettings(state.history.profile, state.endpoint, state.contextWindow);
    state.history.occupancy = {
      usedTokens: completed.usage.input,
      windowTokens: resolved.contextWindow,
      compactionThresholdTokens: resolved.compactionThresholdTokens,
      mode: resolved.mode,
      updatedAt: host.unixNowMs(),
      atTurnCount: state.history.turns.length,
      compactionEpoch: state.history.compaction?.epoch ?? 0,
      measured: true,
      ...(state.lastSystemPromptTokens !== undefined
        ? { systemPromptTokens: state.lastSystemPromptTokens }
        : {}),
    };
  }
  if (!state.unlimitedBudgets && state.tokens > state.history.profile.budgets.tokens) {
    if (completed.usage) yield* save(state.history);
    throw new Error("token budget exhausted");
  }
}

export function* claimAndExecuteTool(
  state: LoopState,
  call: NativeToolCall,
  protectedIds?: ReadonlySet<string>,
): HostIoSteps<ToolStepOutcome> {
  const previous = claim(
    state.history,
    call.id,
    callSignature(call.name, call.arguments, state.history.profile),
    undefined,
    protectedIds,
  );
  if (previous !== null) return { kind: "cached", raw: previous };

  yield* save(state.history);
  let value: unknown;
  let effectUnconfirmed = false;
  try {
    value = yield* execute(state.history.profile, call.name, JSON.parse(call.arguments), state.deadline);
  } catch (error) {
    effectUnconfirmed = error instanceof EffectUnconfirmed;
    value = { error: String(error) };
  }
  if (value && typeof value === "object" && "jobId" in value) {
    return {
      kind: "pending",
      jobId: String(value.jobId),
      domios: "domios" in value && value.domios === true,
    };
  }
  return { kind: "immediate", value, effectUnconfirmed };
}

export function* finalizeToolOutcome(
  state: LoopState,
  call: NativeToolCall,
  value: unknown,
  opts: {
    domios: boolean;
    effectUnconfirmed: boolean;
    process: boolean;
    onRow?: (raw: string, unconfirmed: boolean) => { id: string; seq: number };
  },
): HostIoSteps<FinalizedToolOutcome> {
  const outcome = value && typeof value === "object" ? (value as { error?: unknown; code?: number }) : {};
  host.log(
    "debug",
    `[rotterdom.executor] result=${outcome.error || (typeof outcome.code === "number" && outcome.code !== 0) ? "failed" : "returned"}`,
  );
  // An oversized process result keeps the head and tail of its output (errors come last) with the full text in the
  // pad; other results keep the plain cap.
  const bounded =
    call.name === "shell" && opts.process && !opts.domios
      ? yield* boundShellResult(state.history.profile, state.rounds, call.id, value)
      : value;
  const raw = headUnits(JSON.stringify(bounded), TOOL_RESULT_CHARS);
  const confirmedNative = opts.domios && nativeOutcome(call.name, value) === "confirmed";
  const unconfirmed =
    isEffectful(call.name, state.history.profile) &&
    (opts.effectUnconfirmed ||
      (opts.process && (opts.domios ? !confirmedNative : outcome.code !== 0 || Boolean(outcome.error))));

  complete(state.history, call.id, raw, unconfirmed);
  const rowMeta = opts.onRow ? opts.onRow(raw, unconfirmed) : undefined;
  state.history.turns.push({
    role: "tool",
    toolCallId: call.id,
    content: raw,
    ...(rowMeta ? { sourceId: rowMeta.id, rowSeq: rowMeta.seq } : {}),
  });
  yield* save(state.history);
  return { raw, confirmedNative, unconfirmed };
}

export function recoverLoopHistory(history: History): void {
  recover(history);
}
