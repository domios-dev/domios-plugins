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
import { toolCallScope } from "./toolwire";
import { nativeOutcome } from "./domios";
import { isEffectful } from "./toolspec";
import { assertModelChatCapable } from "./catalog";
import { assertChatCapableEndpoint } from "./providers";
import { prepareContextForRequest, resolveContextSettings } from "./context";

export const COMPLETED_USAGE_LIMIT = 1024;

export interface LoopState {
  history: History;
  endpoint: Endpoint;
  contextWindow: number | null;
  deadline: number;
  tokens: number;
  rounds: number;
  unlimitedBudgets?: boolean;
  lastSystemPromptTokens?: number;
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

export function* prepareModelRequest(
  state: LoopState,
  stream: boolean,
): HostIoSteps<PreparedRequest> {
  if (host.unixNowMs() >= state.deadline) throw new Error("deadline budget exhausted");
  if (!state.unlimitedBudgets) {
    if (++state.rounds > state.history.profile.budgets.turns) throw new Error("turn budget exhausted");
    if (state.history.profile.budgets.tokens - state.tokens <= 0) throw new Error("token budget exhausted");
  } else {
    state.rounds++;
  }

  assertChatCapableEndpoint(state.endpoint, state.history.profile.model);
  assertModelChatCapable(state.endpoint, state.history.profile.model);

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

  const opts = buildPreparedRequest(state.endpoint, state.history.profile, key, prepared, stream);
  opts.timeoutMs = Math.max(1, Math.min(opts.timeoutMs, state.deadline - host.unixNowMs()));
  const scope = toolCallScope(state.history.id, state.history.run, state.rounds);
  return { opts, scope };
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
  const raw = JSON.stringify(value).slice(0, 32768);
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
