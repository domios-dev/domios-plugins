import { ioValue, type ChatAttachment, type ChatBackendCloseReceipt, type ChatSessionInfo, type ChatTimelineMarker, type HostIoResult, type HostIoSteps, type NormalizedChatMessage, type ToolEventKind } from "@codeterm/plugin-sdk";
import type { ChatTurn, Endpoint, ImageAttachmentRef, IncomingImageAttachment, NativeToolCall, Profile } from "./types";
import { CompletionStream } from "./stream";
import {
  contextOverflowRejection,
  formatContextOverflowReason,
  headUnits,
  malformedBodyRejection,
  repairJsonBody,
  tailUnits,
} from "./textCut";

/** How much of an error answer's body is read to classify it. */
const REJECTION_BODY_CHARS = 4096;
import { newPartialJsonScan, partialJsonObject, scanPartialJson, type PartialJsonScan } from "./toolwire";
import {
  MAX_HYDRATE_IMAGES_PER_CALL,
  countUncachedImagePaths,
  formatImagePlaceholder,
  hydrateCachedImages,
  isImageAttachment,
  prepareIncomingImages,
  type ImageDataCache,
} from "./images";
import {
  CallLedgerLimitError,
  advanceHydration,
  appendPersistedEvent,
  createHistory,
  forget,
  loadSession,
  observeCommits,
  readTranscriptPage,
  save,
  type History,
  type PendingHydration,
  type PersistedTimelineEvent,
  type TranscriptRecord,
} from "./history";
import { withPromptSettings, type PromptSettings } from "./prompt";
import {
  assertModelChatCapable,
  cachedDiscoveredContextWindow,
  isModelDeclaredOnEndpoint,
  resolveModelVision,
} from "./catalog";
import {
  indexPluginVerbs,
  parseExternalToolRef,
  validateSpecializationContext,
} from "./specializations";
import { assertChatCapableEndpoint } from "./providers";
import { endpointKey } from "./adapters";
import {
  CompactionError,
  ContextWindowError,
  assertContextConfiguration,
  buildTurnContext,
  compactContextNow,
  resolveContextSettings,
  resolveEffectiveContextWindow,
  type ChatBackendCompactReceipt,
} from "./context";
import {
  COMPLETED_USAGE_LIMIT,
  MAX_CONSECUTIVE_TRUNCATIONS,
  TRANSIENT_RETRY_DELAYS_MS,
  TRUNCATED_TEXT_CONTINUE_PROMPT,
  buildSyntheticTruncatedCalls,
  claimAndExecuteTool,
  collectKnownCallIds,
  effectiveOutputLimit,
  finalizeToolOutcome,
  modelServerFailureText,
  prepareModelRequest,
  recordAssistantCompletion,
  recoverLoopHistory,
  refreshSessionContextWindow,
  syncOccupancyContextWindow,
  truncatedReasoningRetryPrompt,
  truncatedToolErrorText,
  transientModelFailure,
  type LoopState,
  type ToolStepOutcome,
} from "./loop";
import * as inbound from "./inbound";

interface Session extends LoopState, inbound.BoundarySession {
  allEndpoints?: Endpoint[];
  imageCache: ImageDataCache;
  /** Resumable older-segment/pin hydration cursor when `openSession` hit its per-call I/O budget. */
  hydration?: PendingHydration;
  /** Lease token + start timestamp while an `advanceSessionHydration` call is suspended at host I/O (serializes concurrent advancers and reclaims abandoned generators). */
  hydratingInFlight?: { token: number; startedAt: number };
  /** Last hydration error logged during `poll` so repeated polls do not spam logs. */
  hydrationPollErrorLogged?: string;
  /** True when > `MAX_HYDRATE_IMAGES_PER_CALL` uncached vision image paths remain to hydrate across calls. */
  imageHydrationNeeded?: boolean;
  /** Image paths already attempted during multi-call vision hydration (prevents re-reading missing files). */
  imageHydrationAttempted: Set<string>;
  rows: NormalizedChatMessage[];
  revisions: number[];
  revision: number;
  done: boolean;
  request?: { job: string; stream: CompletionStream; scope: string; maxOutputTokens: number; startedAt: number; firstTokenAt?: number; row?: number; rowSeq?: number; thinkingRow?: number; provisional?: Record<number, string>; presented?: Record<number, CallPreview>; shown?: StreamShown;
    /** The error answer read so far (status, bounded body) when the server refused the request. */
    rejected?: { status: number; body: string };
    /** Whether this request is the repaired retry of one the server could not parse. */
    repaired?: boolean;
    /** The prompt's estimated size in tokens. */
    promptTokens?: number;
    /** The live status row shown while no output has arrived yet, and when it last re-rendered. */
    wait?: { row: string; at: number } };
  /** Rows older than this transcript ordinal are not in `rows` (restored or trimmed); `historyPage` serves them. */
  pageFloor?: number;
  /** Transcript ordinal of the record behind each persisted row in `rows`, by row id (set as records commit). */
  rowTx: Map<string, number>;
  genTokens?: number;
  genMs?: number;
  calls: NativeToolCall[];
  /** Automatic retries of a model request that failed in transport, since the last response that completed. */
  transientRetries?: number;
  /** When the next of those retries is sent; the turn stays busy until then. */
  retryAt?: number;
  execution?: { job: string; call: NativeToolCall; domios: boolean; live?: string };
  candidate?: { callId: string; resultId: string };
  /**
   * The latest tool result of the round in progress whose outcome is known (its row is not interrupted, so the
   * host can witness it): where the round's inbound boundary opens when no confirmed Domios result claims it.
   */
  roundResult?: { callId: string; resultId: string };
}

/**
 * Live preview state of one streaming tool call. Its arguments only grow, so the JSON scan advances over the new
 * characters alone; the full parse and diff (linear in the arguments) re-run only on a growth or time step.
 */
/** How much of the streamed answer and thinking their rows show, and when they last re-rendered. */
interface StreamShown {
  reasoning: { len: number; at: number };
  content: { len: number; at: number };
}

interface CallPreview {
  len: number;
  scan: PartialJsonScan;
  shownLen: number;
  shownAt: number;
  /** The arguments parsed whole once they close as one JSON object (undefined while still open). */
  complete?: Record<string, unknown>;
  /** Tool name the row shows. */
  name?: string;
  /** Argument length the row's parsed fields were settled from (undefined while the row is streaming). */
  settled?: number;
  /** Title and locations named by the first identifying argument that streamed whole (set once). */
  header?: StreamingHeader;
}

type StreamingHeader = { toolTitle: string; toolDescription?: string; toolLocations?: { path: string }[] };

/** Top-level string arguments that name what a call works on, in preference order: once one has streamed
 *  whole, the streaming row shows its title and locations before the rest of the arguments arrive. */
const IDENTIFYING_ARGS: Record<string, readonly string[]> = {
  shell: ["description", "command"],
  read_file: ["path"],
  edit_file: ["path"],
  write_file: ["path"],
  glob: ["pattern"],
  search: ["text"],
};

/** Row fields a call preview derives from its arguments: set only at stable points, never per growth step. */
const PREVIEW_DERIVED_KEYS = ["toolArgs", "toolInput", "toolKind", "toolTitle", "toolDescription", "toolLocations", "fileDiffs"] as const;

/** Arguments up to this size refresh their preview on every poll. Each refresh hands the host the whole row (it
 *  forwards only the growth as an append, but still serializes and hashes the row), so larger ones refresh... */
const PREVIEW_EVERY_POLL_CHARS = 4096;
/** ...once they grew by this factor (total preview work stays linear in their size)... */
const PREVIEW_GROWTH = 1.125;
/** ...or after this many milliseconds per character (64 KiB of arguments: at least every 2 s). */
const PREVIEW_MS_PER_CHAR = 1 / 32;

/** A request with no output after this long shows a status row: a long prompt can take the server minutes to read
 *  (a cold cache at 300k tokens, or another session holding the server's only slot) before the first token. */
const WAIT_NOTICE_MS = 3000;
/** The status row's elapsed time refreshes at this step (each refresh re-sends the short row in full). */
const WAIT_STEP_MS = 5000;

const sessions = new Map<string, Session>();

interface ChatFileDiffHunk {
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  lines: string[];
}
interface ChatFileDiff {
  path: string;
  kind: "add" | "modify";
  additions: number;
  deletions: number;
  hunks: ChatFileDiffHunk[];
}

function makeEditFileDiff(path: string, pairs: { oldText: string; newText: string }[], isAdd = false): ChatFileDiff | undefined {
  const hunks: ChatFileDiffHunk[] = [];
  let additions = 0;
  let deletions = 0;
  let cursor = 1;
  for (const { oldText, newText } of pairs) {
    const oldLinesArr = oldText ? oldText.split(/\r?\n/) : [];
    const newLinesArr = newText ? newText.split(/\r?\n/) : [];
    if (!oldLinesArr.length && !newLinesArr.length) continue;
    const lines = [
      ...oldLinesArr.map((l) => `-${l}`),
      ...newLinesArr.map((l) => `+${l}`),
    ];
    deletions += oldLinesArr.length;
    additions += newLinesArr.length;
    hunks.push({
      oldStart: oldLinesArr.length ? cursor : 0,
      oldLines: oldLinesArr.length,
      newStart: newLinesArr.length ? cursor : 0,
      newLines: newLinesArr.length,
      lines,
    });
    cursor += Math.max(oldLinesArr.length, newLinesArr.length) + 1;
  }
  if (!hunks.length) return undefined;
  return { path, kind: isAdd ? "add" : "modify", additions, deletions, hunks };
}

function toolPresentation(
  name: string,
  input: unknown,
): {
  toolKind?: ToolEventKind;
  toolTitle?: string;
  toolDescription?: string;
  toolLocations?: { path: string }[];
  fileDiffs?: ChatFileDiff[];
} {
  const obj = input && typeof input === "object" && !Array.isArray(input)
    ? (input as Record<string, unknown>)
    : null;
  if (name === "shell") {
    const desc = typeof obj?.description === "string" && obj.description.trim()
      ? obj.description.trim()
      : typeof obj?.command === "string" && obj.command.trim()
        ? headUnits(obj.command.trim(), 120)
        : undefined;
    return { toolKind: "command", ...(desc ? { toolDescription: desc, toolTitle: desc } : {}) };
  }
  const path = typeof obj?.path === "string" && obj.path.trim() ? obj.path.trim() : undefined;
  if (name === "read_file") {
    const start = typeof obj?.offset === "number" ? obj.offset : undefined;
    const limit = typeof obj?.limit === "number" ? obj.limit : undefined;
    const range = start !== undefined ? `:${start}${limit !== undefined ? `-${start + limit - 1}` : ""}` : "";
    return {
      toolKind: "read",
      ...(path ? { toolTitle: `Read ${path}${range}`, toolLocations: [{ path }] } : {}),
    };
  }
  if (name === "edit_file") {
    const pairs: { oldText: string; newText: string }[] = [];
    if (Array.isArray(obj?.edits) && obj.edits.length > 0) {
      for (const item of obj.edits as Record<string, unknown>[]) {
        if (typeof item?.old === "string" && typeof item?.new === "string") {
          pairs.push({ oldText: item.old, newText: item.new });
        }
      }
    } else if (typeof obj?.old === "string" && typeof obj?.new === "string") {
      pairs.push({ oldText: obj.old, newText: obj.new });
    }
    const diff = path ? makeEditFileDiff(path, pairs, false) : undefined;
    return {
      toolKind: "edit",
      ...(path
        ? {
            toolTitle: `Edited ${path}`,
            toolLocations: [{ path }],
            ...(diff ? { fileDiffs: [diff] } : {}),
          }
        : {}),
    };
  }
  if (name === "write_file") {
    const oldText = typeof obj?.expected === "string" ? obj.expected : "";
    const newText = typeof obj?.content === "string" ? obj.content : "";
    const diff = path ? makeEditFileDiff(path, [{ oldText, newText }], !oldText) : undefined;
    return {
      toolKind: "edit",
      ...(path
        ? {
            toolTitle: `Edited ${path}`,
            toolLocations: [{ path }],
            ...(diff ? { fileDiffs: [diff] } : {}),
          }
        : {}),
    };
  }
  if (name === "glob" || name === "search") {
    const pattern = typeof obj?.pattern === "string" && obj.pattern.trim() ? obj.pattern.trim() : undefined;
    const text = typeof obj?.text === "string" && obj.text.trim() ? obj.text.trim() : undefined;
    const detail = text || pattern;
    return { toolKind: "search", ...(detail ? { toolTitle: detail, toolDescription: detail } : {}) };
  }
  return {};
}

function formatShellDisplayResult(value: unknown, raw: string): string {
  if (!value || typeof value !== "object") return raw;
  const v = value as { stdout?: unknown; stderr?: unknown; error?: unknown };
  if (typeof v.stdout !== "string" && typeof v.stderr !== "string") return raw;
  const parts: string[] = [];
  if (typeof v.stdout === "string" && v.stdout.trim()) parts.push(v.stdout.trimEnd());
  if (typeof v.stderr === "string" && v.stderr.trim()) parts.push(v.stderr.trimEnd());
  if (typeof v.error === "string" && v.error.trim()) parts.push(`error: ${v.error.trim()}`);
  return parts.length ? parts.join("\n") : "";
}

function resolveToolCallStatus(s: Session, toolId: string, status: string): void {
  for (let i = s.rows.length - 1; i >= 0; i--) {
    const entry = s.rows[i];
    if (entry.type === "tool_call" && entry.toolId === toolId) {
      if (entry.toolStatus !== status) {
        entry.toolStatus = status;
        s.revisions[i] = ++s.revision;
      }
      return;
    }
  }
}

const LIVE_OUTPUT_CHARS = 4096;

/** Output a command has produced so far, shown on its running row. Hosts that stream output return it while the
 *  job runs, either whole so far or only what is new since the last poll; both read as one growing text. */
function liveOutput(s: Session, pending: NonNullable<Session["execution"]>, polled: { stdout?: string; stderr?: string }, clear = false): void {
  const chunk = `${polled.stdout ?? ""}${polled.stderr ?? ""}`;
  if (!chunk && !clear) return;
  const before = pending.live ?? "";
  const grown = chunk.startsWith(before) ? chunk : before + chunk;
  pending.live = grown.length > LIVE_OUTPUT_CHARS ? tailUnits(grown, LIVE_OUTPUT_CHARS) : grown;
  if (pending.live === before && !clear) return;
  for (let i = s.rows.length - 1; i >= 0; i--) {
    const entry = s.rows[i];
    if (entry.type === "tool_call" && entry.toolId === pending.call.id) {
      if (clear) delete entry.toolResult;
      else entry.toolResult = pending.live;
      s.revisions[i] = ++s.revision;
      return;
    }
  }
}

const MAX_IN_MEMORY_ROWS = 2000;

/** Records the ordinals of committed transcript records against the rows they show (row ids are source ids). */
function noteCommitted(s: Session, stamps: readonly (readonly [{ tx?: number }, number])[]): void {
  for (const [target, tx] of stamps) {
    const entry = target as Partial<ChatTurn> & Partial<PersistedTimelineEvent>;
    if (entry.role === undefined) {
      if (entry.id !== undefined) s.rowTx.set(entry.id, tx);
      continue;
    }
    if (entry.sourceId !== undefined) s.rowTx.set(entry.sourceId, tx);
    for (const call of entry.toolCalls ?? []) if (call.sourceId !== undefined) s.rowTx.set(call.sourceId, tx);
  }
}

function trimRowsInMemory(s: Session): void {
  if (s.rows.length <= MAX_IN_MEMORY_ROWS) return;
  const drop = s.rows.length - MAX_IN_MEMORY_ROWS;
  let dropped: number | undefined;
  for (let i = 0; i < drop; i++) {
    const tx = s.rowTx.get(s.rows[i].id);
    s.rowTx.delete(s.rows[i].id);
    if (tx !== undefined) dropped = Math.max(dropped ?? 0, tx);
  }
  s.rows.splice(0, drop);
  s.revisions.splice(0, drop);
  if (s.request?.row !== undefined) {
    s.request.row = s.request.row >= drop ? s.request.row - drop : undefined;
  }
  if (s.request?.thinkingRow !== undefined) {
    s.request.thinkingRow = s.request.thinkingRow >= drop ? s.request.thinkingRow - drop : undefined;
  }
  if (dropped === undefined) return;
  // Trimmed rows stay reachable through historyPage: the floor rises to the oldest record still held. A record
  // whose rows were split by the trim is served whole by the page (its rows keep their ids).
  let floor = dropped + 1;
  for (const entry of s.rows) {
    const tx = s.rowTx.get(entry.id);
    if (tx !== undefined) {
      floor = tx > dropped ? tx : dropped + 1;
      break;
    }
  }
  s.pageFloor = Math.max(s.pageFloor ?? 0, floor);
}

function addRow(
  s: Session,
  type: string,
  content: string,
  extra: {
    id?: string;
    seq?: number;
    timestamp?: string;
    toolId?: string;
    replyId?: string;
    toolName?: string;
    toolKind?: ToolEventKind;
    toolTitle?: string;
    toolDescription?: string;
    toolLocations?: { path: string }[];
    fileDiffs?: ChatFileDiff[];
    toolArgs?: string;
    systemSubtype?: string;
    timelineMarker?: ChatTimelineMarker;
    toolInput?: unknown;
    toolResult?: string;
    toolError?: boolean;
    toolExitCode?: number;
    toolStatus?: string;
    toolInterrupted?: boolean;
    attachments?: ChatAttachment[];
  } = {},
): { id: string; seq: number } {
  const seq = extra.seq ?? (s.history.nextRow ?? 0);
  if (extra.seq === undefined) {
    s.history.nextRow = Math.max(s.history.nextRow ?? 0, seq + 1);
  }
  const { seq: _ignoredSeq, ...rest } = extra;
  const id = rest.id ?? `row_${s.history.id}_${seq}`;
  if (s.rows.some((entry) => entry.id === id)) throw new Error("source row identity already exists");
  const timestamp = rest.timestamp ?? new Date(host.unixNowMs()).toISOString();
  s.rows.push({ id, type, content, timestamp, ...rest });
  s.revisions.push(++s.revision);
  trimRowsInMemory(s);
  if (type === "tool_call" || type === "tool_result") host.log("debug", `[rotterdom.projection] ${type}=1`);
  return { id, seq };
}

function row(
  s: Session,
  type: string,
  content: string,
  extra: Parameters<typeof addRow>[3] = {},
): string {
  return addRow(s, type, content, extra).id;
}

function emitCommittedEvents(s: Session, events: PersistedTimelineEvent[]): void {
  for (const event of events) {
    if (s.rows.some((entry) => entry.id === event.id)) continue;
    addRow(s, event.type, event.content, {
      id: event.id,
      seq: event.seq,
      systemSubtype: event.systemSubtype,
      ...(event.timelineMarker ? { timelineMarker: event.timelineMarker } : {}),
    });
  }
}

function emitWarningEvent(s: Session, content: string): void {
  const seq = s.history.nextRow ?? 0;
  s.history.nextRow = seq + 1;
  const event: PersistedTimelineEvent = {
    id: `row_${s.history.id}_${seq}`,
    type: "system",
    content,
    systemSubtype: "warning",
    seq,
  };
  appendPersistedEvent(s.history, event);
  addRow(s, event.type, event.content, {
    id: event.id,
    seq: event.seq,
    systemSubtype: event.systemSubtype,
  });
}

function toRowAttachments(refs?: readonly ImageAttachmentRef[]): ChatAttachment[] | undefined {
  if (!refs?.length) return undefined;
  return refs.map((ref) => ({
    id: ref.id,
    mimeType: ref.mimeType,
    ...(ref.path ? { path: ref.path } : {}),
    ...(ref.url ? { url: ref.url } : {}),
  }));
}

type RowExtra = NonNullable<Parameters<typeof addRow>[3]>;

/**
 * Emits the rows of transcript records in row order (seq, then record order); a turn without a row seq gets
 * the next one above `maxSeq`. `emit` returns the row id it used. Returns the highest seq seen or assigned.
 */
function emitRecordRows(
  records: readonly TranscriptRecord[],
  maxSeqStart: number,
  emit: (type: string, content: string, extra: RowExtra, record: TranscriptRecord, index: number) => string,
): number {
  let maxSeq = maxSeqStart;
  for (const record of records) {
    const seq = record.event ? record.event.seq : record.turn!.rowSeq;
    if (seq !== undefined && seq > maxSeq) maxSeq = seq;
  }
  const items = records.map((record, order) => ({
    record,
    order,
    seq: record.event ? record.event.seq : record.turn!.rowSeq !== undefined ? record.turn!.rowSeq : ++maxSeq,
  }));
  items.sort((a, b) => a.seq - b.seq || a.order - b.order);
  for (const { record, seq } of items) {
    if (record.event) {
      const event = record.event;
      emit(event.type, event.content, {
        id: event.id,
        seq,
        systemSubtype: event.systemSubtype,
        ...(event.timelineMarker ? { timelineMarker: event.timelineMarker } : {}),
      }, record, 0);
      continue;
    }
    const turn = record.turn!;
    if (turn.synthetic) continue;
    const rowAttachments = turn.role === "user" ? toRowAttachments(turn.attachments) : undefined;
    const replyId = emit(turn.role === "tool" ? "tool_result" : turn.role, turn.content, {
      ...(turn.sourceId !== undefined ? { id: turn.sourceId } : {}),
      seq,
      toolId: turn.toolCallId,
      ...(turn.role === "tool" ? { toolResult: turn.content } : {}),
      ...(rowAttachments ? { attachments: rowAttachments } : {}),
    }, record, 0);
    (turn.toolCalls || []).forEach((c, i) => {
      let parsedInput: unknown;
      try {
        parsedInput = JSON.parse(c.arguments);
      } catch {
        parsedInput = undefined;
      }
      emit("tool_call", c.arguments, {
        ...(c.sourceId !== undefined ? { id: c.sourceId } : {}),
        seq,
        toolId: c.id,
        toolName: c.name,
        toolArgs: c.arguments,
        toolInput: parsedInput,
        ...toolPresentation(c.name, parsedInput),
        replyId,
      }, record, i + 1);
    });
  }
  return maxSeq;
}

/**
 * Id of a row whose record has no source id (rows from logs before source ids): its record's ordinal and its
 * place among the record's rows, the same whether the row is restored or paged in.
 */
function stableRowId(sessionId: string, record: TranscriptRecord, index: number, seq: number | undefined): string {
  const tx = (record.turn ?? record.event)!.tx;
  return tx !== undefined ? `${sessionId}-tx${tx}-${index}` : `${sessionId}-s${seq ?? 0}-${index}`;
}

/** When each record was written, for its rows: its own stored time, else the next later one's, else now. */
function recordTimes(records: readonly TranscriptRecord[]): Map<TranscriptRecord, string> {
  const times = new Map<TranscriptRecord, string>();
  let next = host.unixNowMs();
  for (let i = records.length - 1; i >= 0; i--) {
    const at = records[i].at;
    if (at !== undefined && at <= next) next = at;
    times.set(records[i], new Date(next).toISOString());
  }
  return times;
}

/** The reopened session's rows: the newest transcript records, read from the log tail (the UI's first page). */
function restoredRows(s: Session, records: readonly TranscriptRecord[], nextTx?: number): void {
  const seen = new Set<string>();
  const times = recordTimes(records);
  const maxSeq = emitRecordRows(records, (s.history.nextRow ?? 0) - 1, (type, content, extra, record, index) => {
    const id = extra.id ?? stableRowId(s.history.id, record, index, extra.seq);
    if (seen.has(id)) return id;
    seen.add(id);
    row(s, type, content, { ...extra, id, timestamp: times.get(record) });
    const source = record.turn ?? record.event!;
    if (source.tx !== undefined) s.rowTx.set(id, source.tx);
    else if (record.turn) {
      // Not persisted yet (a recovered result): the row id becomes its source id, so it is kept on save.
      if (index === 0) record.turn.sourceId = id;
      else record.turn.toolCalls![index - 1].sourceId = id;
    }
    return id;
  });
  const oldest = records.length ? (records[0].turn ?? records[0].event)!.tx : undefined;
  if (oldest !== undefined) s.pageFloor = oldest;
  else if (nextTx !== undefined && nextTx > 0) s.pageFloor = nextTx;
  s.history.nextRow = Math.max(s.history.nextRow ?? 0, maxSeq + 1);
}

/** A historyPage cursor: the ordinal to page below, bound to the log generation it came from. */
const PAGE_CURSOR = /^([0-9]{1,15})\.([A-Za-z0-9-]{1,64})$/;

/**
 * Older transcript rows, read on demand from the log (host contract `historyPage`): up to `limit` rows strictly
 * older than `cursor` (null: older than the rows `poll` holds), oldest first, never splitting one record's rows.
 * The returned cursor pages further back; null means the transcript starts here. A cursor from another session
 * or log generation, or past the log's end, is refused.
 */
export function* historyPage(
  id: string,
  cursor?: string | null,
  limit?: number,
): HostIoSteps<{ messages: NormalizedChatMessage[]; cursor: string | null }> {
  const s = session(id);
  const max = typeof limit === "number" && Number.isInteger(limit) && limit > 0 ? Math.min(limit, 200) : 50;
  let before: number | undefined;
  let gen: string | undefined;
  if (cursor === null || cursor === undefined) before = s.pageFloor;
  else {
    const parsed = typeof cursor === "string" ? PAGE_CURSOR.exec(cursor) : null;
    if (!parsed) throw new Error("invalid cursor");
    before = Number(parsed[1]);
    gen = parsed[2];
  }
  if (before === undefined || (gen === undefined && before <= 0)) return { messages: [], cursor: null };
  const page = yield* readTranscriptPage(id, before, max, gen);
  const messages: NormalizedChatMessage[] = [];
  const seen = new Set<string>();
  const times = recordTimes(page.records);
  emitRecordRows(page.records, -1, (type, content, extra, record, index) => {
    const { seq, ...rest } = extra;
    const rowId = rest.id ?? stableRowId(s.history.id, record, index, seq);
    if (!seen.has(rowId)) {
      seen.add(rowId);
      messages.push({ ...rest, id: rowId, type, content, timestamp: times.get(record)! } as NormalizedChatMessage);
    }
    return rowId;
  });
  return { messages, cursor: page.cursor === null ? null : `${page.cursor}.${page.gen}` };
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
  allEndpoints?: Endpoint[],
): HostIoSteps<string> {
  if (sessions.has(id)) throw new Error("session already open");
  assertChatCapableEndpoint(endpoint, profile.model);
  assertModelChatCapable(endpoint, profile.model);

  const loaded = resume ? (yield* loadSession(id)) : null;
  const old = loaded?.history ?? null;
  if (resume === true && !old) throw new Error("persisted session not found");
  if (old && (old.profile.id !== profile.id || old.profile.root !== profile.root)) {
    throw new Error("resume profile or root changed");
  }

  const hasFreshSpec = Boolean(profile.specializationId);
  const currentAllowSet = new Set(profile.allow);
  const currentVerifiedVerbs = indexPluginVerbs(profile.pluginVerbs);

  let validatedOldContext: Profile["context"] | undefined;
  if (old && old.profile.context !== undefined) {
    if (typeof old.profile.context === "string") {
      if (old.profile.context.length > 16384) throw new Error("persisted project context exceeds limit");
      validatedOldContext = old.profile.context;
    } else {
      validatedOldContext = { ...validateSpecializationContext(old.profile.context) };
    }
  }

  let restoredSpec: Partial<Profile> = {};
  if (old && old.profile.specializationId && !hasFreshSpec) {
    const narrowedAllow: string[] = [];
    const seen = new Set<string>();
    for (const name of Array.isArray(old.profile.allow) ? old.profile.allow : []) {
      if (seen.has(name)) continue;
      const ext = parseExternalToolRef(name);
      const allowed = ext
        ? ext.kind === "plugin" && currentAllowSet.has(name) && currentVerifiedVerbs.has(name)
        : currentAllowSet.has(name);
      if (allowed) {
        seen.add(name);
        narrowedAllow.push(name);
      }
    }
    const mergedDeny = [
      ...new Set([
        ...profile.deny,
        ...(Array.isArray(old.profile.deny) ? old.profile.deny : []),
      ]),
    ];
    const narrowedPolicy =
      profile.toolPolicy === "exclusive" || old.profile.toolPolicy === "exclusive"
        ? "exclusive"
        : "default";
    const narrowedReadOnly = Boolean(profile.readOnly || old.profile.readOnly);

    restoredSpec = {
      name: old.profile.name,
      summary: old.profile.summary,
      source: old.profile.source,
      revision: old.profile.revision,
      specializationId: old.profile.specializationId,
      ...(old.profile.basePrompt !== undefined ? { basePrompt: old.profile.basePrompt } : {}),
      toolPolicy: narrowedPolicy,
      allow: narrowedAllow,
      deny: mergedDeny,
      ...(narrowedReadOnly ? { readOnly: true } : {}),
      // Never trust persisted pluginVerbs from disk; only host-verified verbs supplied on open apply.
      pluginVerbs: profile.pluginVerbs ? [...profile.pluginVerbs] : undefined,
    };
  }

  const shouldRestoreContext =
    old !== null &&
    !hasFreshSpec &&
    validatedOldContext !== undefined &&
    (Boolean(old.profile.specializationId) || profile.context === undefined);

  const effectiveProfile = withPromptSettings(
    {
      ...profile,
      ...restoredSpec,
      ...(shouldRestoreContext ? { context: validatedOldContext } : {}),
      ...(old && !hasFreshSpec
        ? {
            ...(old.profile.basePrompt !== undefined ? { basePrompt: old.profile.basePrompt } : {}),
            ...(old.profile.customPrompt !== undefined ? { customPrompt: old.profile.customPrompt } : {}),
            ...(old.profile.promptMode !== undefined ? { promptMode: old.profile.promptMode } : {}),
          }
        : {}),
      ownTab,
    },
    promptOverrides,
  );
  const contextWindow = yield* resolveEffectiveContextWindow(effectiveProfile, endpoint, allEndpoints);
  const contextResolvedAtMs = host.unixNowMs();
  const resolved = resolveContextSettings(effectiveProfile, endpoint, contextWindow);
  assertContextConfiguration(resolved);

  const history: History = old || createHistory(id, effectiveProfile);
  history.profile = effectiveProfile;
  if (history.usage) history.usage = history.usage.slice(-COMPLETED_USAGE_LIMIT);
  syncOccupancyContextWindow(history, resolved);

  const s: Session = {
    history,
    allEndpoints,
    imageCache: new Map(),
    hydration: loaded?.hydration,
    imageHydrationAttempted: new Set(),
    rows: [],
    revisions: [],
    revision: 0,
    rowTx: new Map(),
    endpoint,
    contextWindow,
    contextResolvedAtMs,
    deadline: 0,
    tokens: 0,
    rounds: 0,
    consecutiveTruncations: 0,
    unlimitedBudgets: true,
    done: true,
    calls: [],
    onHistoryCommit: (next, events) => {
      s.history = next;
      emitCommittedEvents(s, events);
    },
  };
  if (!s.hydration && countUncachedImagePaths(s.history.turns, s.imageCache) > MAX_HYDRATE_IMAGES_PER_CALL) {
    s.imageHydrationNeeded = true;
  }
  restoredRows(s, loaded?.records ?? [], loaded?.nextTx);
  for (const warning of loaded?.warnings ?? []) emitWarningEvent(s, warning);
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
  // The loaded log becomes the save base; without one, the save adopts or starts the log itself.
  loaded?.adopt();
  observeCommits(id, (stamps) => noteCommitted(s, stamps));
  yield* save(history);
  sessions.set(id, s);
  return id;
}

function* cancel(s: Session): HostIoSteps<void> {
  if (s.request) yield* ioValue<HostIoResult<"fetchStreamClose">>({ op: "fetchStreamClose", job: s.request.job });
  if (s.execution) yield* ioValue<HostIoResult<"execClose">>({ op: "execClose", job: s.execution.job });
  dropRequest(s);
  s.execution = undefined;
  s.calls = [];
}

/** Provisional call rows of a response that never completed did not run: mark them abandoned. */
function abandonProvisional(s: Session, provisional: Record<number, string> | undefined): void {
  for (const rowId of Object.values(provisional ?? {})) {
    const at = s.rows.findIndex((entry) => entry.id === rowId);
    if (at >= 0 && s.rows[at].toolStatus === "running") {
      s.rows[at].toolStatus = "abandoned";
      s.revisions[at] = ++s.revision;
    }
  }
}

function* stop(s: Session, reason: string, systemRow = false): HostIoSteps<void> {
  if (s.request) {
    // Throttled rows still show all the stream received before it ends (cancel, HTTP error, deadline).
    try {
      partial(s, s.request, true);
    } catch (error) {
      host.log("debug", `[rotterdom.stream] final render failed: ${String(error)}`);
    }
  }
  abandonProvisional(s, s.request?.provisional);
  yield* cancel(s);
  recoverLoopHistory(s.history);
  s.boundary = undefined;
  s.candidate = undefined;
  s.roundResult = undefined;
  s.consecutiveTruncations = 0;
  s.transientRetries = 0;
  s.retryAt = undefined;
  if (s.history.inbound) s.history.inbound = { ...s.history.inbound, ready: undefined, continuation: undefined };
  row(s, systemRow ? "system" : "assistant", reason, systemRow ? { systemSubtype: "turn_stop_reason" } : {});
  s.done = true;
  yield* save(s.history);
}

class StreamInterrupted extends Error {
  constructor(
    readonly classification: string,
    message = "Response interrupted",
    /** The host's transport error text: only its kind (refused, reset, timed out) is ever shown. */
    readonly hostError?: string,
    /** Sending the same request again cannot help (the server already refused its repaired text). */
    readonly final = false,
  ) {
    super(message);
  }
}

/**
 * Schedules the next automatic retry of a model request that failed with a transient `cause`, or returns false
 * when the retries are used up or the next one would start past the turn deadline. Only the model request is sent
 * again: it failed before its response completed, so none of its tool calls ran. While it waits the turn stays
 * busy and the owner's Stop ends it at once.
 */
function* scheduleModelRetry(s: Session, cause: string): HostIoSteps<boolean> {
  const attempt = (s.transientRetries ?? 0) + 1;
  const delay = TRANSIENT_RETRY_DELAYS_MS[attempt - 1];
  const now = host.unixNowMs();
  if (delay === undefined || now + delay >= s.deadline) return false;
  const current = s.request;
  if (current) {
    // Throttled rows still show what the failed stream received before the retry starts a new answer.
    try {
      partial(s, current, true);
    } catch (error) {
      host.log("debug", `[rotterdom.stream] final render failed: ${String(error)}`);
    }
    abandonProvisional(s, current.provisional);
    yield* ioValue<HostIoResult<"fetchStreamClose">>({ op: "fetchStreamClose", job: current.job });
    dropRequest(s);
  }
  // The failed request is not a round of the turn: the retry reuses its number and budget.
  s.rounds = Math.max(0, s.rounds - 1);
  s.transientRetries = attempt;
  s.retryAt = now + delay;
  emitWarningEvent(
    s,
    `${modelServerFailureText(s.endpoint.baseUrl, s.history.profile.model, cause)}; retrying ${attempt}/${TRANSIENT_RETRY_DELAYS_MS.length} in ${Math.round(delay / 1000)} s`,
  );
  yield* save(s.history);
  return true;
}

function formatPromptTokens(promptTokens: number | undefined): string {
  if (promptTokens === undefined || !Number.isFinite(promptTokens) || promptTokens <= 0) return "";
  const rounded = Math.round(promptTokens);
  if (rounded <= 0) return "";
  if (rounded < 1000) return ` · prompt ~${rounded} tokens`;
  const tenths = Math.round(rounded / 100);
  const whole = Math.floor(tenths / 10);
  const frac = tenths % 10;
  return ` · prompt ~${frac ? `${whole}.${frac}` : whole}k tokens`;
}

function waitText(waitedMs: number, promptTokens: number | undefined): string {
  const total = Math.max(0, Math.floor(waitedMs / 1000));
  const minutes = Math.floor(total / 60);
  const elapsed = minutes ? `${minutes}m ${String(total % 60).padStart(2, "0")}s` : `${total}s`;
  const size = formatPromptTokens(promptTokens);
  return `Waiting for the model's first token · ${elapsed}${size}`;
}

/**
 * While a request has produced no output, a status row says how long the server has been reading the prompt, so a
 * turn never sits silent for minutes; it refreshes every `WAIT_STEP_MS` and empties once output arrives.
 */
function showWait(s: Session, current: NonNullable<Session["request"]>, now: number): void {
  if (current.firstTokenAt !== undefined) {
    clearWait(s, current);
    return;
  }
  const waited = now - current.startedAt;
  const wait = current.wait;
  if (waited < WAIT_NOTICE_MS || (wait && now - wait.at < WAIT_STEP_MS)) return;
  const text = waitText(waited, current.promptTokens);
  if (!wait) {
    current.wait = { row: addRow(s, "status", text).id, at: now };
    return;
  }
  const at = s.rows.findIndex((entry) => entry.id === wait.row);
  if (at >= 0 && s.rows[at].content !== text) {
    s.rows[at].content = text;
    s.revisions[at] = ++s.revision;
  }
  wait.at = now;
}

/** An empty status row is not rendered, so the wait leaves nothing behind in the chat, live or restored. */
function clearWait(s: Session, current: NonNullable<Session["request"]>): void {
  const wait = current.wait;
  if (!wait) return;
  const at = s.rows.findIndex((entry) => entry.id === wait.row);
  if (at >= 0 && s.rows[at].content) {
    s.rows[at].content = "";
    s.revisions[at] = ++s.revision;
  }
  current.wait = undefined;
}

/** Forgets the in-flight request (its stream is already closed or never opened), settling its wait status. */
function dropRequest(s: Session): void {
  if (s.request) clearWait(s, s.request);
  s.request = undefined;
}

/** Whether a streamed text row (answer or thinking) re-renders now: the same steps as a large tool preview. */
function textDue(shown: { len: number; at: number }, len: number, now: number, final: boolean): boolean {
  if (len === shown.len) return false;
  return (
    final ||
    len <= PREVIEW_EVERY_POLL_CHARS ||
    len >= shown.len * PREVIEW_GROWTH ||
    now - shown.at >= len * PREVIEW_MS_PER_CHAR
  );
}

/** The arguments as one complete JSON object, once the incremental scan sees them closed. */
function closedJsonObject(args: string, scan: PartialJsonScan): Record<string, unknown> | undefined {
  if (scan.inString || scan.closers.length > 0 || !args.trimEnd().endsWith("}")) return undefined;
  try {
    const value: unknown = JSON.parse(args);
    return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Sets a call row's argument-derived fields. A streaming row (`input` null) carries its arguments only in
 * `content`, the field the host extends by append, beside a header fixed by the tool name; a settled one also
 * carries `toolArgs`, the parsed `toolInput` and its presentation, exactly as the finished call row does.
 */
function callPreviewFields(name: string, args: string, input: Record<string, unknown> | undefined | null, header?: StreamingHeader) {
  return input === null
    ? { toolName: name, ...toolPresentation(name, undefined), ...header }
    : { toolName: name, toolArgs: args, ...(input ? { toolInput: input, ...toolPresentation(name, input) } : {}) };
}

/**
 * The header a streaming call can show once one of its identifying arguments has streamed whole: a top-level
 * string is whole when a later key follows it, or when it is the last key and the text is outside any string.
 */
function streamingHeader(name: string, args: string, scan: PartialJsonScan): StreamingHeader | undefined {
  const keys = IDENTIFYING_ARGS[name];
  if (!keys) return undefined;
  const sofar = partialJsonObject(args, scan);
  if (!sofar) return undefined;
  const keysSoFar = Object.keys(sofar);
  const last = keysSoFar[keysSoFar.length - 1];
  for (const key of keys) {
    if (typeof sofar[key] !== "string" || (key === last && scan.inString)) continue;
    const { toolTitle, toolDescription, toolLocations } = toolPresentation(name, { [key]: sofar[key] });
    if (toolTitle !== undefined) return { toolTitle, ...(toolDescription ? { toolDescription } : {}), ...(toolLocations ? { toolLocations } : {}) };
  }
  return undefined;
}

function showCallPreview(entry: NormalizedChatMessage, name: string, args: string, input: Record<string, unknown> | undefined | null, header?: StreamingHeader): void {
  // Rebuilt in the key order `addRow` gives a call row, so the settled row serializes byte for byte as before.
  const row = entry as unknown as Record<string, unknown>;
  const { id, type, timestamp, toolId, ...rest } = row;
  for (const key of [...PREVIEW_DERIVED_KEYS, "toolName", "content"]) delete rest[key];
  for (const key of Object.keys(row)) delete row[key];
  Object.assign(row, { id, type, content: args, timestamp, toolId, ...callPreviewFields(name, args, input, header), ...rest });
}

/**
 * Projects the stream so far onto rows. Rows re-render on every poll while small; larger ones on a growth or time
 * step (a revision bump hands the host the whole row, so per-poll bumps would cost O(L^2) over a long answer), and
 * always on the `final` poll of the response.
 */
function partial(s: Session, current: NonNullable<Session["request"]>, final = false): void {
  if (
    current.firstTokenAt === undefined &&
    (current.stream.reasoning || current.stream.content || current.stream.inflightCalls().length > 0)
  ) {
    current.firstTokenAt = host.unixNowMs();
  }
  const now = host.unixNowMs();
  if (final) clearWait(s, current);
  else showWait(s, current, now);
  const shown = (current.shown ??= { reasoning: { len: 0, at: now }, content: { len: 0, at: now } });
  // The model's reasoning shows as a live thinking row ahead of its answer, growing in place.
  const reasoning = current.stream.reasoning;
  if (reasoning.length !== shown.reasoning.len) {
    if (current.thinkingRow === undefined) {
      if (current.row === undefined && /\S/.test(reasoning)) {
        addRow(s, "thinking", reasoning.trim());
        current.thinkingRow = s.rows.length - 1;
        shown.reasoning = { len: reasoning.length, at: now };
      }
    } else if (textDue(shown.reasoning, reasoning.length, now, final)) {
      const text = reasoning.trim();
      const at = current.thinkingRow;
      if (s.rows[at] && s.rows[at].content !== text) {
        s.rows[at].content = text;
        s.revisions[at] = ++s.revision;
      }
      shown.reasoning = { len: reasoning.length, at: now };
    }
  }
  const content = current.stream.content;
  if (content && current.row === undefined) {
    const meta = addRow(s, "assistant", content);
    current.row = s.rows.length - 1;
    current.rowSeq = meta.seq;
    shown.content = { len: content.length, at: now };
  } else if (current.row !== undefined && textDue(shown.content, content.length, now, final)) {
    if (s.rows[current.row].content !== content) {
      s.rows[current.row].content = content;
      s.revisions[current.row] = ++s.revision;
    }
    shown.content = { len: content.length, at: now };
  }
  // Tool calls show up while the model is still writing their arguments: a provisional row per call that becomes
  // the real call row. While the arguments stream, only the row's `content` grows (the host sends that as an
  // append); `toolArgs`, the parsed input and its title, description and diff are set at stable points only:
  // once the arguments close as one JSON object, and on the response's final render. A poll that brought nothing
  // new for a call costs nothing; a large call grows on a growth or time step, so a stalled stream still catches up.
  for (const part of current.stream.inflightCalls()) {
    const rowId = current.provisional?.[part.index];
    const previews = (current.presented ??= {});
    const preview = (previews[part.index] ??= { len: -1, scan: newPartialJsonScan(), shownLen: 0, shownAt: now });
    if (part.args.length !== preview.len) {
      preview.len = part.args.length;
      scanPartialJson(preview.scan, part.args);
      preview.complete = closedJsonObject(part.args, preview.scan);
    }
    const stable = final || preview.complete !== undefined;
    if (rowId && part.name === preview.name) {
      if (stable && preview.settled === preview.len) continue;
      if (!stable && preview.settled === undefined) {
        if (preview.len === preview.shownLen) continue;
        const due =
          preview.len <= PREVIEW_EVERY_POLL_CHARS ||
          preview.len >= preview.shownLen * PREVIEW_GROWTH ||
          now - preview.shownAt >= preview.len * PREVIEW_MS_PER_CHAR;
        if (!due) continue;
      }
    }
    const at = rowId ? s.rows.findIndex((entry) => entry.id === rowId) : -1;
    if (rowId && at < 0) continue;
    if (preview.name !== part.name) {
      preview.name = part.name;
      preview.header = undefined;
    }
    preview.shownLen = preview.len;
    preview.shownAt = now;
    const input = stable ? (preview.complete ?? partialJsonObject(part.args, preview.scan)) : null;
    preview.settled = stable ? preview.len : undefined;
    if (!stable) preview.header ??= streamingHeader(part.name, part.args, preview.scan);
    if (!rowId) {
      const meta = addRow(s, "tool_call", part.args, {
        toolId: part.id || `rotterdom_pending_${part.index}`,
        ...callPreviewFields(part.name, part.args, input, preview.header),
        toolStatus: "running",
      });
      (current.provisional ??= {})[part.index] = meta.id;
      continue;
    }
    showCallPreview(s.rows[at], part.name, part.args, input, preview.header);
    s.revisions[at] = ++s.revision;
  }
}

/**
 * Starts the next model request. `repair` (the one retry after the server could not parse a request) sends the
 * body with its strings stripped of anything malformed and written in ASCII.
 */
function* startRequest(s: Session, repair = false): HostIoSteps<void> {
  const prepared = yield* prepareModelRequest(s, true);
  const { scope, maxOutputTokens, promptTokens } = prepared;
  const opts = repair ? { ...prepared.opts, body: repairJsonBody(prepared.opts.body) } : prepared.opts;
  const job = yield* ioValue<HostIoResult<"fetchStreamStart">>({ op: "fetchStreamStart", options: opts });
  if (!job.jobId) throw new Error(job.error || "request start failed");
  s.request = {
    job: job.jobId,
    stream: new CompletionStream(scope),
    scope,
    maxOutputTokens,
    promptTokens,
    startedAt: host.unixNowMs(),
    ...(repair ? { repaired: true } : {}),
  };
}

/** Lease past which an in-flight hydration advance whose generator was abandoned mid-yield is reclaimed. */
export const HYDRATION_IN_FLIGHT_LEASE_MS = 60_000;
let hydrationAdvanceToken = 0;

/**
 * Advances resumable context-window / pin / vision-image hydration by at most one bounded step (`<= 96` host I/O
 * continuations). When context hydration completes, merges the full older window + pins ahead of any turns
 * appended since reopen without losing turns or prematurely narrowing `ctx.from`.
 */
function* advanceSessionHydration(s: Session): HostIoSteps<void> {
  const now = host.unixNowMs();
  if (s.hydratingInFlight && now - s.hydratingInFlight.startedAt < HYDRATION_IN_FLIGHT_LEASE_MS) return;
  const token = ++hydrationAdvanceToken;
  s.hydratingInFlight = { token, startedAt: now };
  try {
    const pending = s.hydration;
    if (pending) {
      const id = s.history.id;
      const isCurrent = () =>
        sessions.get(id) === s && s.hydration === pending && s.hydratingInFlight?.token === token;
      const step = yield* advanceHydration(pending, isCurrent);
      if (!step.done || !isCurrent()) return;
      s.hydration = undefined;
      const restored = step.turns ?? [];
      const restoredTxs = new Set(restored.map((t) => t.tx!));
      const existingByTx = new Map<number, ChatTurn>();
      const appendedSinceOpen: ChatTurn[] = [];
      for (const turn of s.history.turns) {
        if (typeof turn.tx === "number" && restoredTxs.has(turn.tx)) existingByTx.set(turn.tx, turn);
        else if (turn.tx === undefined || turn.tx >= pending.initialNextTx) appendedSinceOpen.push(turn);
      }
      const merged = restored.map((turn) => existingByTx.get(turn.tx!) ?? turn);
      s.history.turns = [...merged, ...appendedSinceOpen];
      let nextRow = s.history.nextRow ?? 0;
      for (const turn of merged) if (turn.rowSeq !== undefined && turn.rowSeq >= nextRow) nextRow = turn.rowSeq + 1;
      if (nextRow > (s.history.nextRow ?? 0)) s.history.nextRow = nextRow;
      if (step.warnings?.length) {
        for (const warning of step.warnings) emitWarningEvent(s, warning);
        yield* save(s.history);
      }
      if (countUncachedImagePaths(s.history.turns, s.imageCache, s.imageHydrationAttempted) > MAX_HYDRATE_IMAGES_PER_CALL) {
        s.imageHydrationNeeded = true;
      }
      return;
    }
    if (s.imageHydrationNeeded) {
      const id = s.history.id;
      const vision = yield* resolveModelVision(s.endpoint, s.history.profile.model, s.allEndpoints);
      if (sessions.get(id) !== s || s.hydratingInFlight?.token !== token) return;
      if (!vision) {
        s.imageHydrationNeeded = false;
        return;
      }
      const res = yield* hydrateCachedImages(s.history.turns, true, s.imageCache, s.imageHydrationAttempted);
      if (sessions.get(id) !== s || s.hydratingInFlight?.token !== token) return;
      if (res.remaining === 0) s.imageHydrationNeeded = false;
    }
  } finally {
    if (s.hydratingInFlight?.token === token) s.hydratingInFlight = undefined;
  }
}

export function* compact(id: string, instructions?: string): HostIoSteps<ChatBackendCompactReceipt> {
  const s = session(id);
  if (s.frozen) throw new Error("session has an unresolved inbound boundary");
  if (s.hydration) {
    yield* advanceSessionHydration(s);
    if (s.hydration) throw new Error("session history is still loading; retry compaction once loaded");
  }
  const normalizedInstructions = typeof instructions === "string" && instructions.trim() ? instructions.trim() : undefined;
  if (!s.done || s.boundary) {
    s.forceCompact = normalizedInstructions ? { instructions: normalizedInstructions } : {};
    const currentTokens = s.history.occupancy?.usedTokens;
    return {
      sessionId: id,
      compacted: false,
      ...(typeof currentTokens === "number" && Number.isFinite(currentTokens)
        ? { summaryTokens: Math.max(0, Math.round(currentTokens)) }
        : {}),
    };
  }
  assertChatCapableEndpoint(s.endpoint, s.history.profile.model);
  assertModelChatCapable(s.endpoint, s.history.profile.model);
  yield* refreshSessionContextWindow(s);
  const key = yield* endpointKey(s.endpoint);
  const result = yield* compactContextNow({
    history: s.history,
    endpoint: s.endpoint,
    key,
    contextWindow: s.contextWindow,
    deadline: host.unixNowMs() + s.history.profile.budgets.deadlineMs,
    tokensUsed: s.tokens,
    round: Math.max(1, s.rounds),
    completedUsageLimit: COMPLETED_USAGE_LIMIT,
    unlimitedBudgets: true,
    ...(normalizedInstructions ? { instructions: normalizedInstructions } : {}),
    onHistoryCommit: (next, events) => {
      s.history = next;
      emitCommittedEvents(s, events);
    },
    onTokensSpent: (spent) => {
      s.tokens += spent;
    },
  });
  return {
    sessionId: id,
    compacted: result.compacted,
    ...(Number.isFinite(result.usedTokens) ? { summaryTokens: Math.max(0, Math.round(result.usedTokens)) } : {}),
  };
}

function* prepareUserTurnInput(
  s: Session,
  text: string,
  rawAttachments: readonly IncomingImageAttachment[],
  run: number,
): HostIoSteps<{ turnText: string; turnAttachments?: ImageAttachmentRef[]; noticeText?: string }> {
  const validAttachments = rawAttachments.filter((att) => att && typeof att === "object");
  const nonImagePaths = validAttachments
    .filter((att) => !isImageAttachment(att) && typeof att.path === "string" && att.path.trim())
    .map((att) => att.path!.trim())
    .filter((p) => !text.includes(p));
  const baseText = nonImagePaths.length
    ? (text ? `${text}\n${nonImagePaths.map((p) => `[file: ${p}]`).join("\n")}` : nonImagePaths.map((p) => `[file: ${p}]`).join("\n"))
    : text;

  const imageAttachments = validAttachments.filter((att) => isImageAttachment(att));
  if (imageAttachments.length === 0) {
    return { turnText: baseText };
  }
  const vision = yield* resolveModelVision(s.endpoint, s.history.profile.model, s.allEndpoints);
  const prepared = yield* prepareIncomingImages({
    profile: s.history.profile,
    sessionId: s.history.id,
    run,
    attachments: imageAttachments,
    vision,
    imageCache: s.imageCache,
  });
  if (vision) {
    return {
      turnText: baseText,
      ...(prepared.refs.length ? { turnAttachments: prepared.refs } : {}),
    };
  }
  if (prepared.refs.length > 0) {
    const missingPlaceholders = prepared.refs
      .filter((ref) => !ref.path || !baseText.includes(ref.path))
      .map(formatImagePlaceholder);
    const turnText = missingPlaceholders.length
      ? (baseText ? `${baseText}\n${missingPlaceholders.join("\n")}` : missingPlaceholders.join("\n"))
      : baseText;
    const savedList = prepared.savedPaths.length
      ? prepared.savedPaths.join(", ")
      : prepared.refs.map((r) => r.path || r.id).join(", ");
    return {
      turnText,
      noticeText: `this model cannot see images; saved as ${savedList}`,
    };
  }
  return { turnText: baseText };
}

export function* send(
  id: string,
  textOrInput: string | { text?: string; attachments?: IncomingImageAttachment[] },
  attachmentsArg?: IncomingImageAttachment[],
): HostIoSteps<void> {
  const s = session(id);
  if (!s.done || s.boundary || s.frozen) throw new Error("session is busy");
  const text = typeof textOrInput === "string" ? textOrInput : typeof textOrInput?.text === "string" ? textOrInput.text : "";
  const rawAttachments = Array.isArray(attachmentsArg)
    ? attachmentsArg
    : typeof textOrInput === "object" && textOrInput !== null && Array.isArray(textOrInput.attachments)
      ? textOrInput.attachments
      : [];
  const validAttachments = rawAttachments.filter((att) => att && typeof att === "object");

  if ((!text && validAttachments.length === 0) || text.length > 32768) {
    throw new Error("invalid message size");
  }
  const compactMatch = validAttachments.length === 0 ? /^\/compact(?:\s+([\s\S]+))?$/i.exec(text.trim()) : null;
  if (compactMatch) {
    try {
      const res = yield* compact(id, compactMatch[1]?.trim() || undefined);
      if (!res.compacted) {
        emitWarningEvent(s, "Nothing older to compact yet.");
        yield* save(s.history);
      }
    } catch (e) {
      yield* stop(s, e instanceof Error ? e.message : String(e), true);
    }
    return;
  }

  s.history.run++;
  const { turnText, turnAttachments, noticeText } = yield* prepareUserTurnInput(
    s,
    text,
    rawAttachments,
    s.history.run,
  );

  const rowAttachments = toRowAttachments(turnAttachments);
  const meta = addRow(s, "user", turnText, rowAttachments ? { attachments: rowAttachments } : {});
  s.history.turns.push({
    role: "user",
    content: turnText,
    ...(turnAttachments ? { attachments: turnAttachments } : {}),
    sourceId: meta.id,
    rowSeq: meta.seq,
  });
  if (noticeText) {
    emitWarningEvent(s, noticeText);
  }
  s.deadline = host.unixNowMs() + s.history.profile.budgets.deadlineMs;
  s.candidate = undefined;
  s.roundResult = undefined;
  s.rounds = 0;
  s.tokens = 0;
  s.consecutiveTruncations = 0;
  s.done = false;
  yield* save(s.history);
  // Gate the first model request until resumable history / vision hydration completes.
  if (s.hydration || s.imageHydrationNeeded) return;
  try {
    yield* startRequest(s);
  } catch (e) {
    const isSystemError =
      e instanceof CompactionError || e instanceof ContextWindowError || e instanceof CallLedgerLimitError;
    yield* stop(s, isSystemError || e instanceof Error ? (e as Error).message : String(e), true);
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
  let interrupted = false;
  const finalized = yield* finalizeToolOutcome(s, call, value, {
    domios,
    effectUnconfirmed,
    process,
    onRow: (raw, unconfirmed) => {
      const displayResult = call.name === "shell" ? formatShellDisplayResult(value, raw) : raw;
      const actuallyInterrupted = Boolean(
        effectUnconfirmed ||
        (domios && unconfirmed) ||
        (process && typeof observed.code !== "number"),
      );
      const isError = Boolean(observed.error || actuallyInterrupted || (typeof observed.code === "number" && observed.code !== 0));
      const finalStatus = actuallyInterrupted ? "unknown" : isError ? "failed" : "completed";
      resolveToolCallStatus(s, call.id, finalStatus);
      const meta = addRow(s, "tool_result", displayResult, {
        toolId: call.id,
        toolResult: displayResult,
        ...(typeof observed.code === "number" ? { toolExitCode: observed.code } : {}),
        toolError: isError,
        ...(actuallyInterrupted ? { toolInterrupted: true } : {}),
        toolStatus: finalStatus,
      });
      resultRowId = meta.id;
      interrupted = actuallyInterrupted;
      return meta;
    },
  });
  if (finalized.confirmedNative) s.candidate = { callId: call.id, resultId: resultRowId };
  else if (resultRowId && !interrupted) s.roundResult = { callId: call.id, resultId: resultRowId };
}

function recordRefusedCalls(s: Session, calls: NativeToolCall[], reason: string): void {
  const raw = JSON.stringify({ error: reason });
  for (const call of calls) {
    resolveToolCallStatus(s, call.id, "failed");
    const meta = addRow(s, "tool_result", raw, {
      toolId: call.id,
      toolResult: raw,
      toolError: true,
      toolStatus: "failed",
    });
    s.history.turns.push({ role: "tool", toolCallId: call.id, content: raw, sourceId: meta.id, rowSeq: meta.seq });
  }
}

export function* pump(id: string): HostIoSteps<void> {
  const s = session(id);
  if (s.done || s.frozen) return;
  if (s.boundary) {
    if (host.unixNowMs() >= s.deadline) yield* stop(s, "turn deadline exceeded", true);
    return;
  }
  try {
    if (host.unixNowMs() >= s.deadline) throw new Error("deadline budget exhausted");
    if (s.hydration || s.imageHydrationNeeded) {
      yield* advanceSessionHydration(s);
      if (s.hydration || s.imageHydrationNeeded) return;
    }
    if (s.retryAt !== undefined) {
      if (host.unixNowMs() < s.retryAt) return;
      s.retryAt = undefined;
      yield* startRequest(s);
      return;
    }
    if (s.request) {
      const current = s.request;
      const pollResult = yield* ioValue<HostIoResult<"fetchStreamPoll">>({ op: "fetchStreamPoll", job: current.job });
      if (pollResult.status && (pollResult.status < 200 || pollResult.status >= 300)) {
        // An error answer: its body (bounded, read to its end) only classifies malformed JSON or
        // context overflow; it is never shown or logged (it may quote the prompt).
        const rejected = (current.rejected ??= { status: pollResult.status, body: "" });
        rejected.body = headUnits(rejected.body + (pollResult.chunks ?? []).join(""), REJECTION_BODY_CHARS);
        if (!pollResult.done && !pollResult.error && rejected.body.length < REJECTION_BODY_CHARS) return;
        const malformed = malformedBodyRejection(rejected.status, rejected.body);
        const overflow = malformed ? null : contextOverflowRejection(rejected.status, rejected.body);
        host.log(
          "debug",
          `[rotterdom.stream] http_${rejected.status}${malformed ? " malformed_request" : overflow ? " context_overflow" : ""}`,
        );
        if (malformed && !current.repaired) {
          yield* ioValue<HostIoResult<"fetchStreamClose">>({ op: "fetchStreamClose", job: current.job });
          dropRequest(s);
          abandonProvisional(s, current.provisional);
          emitWarningEvent(
            s,
            `The model server could not parse the request (HTTP ${rejected.status}); retrying once with its text repaired.`,
          );
          yield* startRequest(s, true);
          return;
        }
        throw new StreamInterrupted(
          `http_${rejected.status}`,
          malformed
            ? `The model server could not parse the request (HTTP ${rejected.status}), even after one retry with its text repaired.`
            : overflow
              ? formatContextOverflowReason(overflow)
              : undefined,
          undefined,
          malformed || overflow !== null,
        );
      }
      try {
        for (const chunk of pollResult.chunks || []) current.stream.push(chunk);
      } catch {
        throw new StreamInterrupted("invalid_sse");
      } finally {
        partial(s, current, Boolean(pollResult.done || pollResult.error));
      }
      if (pollResult.error) {
        throw new StreamInterrupted(
          pollResult.error.startsWith("stream failed") ? "body_read_failed" : "transport_failed",
          undefined,
          pollResult.error,
        );
      }
      if (!pollResult.done) return;
      if (!pollResult.status) throw new StreamInterrupted("http_status_unavailable");

      const summary = current.stream.summary();
      if (summary.finish === "length") {
        const truncated = current.stream.truncated();
        if (!truncated) {
          host.log("debug", `[rotterdom.response] parser=refused finish=${summary.finish} calls=${summary.calls}`);
          throw new StreamInterrupted("incomplete_response");
        }
        host.log("debug", `[rotterdom.response] parser=truncated finish=length calls=${truncated.calls.length}`);
        yield* ioValue<HostIoResult<"fetchStreamClose">>({ op: "fetchStreamClose", job: current.job });
        dropRequest(s);
        s.transientRetries = 0;

        try {
          yield* recordAssistantCompletion(s, {
            turn: { role: "assistant", content: truncated.content },
            tokens: truncated.tokens,
            usage: truncated.usage,
          });
        } catch (err) {
          abandonProvisional(s, current.provisional);
          throw err;
        }
        const outTokens = truncated.usage?.output ?? 0;
        const elapsedMs = host.unixNowMs() - (current.firstTokenAt ?? current.startedAt);
        if (outTokens > 0 && elapsedMs >= 20) {
          s.genTokens = (s.genTokens ?? 0) + outTokens;
          s.genMs = (s.genMs ?? 0) + elapsedMs;
        }

        const effectiveLimit = effectiveOutputLimit(current.maxOutputTokens, truncated.usage);
        const attempt = (s.consecutiveTruncations ?? 0) + 1;
        s.consecutiveTruncations = attempt;
        if (attempt > MAX_CONSECUTIVE_TRUNCATIONS) {
          abandonProvisional(s, current.provisional);
          yield* stop(
            s,
            `Response hit the output token limit (${effectiveLimit} tokens) ${attempt} consecutive times (recovery limit: ${MAX_CONSECUTIVE_TRUNCATIONS}); split large edits or outputs into smaller steps.`,
            true,
          );
          return;
        }

        if (truncated.calls.length > 0) {
          const syntheticWithSlot = buildSyntheticTruncatedCalls(
            truncated.calls,
            current.scope,
            collectKnownCallIds(s.history),
          );
          const toolErrorText = truncatedToolErrorText(effectiveLimit);
          const rawToolError = JSON.stringify({ error: toolErrorText });
          if (syntheticWithSlot.length > 0) {
            if (current.row === undefined) {
              const meta = addRow(s, "assistant", truncated.content);
              current.row = s.rows.length - 1;
              current.rowSeq = meta.seq;
            }
            const replyId = s.rows[current.row].id;
            const syntheticCalls = syntheticWithSlot.map((item) => item.call);
            s.history.turns.push({
              role: "assistant",
              content: truncated.content,
              toolCalls: syntheticCalls,
              sourceId: replyId,
              rowSeq: current.rowSeq,
            });
            const provisional = current.provisional ?? {};
            const usedProvisional = new Set<string>();
            for (const item of syntheticWithSlot) {
              const provId = provisional[item.slotIndex];
              const at = provId ? s.rows.findIndex((entry) => entry.id === provId) : -1;
              const fields = {
                toolId: item.call.id,
                toolName: item.call.name,
                toolArgs: item.call.arguments,
                toolInput: {},
                toolStatus: "failed",
                replyId,
              };
              if (at >= 0) {
                Object.assign(s.rows[at], { content: item.call.arguments, ...fields });
                s.revisions[at] = ++s.revision;
                item.call.sourceId = s.rows[at].id;
                usedProvisional.add(provId);
              } else {
                item.call.sourceId = row(s, "tool_call", item.call.arguments, fields);
              }
            }
            for (const rowId of Object.values(provisional)) {
              if (usedProvisional.has(rowId)) continue;
              const at = s.rows.findIndex((entry) => entry.id === rowId);
              if (at >= 0 && s.rows[at].toolStatus === "running") {
                s.rows[at].toolStatus = "abandoned";
                s.revisions[at] = ++s.revision;
              }
            }
            for (const call of syntheticCalls) {
              const meta = addRow(s, "tool_result", rawToolError, {
                toolId: call.id,
                toolResult: rawToolError,
                toolError: true,
                toolStatus: "failed",
              });
              s.history.turns.push({
                role: "tool",
                toolCallId: call.id,
                content: rawToolError,
                sourceId: meta.id,
                rowSeq: meta.seq,
              });
            }
            const callLabel = syntheticCalls.map((c) => c.name).join(", ");
            emitWarningEvent(
              s,
              `Tool call (${callLabel}) hit the output token limit (${effectiveLimit} tokens) and was not executed; continuing automatically (${attempt}/${MAX_CONSECUTIVE_TRUNCATIONS}).`,
            );
          } else {
            abandonProvisional(s, current.provisional);
            if (truncated.content) {
              if (current.row === undefined) {
                const meta = addRow(s, "assistant", truncated.content);
                current.row = s.rows.length - 1;
                current.rowSeq = meta.seq;
              }
              s.history.turns.push({
                role: "assistant",
                content: truncated.content,
                sourceId: s.rows[current.row].id,
                rowSeq: current.rowSeq,
              });
            }
            const seq = s.history.nextRow ?? 0;
            s.history.nextRow = seq + 1;
            s.history.turns.push({
              role: "user",
              content: toolErrorText,
              synthetic: true,
              rowSeq: seq,
            });
            emitWarningEvent(
              s,
              `Tool call hit the output token limit (${effectiveLimit} tokens) and was not executed; continuing automatically (${attempt}/${MAX_CONSECUTIVE_TRUNCATIONS}).`,
            );
          }
        } else if (truncated.content) {
          if (current.row === undefined) {
            const meta = addRow(s, "assistant", truncated.content);
            current.row = s.rows.length - 1;
            current.rowSeq = meta.seq;
          }
          s.history.turns.push({
            role: "assistant",
            content: truncated.content,
            sourceId: s.rows[current.row].id,
            rowSeq: current.rowSeq,
          });
          emitWarningEvent(
            s,
            `Response reached the output token limit (${effectiveLimit} tokens); continuing automatically (${attempt}/${MAX_CONSECUTIVE_TRUNCATIONS}).`,
          );
          const seq = s.history.nextRow ?? 0;
          s.history.nextRow = seq + 1;
          s.history.turns.push({
            role: "user",
            content: TRUNCATED_TEXT_CONTINUE_PROMPT,
            synthetic: true,
            rowSeq: seq,
          });
        } else {
          abandonProvisional(s, current.provisional);
          emitWarningEvent(
            s,
            `Response hit the output token limit (${effectiveLimit} tokens) before visible output; retrying automatically (${attempt}/${MAX_CONSECUTIVE_TRUNCATIONS}).`,
          );
          const seq = s.history.nextRow ?? 0;
          s.history.nextRow = seq + 1;
          s.history.turns.push({
            role: "user",
            content: truncatedReasoningRetryPrompt(effectiveLimit),
            synthetic: true,
            rowSeq: seq,
          });
        }
        yield* save(s.history);
        yield* startRequest(s);
        return;
      }

      let completed: ReturnType<CompletionStream["result"]>;
      try {
        completed = current.stream.result();
      } catch {
        host.log("debug", `[rotterdom.response] parser=refused finish=${summary.finish} calls=${summary.calls}`);
        throw new StreamInterrupted("incomplete_response");
      }
      host.log("debug", `[rotterdom.response] parser=accepted finish=${summary.finish} calls=${summary.calls}`);
      yield* ioValue<HostIoResult<"fetchStreamClose">>({ op: "fetchStreamClose", job: current.job });
      dropRequest(s);
      s.consecutiveTruncations = 0;
      s.transientRetries = 0;

      yield* recordAssistantCompletion(s, completed);
      const outTokens = completed.usage?.output ?? 0;
      const elapsedMs = host.unixNowMs() - (current.firstTokenAt ?? current.startedAt);
      if (outTokens > 0 && elapsedMs >= 20) {
        s.genTokens = (s.genTokens ?? 0) + outTokens;
        s.genMs = (s.genMs ?? 0) + elapsedMs;
      }
      const { turn } = completed;
      if (current.row === undefined) {
        const meta = addRow(s, "assistant", turn.content);
        current.row = s.rows.length - 1;
        current.rowSeq = meta.seq;
      }
      const replyId = s.rows[current.row].id;
      turn.sourceId = replyId;
      turn.rowSeq = current.rowSeq;
      s.history.turns.push(turn);
      s.calls = [...(turn.toolCalls || [])];
      const provisional = current.provisional ?? {};
      const slots = Object.keys(provisional).map(Number).sort((a, b) => a - b);
      const reuse = slots.length === s.calls.length;
      s.calls.forEach((call, index) => {
        const parsedInput = JSON.parse(call.arguments);
        const fields = {
          toolId: call.id,
          toolName: call.name,
          toolArgs: call.arguments,
          toolInput: parsedInput,
          ...toolPresentation(call.name, parsedInput),
          toolStatus: "pending",
          replyId,
        };
        const at = reuse ? s.rows.findIndex((entry) => entry.id === provisional[slots[index]]) : -1;
        if (at >= 0) {
          Object.assign(s.rows[at], { content: call.arguments, ...fields });
          s.revisions[at] = ++s.revision;
          call.sourceId = s.rows[at].id;
        } else {
          call.sourceId = row(s, "tool_call", call.arguments, fields);
        }
      });
      if (!reuse) abandonProvisional(s, provisional);
      yield* save(s.history);
      if (!s.calls.length) {
        if (s.forceCompact) {
          const queued = s.forceCompact;
          s.forceCompact = undefined;
          yield* refreshSessionContextWindow(s);
          const key = yield* endpointKey(s.endpoint);
          yield* compactContextNow({
            history: s.history,
            endpoint: s.endpoint,
            key,
            contextWindow: s.contextWindow,
            deadline: s.deadline,
            tokensUsed: s.tokens,
            round: Math.max(1, s.rounds),
            completedUsageLimit: COMPLETED_USAGE_LIMIT,
            unlimitedBudgets: true,
            ...(queued.instructions ? { instructions: queued.instructions } : {}),
            onHistoryCommit: (next, events) => {
              s.history = next;
              emitCommittedEvents(s, events);
            },
            onTokensSpent: (spent) => {
              s.tokens += spent;
            },
          });
        }
        s.done = true;
        return;
      }
    }

    if (s.execution) {
      const pending = s.execution;
      const polled = yield* ioValue<HostIoResult<"execPoll">>({ op: "execPoll", job: pending.job });
      if (!polled.done) {
        liveOutput(s, pending, polled);
        return;
      }
      yield* ioValue<HostIoResult<"execClose">>({ op: "execClose", job: pending.job });
      s.execution = undefined;
      // The live tail gives way to the real result row, so the finished card never shows the output twice.
      if (pending.live !== undefined) liveOutput(s, { ...pending, live: undefined }, {}, true);
      yield* recordResult(s, pending.call, polled, pending.domios, false, true);
    }

    const call = s.calls.shift();
    if (call) {
      const protectedIds = new Set<string>(s.calls.map((queued) => queued.id));
      let step: ToolStepOutcome;
      try {
        step = yield* claimAndExecuteTool(s, call, protectedIds);
      } catch (error) {
        if (error instanceof CallLedgerLimitError) {
          recordRefusedCalls(s, [call, ...s.calls], error.message);
          s.calls = [];
          yield* stop(s, error.message, true);
          return;
        }
        throw error;
      }
      if (step.kind === "cached") {
        let isError = false;
        try {
          const parsed = JSON.parse(step.raw);
          isError = Boolean(parsed && typeof parsed === "object" && (parsed.error || (typeof parsed.code === "number" && parsed.code !== 0)));
        } catch { /* raw string */ }
        const finalStatus = isError ? "failed" : "completed";
        resolveToolCallStatus(s, call.id, finalStatus);
        const meta = addRow(s, "tool_result", step.raw, {
          toolId: call.id,
          toolResult: step.raw,
          toolError: isError,
          toolStatus: finalStatus,
        });
        s.history.turns.push({ role: "tool", toolCallId: call.id, content: step.raw, sourceId: meta.id, rowSeq: meta.seq });
        s.roundResult = { callId: call.id, resultId: meta.id };
        yield* save(s.history);
      } else if (step.kind === "pending") {
        host.log("debug", "[rotterdom.executor] process_started=1");
        s.execution = { job: step.jobId, call, domios: step.domios };
        // The call is now actually running: the chat shows it live until its result lands.
        resolveToolCallStatus(s, call.id, "running");
      } else {
        yield* recordResult(s, call, step.value, false, step.effectUnconfirmed, false);
      }
      return;
    }

    // Every tool round ends at an inbound boundary before the next model request, so a message sent to the busy
    // tab joins the turn there instead of after it. It opens only once the round's calls have all finished (never
    // mid-stream or mid-tool), on a confirmed Domios result when there is one, else on the round's last result
    // the host can witness. The host consumes queued sends into user turns (the next request sees them) or
    // releases it, and the turn goes on; while it waits the deadline and the owner's Stop still apply.
    const boundaryAt = s.candidate ?? s.roundResult;
    if (!s.execution && boundaryAt && s.history.profile.ownTab) {
      yield* inbound.pauseForResult(s, boundaryAt.callId, boundaryAt.resultId);
      s.candidate = undefined;
      s.roundResult = undefined;
      return;
    }
    if (!s.execution) {
      s.candidate = undefined;
      s.roundResult = undefined;
      yield* startRequest(s);
    }
  } catch (e) {
    if (e instanceof StreamInterrupted) {
      if (e.classification === "invalid_sse") host.log("debug", "[rotterdom.response] parser=error");
      host.log("debug", `[rotterdom.stream] ${e.classification}`);
      const cause = e.final ? null : transientModelFailure(e.classification, e.hostError);
      if (!cause) {
        yield* stop(s, e.message, true);
        return;
      }
      try {
        if (yield* scheduleModelRetry(s, cause)) return;
      } catch (retryError) {
        host.log("debug", `[rotterdom.stream] retry failed: ${String(retryError)}`);
      }
      const tried = s.transientRetries ?? 0;
      yield* stop(
        s,
        `${modelServerFailureText(s.endpoint.baseUrl, s.history.profile.model, cause)}${tried ? `; gave up after ${tried} automatic ${tried === 1 ? "retry" : "retries"}` : ""}.`,
        true,
      );
    } else if (e instanceof CompactionError || e instanceof ContextWindowError || e instanceof CallLedgerLimitError) {
      yield* stop(s, e.message, true);
    } else {
      yield* stop(s, e instanceof Error ? e.message : String(e), true);
    }
  }
}

function pollSync(s: Session, cursor?: string | null) {
  const index = cursor == null ? 0 : Number(cursor);
  if (!Number.isInteger(index) || index < 0 || index > s.revision) throw new Error("invalid cursor");
  return { messages: s.rows.filter((_, i) => s.revisions[i] > index), cursor: String(s.revision), done: s.done };
}

export function poll(
  id: string,
  cursor?: string | null,
): ReturnType<typeof pollSync> | HostIoSteps<ReturnType<typeof pollSync>> {
  const s = session(id);
  if (!s.hydration && !s.imageHydrationNeeded) return pollSync(s, cursor);
  return (function* (): HostIoSteps<ReturnType<typeof pollSync>> {
    try {
      yield* advanceSessionHydration(s);
      s.hydrationPollErrorLogged = undefined;
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      if (s.hydrationPollErrorLogged !== msg) {
        s.hydrationPollErrorLogged = msg;
        try {
          host.log("warn", `[rotterdom.history] background hydration failed during poll: ${msg}`);
        } catch {
          /* logging is best effort */
        }
      }
    }
    return pollSync(s, cursor);
  })();
}

/**
 * The owner's Stop: closes an in-flight model stream or running process, marks the turn stopped and
 * persists it, leaving the session open and idle. A turn whose boundary consume has an unknown durable
 * outcome (frozen) is not rewritten: only `inboundBoundaryStatus` may settle it.
 */
export function* cancelTurn(id: string): HostIoSteps<{ cancelled: boolean }> {
  const s = session(id);
  if (s.frozen) return { cancelled: false };
  if (s.done && !s.execution && !s.request) return { cancelled: false };
  // No row stays live: the killed process's outcome is unknown, queued calls never ran.
  if (s.execution) resolveToolCallStatus(s, s.execution.call.id, "unknown");
  for (const queued of s.calls) resolveToolCallStatus(s, queued.id, "abandoned");
  yield* stop(s, "Turn cancelled by owner.", true);
  return { cancelled: true };
}

export function* close(id: string): HostIoSteps<ChatBackendCloseReceipt> {
  const s = session(id);
  s.hydration = undefined;
  s.hydratingInFlight = undefined;
  s.imageHydrationNeeded = false;
  if (s.frozen) yield* cancel(s);
  else if (!s.done) yield* stop(s, "Turn cancelled; uncertain calls will not replay.");
  sessions.delete(id);
  forget(id);
  return { sessionId: id, processExited: true };
}

function sessionEndpoints(s: Session): readonly Endpoint[] {
  return s.allEndpoints?.length ? s.allEndpoints : [s.endpoint];
}

export function info(id: string): ChatSessionInfo {
  const s = session(id);
  const cached = cachedDiscoveredContextWindow(s.endpoint, s.history.profile.model, s.allEndpoints);
  const effectiveDiscovered = cached !== undefined ? cached : s.contextWindow;
  const resolved = resolveContextSettings(s.history.profile, s.endpoint, effectiveDiscovered);
  const tokensPerSec =
    s.genTokens && s.genMs && s.genMs >= 20 ? s.genTokens / (s.genMs / 1000) : undefined;
  const context = buildTurnContext(s.history.occupancy, resolved, tokensPerSec);
  const endpoints = sessionEndpoints(s);
  const sharedCount = endpoints.filter(
    (e) => e.kind !== "decision_only" && isModelDeclaredOnEndpoint(e, s.history.profile.model),
  ).length;
  const reportedModel = sharedCount > 1
    ? `${s.endpoint.id}/${s.history.profile.model}`
    : s.history.profile.model;
  return {
    model: reportedModel,
    ...(context ? { context } : {}),
  };
}

export function completedUsage(id: string) {
  return (session(id).history.usage ?? []).slice(-COMPLETED_USAGE_LIMIT);
}

export function* setModel(id: string, rawModel: string): HostIoSteps<void> {
  const s = session(id);
  if (!s.done || s.boundary || s.frozen) throw new Error("session is busy");
  const endpoints = sessionEndpoints(s);
  let model = typeof rawModel === "string" ? rawModel.replace(/^rotterdom:/, "") : rawModel;
  let targetEndpoint = s.endpoint;
  if (typeof model === "string") {
    const slash = model.indexOf("/");
    if (slash > 0) {
      const candidateEndpoint = model.slice(0, slash);
      const restModel = model.slice(slash + 1);
      const matched = restModel ? endpoints.find((e) => e.id === candidateEndpoint) : undefined;
      if (matched) {
        targetEndpoint = matched;
        model = restModel;
      }
    }
  }
  if (!isModelDeclaredOnEndpoint(targetEndpoint, model)) {
    const owner = endpoints.find(
      (e) =>
        typeof e.baseUrl === "string" &&
        Array.isArray(e.models) &&
        e.kind !== "decision_only" &&
        isModelDeclaredOnEndpoint(e, model),
    );
    if (owner) targetEndpoint = owner;
  }
  assertChatCapableEndpoint(targetEndpoint, model);
  if (!isModelDeclaredOnEndpoint(targetEndpoint, model)) {
    throw new Error("model is not configured on this endpoint");
  }
  assertModelChatCapable(targetEndpoint, model);
  const nextProfile: Profile = { ...s.history.profile, model, endpoint: targetEndpoint.id };
  const nextWindow = yield* resolveEffectiveContextWindow(nextProfile, targetEndpoint, s.allEndpoints);
  const contextResolvedAtMs = host.unixNowMs();
  const nextResolved = resolveContextSettings(nextProfile, targetEndpoint, nextWindow);
  assertContextConfiguration(nextResolved);

  s.endpoint = targetEndpoint;
  s.history.profile = nextProfile;
  s.contextWindow = nextWindow;
  s.contextResolvedAtMs = contextResolvedAtMs;
  syncOccupancyContextWindow(s.history, nextResolved);
  yield* save(s.history);
}

export function inboundBoundary(id: string) {
  return inbound.inboundBoundary(session(id));
}

/**
 * Shows the user rows of a consumed receipt. A receipt whose user turn is neither shown nor held (persisted
 * without it by a write cut short) reports its outcome as unknown instead of consumed.
 */
function publishConsumed(s: Session, receipt: inbound.BoundaryReceipt): inbound.BoundaryReceipt {
  if (receipt.state !== "consumed") return receipt;
  const pending: ChatTurn[] = [];
  for (const id of receipt.sendIds) {
    if (s.rows.some((entry) => entry.id === id)) continue;
    const turn = s.history.turns.find((t) => t.role === "user" && t.sourceId === id);
    if (!turn) {
      host.log("warn", `[rotterdom.inbound] receipt ${receipt.boundaryId} has no persisted user turn for ${id}`);
      return { ...receipt, state: "unknown" };
    }
    pending.push(turn);
  }
  let minSeq: number | undefined;
  for (const turn of pending) {
    const id = turn.sourceId!;
    if (turn.rowSeq !== undefined) {
      minSeq = minSeq === undefined ? turn.rowSeq : Math.min(minSeq, turn.rowSeq);
    }
    const rowAttachments = toRowAttachments(turn.attachments);
    row(s, "user", turn.content, {
      id,
      ...(turn.rowSeq !== undefined ? { seq: turn.rowSeq } : {}),
      ...(rowAttachments ? { attachments: rowAttachments } : {}),
    });
  }
  if (minSeq !== undefined && s.history.events?.length) {
    const recentEvents = s.history.events.filter((e) => e.seq >= minSeq!);
    if (recentEvents.length) emitCommittedEvents(s, recentEvents);
  }
  return receipt;
}

export function* consumeInboundBoundary(
  id: string,
  request: inbound.ConsumeRequest,
): HostIoSteps<inbound.BoundaryReceipt> {
  const s = session(id);
  const receipt = yield* inbound.consumeInboundBoundary(s, request, function* (claims, startSeq, run) {
    let seq = startSeq;
    const turns: ChatTurn[] = [];
    const events: PersistedTimelineEvent[] = [];
    for (const claim of claims) {
      const prepared = yield* prepareUserTurnInput(s, claim.text, claim.attachments ?? [], run);
      const turnSeq = seq++;
      turns.push({
        role: "user",
        content: prepared.turnText,
        ...(prepared.turnAttachments ? { attachments: prepared.turnAttachments } : {}),
        sourceId: claim.sendId,
        rowSeq: turnSeq,
      });
      if (prepared.noticeText) {
        const noticeSeq = seq++;
        events.push({
          id: `row_${s.history.id}_${noticeSeq}`,
          type: "system",
          content: prepared.noticeText,
          systemSubtype: "warning",
          seq: noticeSeq,
        });
      }
    }
    return { turns, events, nextRowSeq: seq };
  });
  return publishConsumed(s, receipt);
}

export function* inboundBoundaryStatus(id: string, boundaryId: string): HostIoSteps<inbound.BoundaryReceipt> {
  const s = session(id);
  const receipt = yield* inbound.inboundBoundaryStatus(s, boundaryId);
  return publishConsumed(s, receipt);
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
