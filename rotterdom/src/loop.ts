import type { HostIoSteps, UsageTokens } from "@codeterm/plugin-sdk";
import type { ChatTurn, Endpoint, NativeToolCall } from "./types";
import { endpointKey, request } from "./adapters";
import {
  EffectUnconfirmed,
  callSignature,
  claim,
  complete,
  recover,
  save,
  type History,
} from "./history";
import { execute } from "./runtime";
import { toolCallScope } from "./toolwire";
import { nativeOutcome } from "./domios";
import { isEffectful } from "./toolspec";
import { assertModelChatCapable } from "./catalog";
import { assertChatCapableEndpoint } from "./providers";

export const COMPLETED_USAGE_LIMIT = 1024;

export interface LoopState {
  history: History;
  endpoint: Endpoint;
  deadline: number;
  tokens: number;
  rounds: number;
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
  if (++state.rounds > state.history.profile.budgets.turns) throw new Error("turn budget exhausted");
  const remaining = state.history.profile.budgets.tokens - state.tokens;
  if (remaining <= 0) throw new Error("token budget exhausted");

  assertChatCapableEndpoint(state.endpoint, state.history.profile.model);
  assertModelChatCapable(state.endpoint, state.history.profile.model);

  const key = yield* endpointKey(state.endpoint);
  const opts = yield* request(
    state.endpoint,
    state.history.profile,
    state.history.turns,
    key,
    remaining,
    true,
    stream,
  );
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
  }
  if (state.tokens > state.history.profile.budgets.tokens) {
    if (completed.usage) yield* save(state.history);
    throw new Error("token budget exhausted");
  }
}

export function* claimAndExecuteTool(
  state: LoopState,
  call: NativeToolCall,
): HostIoSteps<ToolStepOutcome> {
  const previous = claim(
    state.history,
    call.id,
    callSignature(call.name, call.arguments, state.history.profile),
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
    onRow?: (raw: string, unconfirmed: boolean) => string;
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
  const sourceId = opts.onRow ? opts.onRow(raw, unconfirmed) : undefined;
  state.history.turns.push({
    role: "tool",
    toolCallId: call.id,
    content: raw,
    ...(sourceId ? { sourceId } : {}),
  });
  yield* save(state.history);
  return { raw, confirmedNative, unconfirmed };
}

export function recoverLoopHistory(history: History): void {
  recover(history);
}
