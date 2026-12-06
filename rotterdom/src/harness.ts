import { ioValue, type HostIoSteps, type HostIoResult } from "@codeterm/plugin-sdk";
import type { NormalizedChatMessage } from "@codeterm/plugin-sdk";
import type { Endpoint, NativeToolCall, Profile } from "./types";
import { CompletionStream } from "./stream";
import { load, save, type History } from "./history";
import { withPromptSettings, type PromptSettings } from "./prompt";
import { assertModelChatCapable, isModelDeclaredOnEndpoint } from "./catalog";
import { assertChatCapableEndpoint } from "./providers";
import {
  COMPLETED_USAGE_LIMIT,
  claimAndExecuteTool,
  finalizeToolOutcome,
  prepareModelRequest,
  recordAssistantCompletion,
  recoverLoopHistory,
  type LoopState,
} from "./loop";
import * as inbound from "./inbound";

interface Session extends LoopState, inbound.BoundarySession {
  rows: NormalizedChatMessage[];
  revisions: number[];
  revision: number;
  done: boolean;
  request?: { job: string; stream: CompletionStream; row?: number };
  calls: NativeToolCall[];
  execution?: { job: string; call: NativeToolCall; domios: boolean };
  candidate?: { callId: string; resultId: string };
}

const sessions = new Map<string, Session>();

function row(
  s: Session,
  type: string,
  content: string,
  extra: {
    id?: string;
    toolId?: string;
    replyId?: string;
    toolName?: string;
    toolArgs?: string;
    systemSubtype?: string;
    toolInput?: unknown;
    toolResult?: string;
    toolError?: boolean;
    toolExitCode?: number;
    toolStatus?: string;
    toolInterrupted?: boolean;
  } = {},
): string {
  const id = extra.id ?? `row_${s.history.id}_${s.history.nextRow ?? 0}`;
  if (!extra.id) s.history.nextRow = (s.history.nextRow ?? 0) + 1;
  if (s.rows.some((entry) => entry.id === id)) throw new Error("source row identity already exists");
  s.rows.push({ id, type, content, ...extra });
  s.revisions.push(++s.revision);
  if (type === "tool_call" || type === "tool_result") host.log("debug", `[rotterdom.projection] ${type}=1`);
  return id;
}

function restoredRows(s: Session): void {
  for (const turn of s.history.turns) {
    row(s, turn.role === "tool" ? "tool_result" : turn.role, turn.content, {
      id: turn.sourceId ?? `${s.history.id}-${s.rows.length}`,
      toolId: turn.toolCallId,
      ...(turn.role === "tool" ? { toolResult: turn.content } : {}),
    });
    const replyId = s.rows[s.rows.length - 1].id;
    for (const c of turn.toolCalls || []) {
      row(s, "tool_call", c.arguments, {
        id: c.sourceId ?? `${s.history.id}-${s.rows.length}`,
        toolId: c.id,
        toolName: c.name,
        toolArgs: c.arguments,
        toolInput: JSON.parse(c.arguments),
        replyId,
      });
    }
  }
}

function session(id: string): Session {
  const s = sessions.get(id);
  if (!s) throw new Error("session is not open");
  return s;
}

export function* open(
  id: string,
  profile: Profile,
  endpoint: Endpoint,
  resume: boolean | "auto" = false,
  ownTab?: Profile["ownTab"],
  promptOverrides: PromptSettings = {},
): HostIoSteps<string> {
  if (sessions.has(id)) throw new Error("session already open");
  assertChatCapableEndpoint(endpoint, profile.model);
  assertModelChatCapable(endpoint, profile.model);

  const old = resume ? (yield* load(id)) : null;
  if (resume === true && !old) throw new Error("persisted session not found");
  const history: History = old || { version: 1, id, profile, turns: [], ledger: {}, run: 0 };
  if (old && (old.profile.id !== profile.id || old.profile.root !== profile.root)) {
    throw new Error("resume profile or root changed");
  }
  history.profile = withPromptSettings(
    {
      ...profile,
      ...(old ? { customPrompt: old.profile.customPrompt, promptMode: old.profile.promptMode } : {}),
      ownTab,
    },
    promptOverrides,
  );
  if (history.usage) history.usage = history.usage.slice(-COMPLETED_USAGE_LIMIT);

  const s: Session = {
    history,
    rows: [],
    revisions: [],
    revision: 0,
    endpoint,
    deadline: 0,
    tokens: 0,
    rounds: 0,
    done: true,
    calls: [],
  };
  restoredRows(s);
  if (ownTab && history.inbound?.ready) {
    const ready = { ...history.inbound.ready, bindingNonce: ownTab.bindingNonce };
    history.inbound.ready = ready;
    s.boundary = ready;
    s.done = false;
    const saved = history.inbound.continuation;
    if (!saved) throw new Error("native boundary continuation unavailable");
    s.rounds = saved.round;
    s.tokens = saved.tokens;
    s.deadline = saved.deadline;
  }
  yield* save(history);
  sessions.set(id, s);
  return id;
}

function* cancel(s: Session): HostIoSteps<void> {
  if (s.request) yield* ioValue<HostIoResult<"fetchStreamClose">>({ op: "fetchStreamClose", job: s.request.job });
  if (s.execution) yield* ioValue<HostIoResult<"execClose">>({ op: "execClose", job: s.execution.job });
  s.request = undefined;
  s.execution = undefined;
  s.calls = [];
}

function* stop(s: Session, reason: string, interrupted = false): HostIoSteps<void> {
  yield* cancel(s);
  recoverLoopHistory(s.history);
  s.boundary = undefined;
  s.candidate = undefined;
  if (s.history.inbound) s.history.inbound = { ...s.history.inbound, ready: undefined, continuation: undefined };
  row(s, interrupted ? "system" : "assistant", reason, interrupted ? { systemSubtype: "turn_stop_reason" } : {});
  s.done = true;
  yield* save(s.history);
}

class StreamInterrupted extends Error {
  constructor(readonly classification: string) {
    super("Response interrupted");
  }
}

function partial(s: Session, current: NonNullable<Session["request"]>): void {
  if (current.stream.content && current.row === undefined) {
    row(s, "assistant", current.stream.content);
    current.row = s.rows.length - 1;
  } else if (current.row !== undefined && s.rows[current.row].content !== current.stream.content) {
    s.rows[current.row].content = current.stream.content;
    s.revisions[current.row] = ++s.revision;
  }
}

function* startRequest(s: Session): HostIoSteps<void> {
  const { opts, scope } = yield* prepareModelRequest(s, true);
  const job = yield* ioValue<HostIoResult<"fetchStreamStart">>({ op: "fetchStreamStart", options: opts });
  if (!job.jobId) throw new Error(job.error || "request start failed");
  s.request = { job: job.jobId, stream: new CompletionStream(scope) };
}

export function* send(id: string, text: string): HostIoSteps<void> {
  const s = session(id);
  if (!s.done || s.boundary || s.frozen) throw new Error("session is busy");
  if (!text || text.length > 32768) throw new Error("invalid message size");
  if (s.history.turns.length > 1000) throw new Error("history limit reached; open a new session");
  s.history.run++;
  const sourceId = row(s, "user", text);
  s.history.turns.push({ role: "user", content: text, sourceId });
  s.deadline = host.unixNowMs() + s.history.profile.budgets.deadlineMs;
  s.candidate = undefined;
  s.rounds = 0;
  s.tokens = 0;
  s.done = false;
  yield* save(s.history);
  try {
    yield* startRequest(s);
  } catch (e) {
    yield* stop(s, String(e));
  }
}

function* recordResult(
  s: Session,
  call: NativeToolCall,
  value: unknown,
  domios = false,
  effectUnconfirmed = false,
  process = false,
): HostIoSteps<void> {
  const observed = value && typeof value === "object" ? (value as { code?: number; error?: unknown }) : {};
  let resultRowId = "";
  const finalized = yield* finalizeToolOutcome(s, call, value, {
    domios,
    effectUnconfirmed,
    process,
    onRow: (raw, unconfirmed) => {
      resultRowId = row(s, "tool_result", raw, {
        toolId: call.id,
        toolResult: raw,
        ...(typeof observed.code === "number" ? { toolExitCode: observed.code } : {}),
        toolError: Boolean(observed.error || unconfirmed || (typeof observed.code === "number" && observed.code !== 0)),
        ...(unconfirmed ? { toolInterrupted: true } : {}),
        toolStatus: unconfirmed ? "unknown" : "completed",
      });
      return resultRowId;
    },
  });
  if (finalized.confirmedNative) s.candidate = { callId: call.id, resultId: resultRowId };
}

export function* pump(id: string): HostIoSteps<void> {
  const s = session(id);
  if (s.done || s.frozen) return;
  if (s.boundary) {
    if (host.unixNowMs() >= s.deadline) yield* stop(s, "turn deadline exceeded");
    return;
  }
  try {
    if (host.unixNowMs() >= s.deadline) throw new Error("deadline budget exhausted");
    if (s.request) {
      const current = s.request;
      const pollResult = yield* ioValue<HostIoResult<"fetchStreamPoll">>({ op: "fetchStreamPoll", job: current.job });
      if (pollResult.status && (pollResult.status < 200 || pollResult.status >= 300)) {
        throw new StreamInterrupted(`http_${pollResult.status}`);
      }
      try {
        for (const chunk of pollResult.chunks || []) current.stream.push(chunk);
      } catch {
        throw new StreamInterrupted("invalid_sse");
      } finally {
        partial(s, current);
      }
      if (pollResult.error) {
        throw new StreamInterrupted(
          pollResult.error.startsWith("stream failed") ? "body_read_failed" : "transport_failed",
        );
      }
      if (!pollResult.done) return;
      if (!pollResult.status) throw new StreamInterrupted("http_status_unavailable");

      let completed: ReturnType<CompletionStream["result"]>;
      try {
        completed = current.stream.result();
      } catch {
        const summary = current.stream.summary();
        host.log("debug", `[rotterdom.response] parser=refused finish=${summary.finish} calls=${summary.calls}`);
        throw new StreamInterrupted("incomplete_response");
      }
      const summary = current.stream.summary();
      host.log("debug", `[rotterdom.response] parser=accepted finish=${summary.finish} calls=${summary.calls}`);
      yield* ioValue<HostIoResult<"fetchStreamClose">>({ op: "fetchStreamClose", job: current.job });
      s.request = undefined;

      yield* recordAssistantCompletion(s, completed);
      const { turn } = completed;
      if (current.row === undefined) {
        row(s, "assistant", turn.content);
        current.row = s.rows.length - 1;
      }
      const replyId = s.rows[current.row].id;
      turn.sourceId = replyId;
      s.history.turns.push(turn);
      s.calls = [...(turn.toolCalls || [])];
      for (const call of s.calls) {
        call.sourceId = row(s, "tool_call", call.arguments, {
          toolId: call.id,
          toolName: call.name,
          toolArgs: call.arguments,
          toolInput: JSON.parse(call.arguments),
          toolStatus: "pending",
          replyId,
        });
      }
      yield* save(s.history);
      if (!s.calls.length) {
        s.done = true;
        return;
      }
    }

    if (s.execution) {
      const pending = s.execution;
      const polled = yield* ioValue<HostIoResult<"execPoll">>({ op: "execPoll", job: pending.job });
      if (!polled.done) return;
      yield* ioValue<HostIoResult<"execClose">>({ op: "execClose", job: pending.job });
      s.execution = undefined;
      yield* recordResult(s, pending.call, polled, pending.domios, false, true);
    }

    const call = s.calls.shift();
    if (call) {
      const step = yield* claimAndExecuteTool(s, call);
      if (step.kind === "cached") {
        const sourceId = row(s, "tool_result", step.raw, { toolId: call.id, toolResult: step.raw });
        s.history.turns.push({ role: "tool", toolCallId: call.id, content: step.raw, sourceId });
        yield* save(s.history);
      } else if (step.kind === "pending") {
        host.log("debug", "[rotterdom.executor] process_started=1");
        s.execution = { job: step.jobId, call, domios: step.domios };
      } else {
        yield* recordResult(s, call, step.value, false, step.effectUnconfirmed, false);
      }
      return;
    }

    if (!s.execution && s.candidate && s.history.profile.ownTab) {
      yield* inbound.pauseForResult(s, s.candidate.callId, s.candidate.resultId);
      s.candidate = undefined;
      return;
    }
    if (!s.execution) {
      s.candidate = undefined;
      yield* startRequest(s);
    }
  } catch (e) {
    if (e instanceof StreamInterrupted) {
      if (e.classification === "invalid_sse") host.log("debug", "[rotterdom.response] parser=error");
      host.log("debug", `[rotterdom.stream] ${e.classification}`);
      yield* stop(s, "Response interrupted", true);
    } else {
      yield* stop(s, String(e));
    }
  }
}

export function poll(id: string, cursor?: string | null) {
  const s = session(id);
  const index = cursor == null ? 0 : Number(cursor);
  if (!Number.isInteger(index) || index < 0 || index > s.revision) throw new Error("invalid cursor");
  return { messages: s.rows.filter((_, i) => s.revisions[i] > index), cursor: String(s.revision), done: s.done };
}

export function* close(id: string): HostIoSteps<void> {
  const s = session(id);
  if (s.frozen) yield* cancel(s);
  else if (!s.done) yield* stop(s, "Turn cancelled; uncertain calls will not replay.");
  sessions.delete(id);
}

export function info(id: string) {
  return { model: session(id).history.profile.model };
}

export function completedUsage(id: string) {
  return (session(id).history.usage ?? []).slice(-COMPLETED_USAGE_LIMIT);
}

export function* setModel(id: string, model: string): HostIoSteps<void> {
  const s = session(id);
  if (!s.done || s.boundary || s.frozen) throw new Error("session is busy");
  assertChatCapableEndpoint(s.endpoint, model);
  if (!isModelDeclaredOnEndpoint(s.endpoint, model)) {
    throw new Error("model is not configured on this endpoint");
  }
  assertModelChatCapable(s.endpoint, model);
  s.history.profile = { ...s.history.profile, model };
  yield* save(s.history);
}

export function inboundBoundary(id: string) {
  return inbound.inboundBoundary(session(id));
}

function publishConsumed(s: Session, receipt: inbound.BoundaryReceipt): void {
  if (receipt.state !== "consumed") return;
  for (const id of receipt.sendIds) {
    if (s.rows.some((entry) => entry.id === id)) continue;
    const turn = s.history.turns.find((t) => t.role === "user" && t.sourceId === id);
    if (!turn) throw new Error("persisted consumed source row unavailable");
    row(s, "user", turn.content, { id });
  }
}

export function* consumeInboundBoundary(
  id: string,
  request: inbound.ConsumeRequest,
): HostIoSteps<inbound.BoundaryReceipt> {
  const s = session(id);
  const receipt = yield* inbound.consumeInboundBoundary(s, request);
  publishConsumed(s, receipt);
  return receipt;
}

export function* inboundBoundaryStatus(id: string, boundaryId: string): HostIoSteps<inbound.BoundaryReceipt> {
  const s = session(id);
  const receipt = yield* inbound.inboundBoundaryStatus(s, boundaryId);
  publishConsumed(s, receipt);
  return receipt;
}

export function* setSessionPrompt(id: string, promptSettings: PromptSettings): HostIoSteps<void> {
  const s = session(id);
  if (!s.done || s.boundary || s.frozen) throw new Error("prompt changes require an idle session");
  if (Object.keys(promptSettings).some((key) => !["customPrompt", "promptMode"].includes(key))) {
    throw new Error("only the custom prompt layer is replaceable");
  }
  const next = { ...s.history, profile: withPromptSettings(s.history.profile, promptSettings) };
  yield* save(next);
  s.history = next;
}
