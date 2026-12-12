import { ioValue, ioEncoded, ioThen, type HostIoSteps, type HostIoResult } from "@codeterm/plugin-sdk";
import type { AgentTaskInput, AgentTaskResult, FetchResult } from "@codeterm/plugin-sdk";
import { resolve, settings } from "./config";
import { response, truncatedResponse } from "./adapters";
import { CallLedgerLimitError, createHistory, forget, load, save, type History } from "./history";
import { contextOverflowRejection, formatContextOverflowReason } from "./textCut";
import { assertModelChatCapable } from "./catalog";
import { assertChatCapableEndpoint } from "./providers";
import { loadProfileRevisions, type StoredProfileRevision } from "./specializations";
import {
  assertContextConfiguration,
  resolveContextSettings,
  resolveEffectiveContextWindow,
} from "./context";
import {
  MAX_CONSECUTIVE_TRUNCATIONS,
  TRUNCATED_TEXT_CONTINUE_PROMPT,
  buildSyntheticTruncatedCalls,
  claimAndExecuteTool,
  collectKnownCallIds,
  effectiveOutputLimit,
  finalizeToolOutcome,
  prepareModelRequest,
  recordAssistantCompletion,
  recoverLoopHistory,
  truncatedReasoningRetryPrompt,
  truncatedToolErrorText,
  type LoopState,
} from "./loop";
import type { NativeToolCall } from "./types";

interface Run extends LoopState {
  jobs: Set<string>;
  cancelled: boolean;
}

const runs = new Map<string, Run>();

function* finish(runId: string, result: AgentTaskResult): HostIoSteps<AgentTaskResult> {
  const run = runs.get(runId)!;
  run.history.taskResult = result;
  try {
    yield* save(run.history);
  } finally {
    runs.delete(runId);
    forget(run.history.id);
  }
  return result;
}

export function* abortAgentTask(runId: string): HostIoSteps<void> {
  const run = runs.get(runId);
  if (!run) return;
  run.cancelled = true;
  for (const job of run.jobs) {
    yield* ioValue<HostIoResult<"execClose">>({ op: "execClose", job });
  }
  recoverLoopHistory(run.history);
  yield* finish(runId, { status: "cancelled", output: null, error: "unfinished tool effects are unconfirmed" });
}

export function* runAgentTask(input: AgentTaskInput): HostIoSteps<AgentTaskResult> {
  if (
    !/^[A-Za-z0-9_-]{1,100}$/.test(input.runId) ||
    !input.task ||
    input.task.length > 32768 ||
    input.input.length > 32768
  ) {
    throw new Error("invalid agent task");
  }
  let revisions: Record<string, StoredProfileRevision> = {};
  try {
    revisions = yield* loadProfileRevisions();
  } catch {
    revisions = {};
  }
  const selected = resolve({ id: input.profile, revisions });
  assertChatCapableEndpoint(selected.endpoint, selected.profile.model);
  assertModelChatCapable(selected.endpoint, selected.profile.model);

  // Blueprint agent tasks stay isolated with no ownTab binding (empty host env).
  const profile = {
    ...selected.profile,
    ownTab: undefined,
    deny: [...selected.profile.deny, "report"],
    budgets: {
      tokens: Math.min(selected.profile.budgets.tokens, input.maxTokens),
      turns: Math.min(selected.profile.budgets.turns, input.maxTurns),
      deadlineMs: Math.min(selected.profile.budgets.deadlineMs, input.timeoutMs),
    },
  };
  for (const budget of Object.values(profile.budgets)) {
    if (!Number.isInteger(budget) || budget <= 0) throw new Error("invalid task budget");
  }

  const allEndpoints = settings().endpoints;
  const contextWindow = yield* resolveEffectiveContextWindow(profile, selected.endpoint, allEndpoints);
  const contextResolvedAtMs = host.unixNowMs();
  const resolved = resolveContextSettings(profile, selected.endpoint, contextWindow);
  assertContextConfiguration(resolved);

  const id = `task_${input.runId}`;
  const previous = yield* load(id);
  if (previous) {
    return (
      previous.taskResult || {
        status: "failed",
        output: null,
        error: "existing task outcome unconfirmed; never replayed",
      }
    );
  }

  const history: History = createHistory(
    id,
    profile,
    [
      { role: "user", content: input.task },
      ...(input.input ? [{ role: "user" as const, content: input.input }] : []),
    ],
    1,
  );
  const run: Run = {
    history,
    endpoint: selected.endpoint,
    allEndpoints,
    contextWindow,
    contextResolvedAtMs,
    deadline: host.unixNowMs() + profile.budgets.deadlineMs,
    jobs: new Set(),
    tokens: 0,
    rounds: 0,
    consecutiveTruncations: 0,
    cancelled: false,
  };
  yield* save(history);
  runs.set(input.runId, run);

  const fail = function* (e: unknown): HostIoSteps<AgentTaskResult> {
    return yield* finish(input.runId, { status: "failed", output: null, error: String(e) });
  };

  function* calls(queue: NativeToolCall[]): HostIoSteps<AgentTaskResult> {
    if (run.cancelled) return { status: "cancelled", output: null };
    if (host.unixNowMs() >= run.deadline) {
      return yield* finish(input.runId, { status: "deadline_exceeded", output: null, error: "task deadline exceeded" });
    }
    const call = queue.shift();
    if (!call) return yield* next();
    try {
      const protectedIds = new Set<string>(queue.map((queued) => queued.id));
      const step = yield* claimAndExecuteTool(run, call, protectedIds);
      if (step.kind === "cached") {
        run.history.turns.push({ role: "tool", toolCallId: call.id, content: step.raw });
        yield* save(run.history);
        return yield* calls(queue);
      }
      if (step.kind === "pending") {
        const job = step.jobId;
        run.jobs.add(job);
        return yield* ioThen(
          ioValue<unknown>({ op: "awaitJob", job }),
          function* (value: unknown): HostIoSteps<AgentTaskResult> {
            run.jobs.delete(job);
            if (run.cancelled) return { status: "cancelled", output: null } as AgentTaskResult;
            try {
              yield* finalizeToolOutcome(run, call, value, {
                domios: step.domios,
                effectUnconfirmed: false,
                process: true,
              });
              return yield* calls(queue);
            } catch (e) {
              return yield* fail(e);
            }
          },
        );
      }
      yield* finalizeToolOutcome(run, call, step.value, {
        domios: false,
        effectUnconfirmed: step.effectUnconfirmed,
        process: false,
      });
      return yield* calls(queue);
    } catch (e) {
      if (e instanceof CallLedgerLimitError) {
        return yield* fail(e.message);
      }
      return yield* fail(e);
    }
  }

  function* next(): HostIoSteps<AgentTaskResult> {
    if (run.cancelled) return { status: "cancelled", output: null };
    if (host.unixNowMs() >= run.deadline) {
      return yield* finish(input.runId, { status: "deadline_exceeded", output: null, error: "task deadline exceeded" });
    }
    try {
      const { opts, scope, maxOutputTokens } = yield* prepareModelRequest(run, false);
      const started = JSON.parse(
        yield* ioEncoded(ioValue<HostIoResult<"fetchStart">>({ op: "fetchStart", options: opts })),
      ) as { jobId?: string; error?: string };
      if (!started.jobId) throw new Error(started.error || "request start failed");
      const job = started.jobId;
      run.jobs.add(job);
      return yield* ioThen(
        ioValue<FetchResult>({ op: "awaitJob", job }),
        function* (value: FetchResult): HostIoSteps<AgentTaskResult> {
          run.jobs.delete(job);
          if (run.cancelled) return { status: "cancelled", output: null } as AgentTaskResult;
          try {
            if (host.unixNowMs() >= run.deadline) {
              return yield* finish(input.runId, {
                status: "deadline_exceeded",
                output: null,
                error: "task deadline exceeded",
              });
            }
            if (value.error || !value.status || value.status < 200 || value.status >= 300) {
              if (!value.error) {
                const overflow = contextOverflowRejection(value.status, value.body);
                if (overflow) throw new Error(formatContextOverflowReason(overflow));
              }
              throw new Error(value.error || `endpoint HTTP ${value.status}`);
            }
            const truncated = truncatedResponse(value.body || "");
            if (truncated) {
              yield* recordAssistantCompletion(run, {
                turn: { role: "assistant", content: truncated.content },
                tokens: truncated.tokens,
                usage: truncated.usage,
              });
              const effectiveLimit = effectiveOutputLimit(maxOutputTokens, truncated.usage);
              const attempt = (run.consecutiveTruncations ?? 0) + 1;
              run.consecutiveTruncations = attempt;
              if (attempt > MAX_CONSECUTIVE_TRUNCATIONS) {
                throw new Error(
                  `Response hit the output token limit (${effectiveLimit} tokens) ${attempt} consecutive times (recovery limit: ${MAX_CONSECUTIVE_TRUNCATIONS}); split large edits or outputs into smaller steps.`,
                );
              }
              if (truncated.calls.length > 0) {
                const syntheticCalls = buildSyntheticTruncatedCalls(
                  truncated.calls,
                  scope,
                  collectKnownCallIds(run.history),
                ).map((item) => item.call);
                const toolErrorText = truncatedToolErrorText(effectiveLimit);
                const rawToolError = JSON.stringify({ error: toolErrorText });
                if (syntheticCalls.length > 0) {
                  run.history.turns.push({ role: "assistant", content: truncated.content, toolCalls: syntheticCalls });
                  for (const call of syntheticCalls) {
                    run.history.turns.push({ role: "tool", toolCallId: call.id, content: rawToolError });
                  }
                } else {
                  if (truncated.content) run.history.turns.push({ role: "assistant", content: truncated.content });
                  run.history.turns.push({ role: "user", content: toolErrorText, synthetic: true });
                }
              } else if (truncated.content) {
                run.history.turns.push({ role: "assistant", content: truncated.content });
                run.history.turns.push({ role: "user", content: TRUNCATED_TEXT_CONTINUE_PROMPT, synthetic: true });
              } else {
                run.history.turns.push({ role: "user", content: truncatedReasoningRetryPrompt(effectiveLimit), synthetic: true });
              }
              yield* save(run.history);
              return yield* next();
            }
            const completed = response(value.body || "", scope);
            run.consecutiveTruncations = 0;
            yield* recordAssistantCompletion(run, completed);
            const { turn } = completed;
            run.history.turns.push(turn);
            yield* save(run.history);
            if (turn.toolCalls?.length) return yield* calls([...turn.toolCalls]);
            let output: AgentTaskResult["output"] = turn.content;
            try {
              output = JSON.parse(turn.content);
            } catch {}
            if (JSON.stringify(output).length > 60000) throw new Error("task output exceeds limit");
            return yield* finish(input.runId, { status: "done", output });
          } catch (e) {
            return yield* fail(e);
          }
        },
      );
    } catch (e) {
      if (e instanceof CallLedgerLimitError) {
        return yield* fail(e.message);
      }
      return yield* fail(e);
    }
  }

  return yield* next();
}
