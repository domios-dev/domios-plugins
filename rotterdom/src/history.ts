import { stateDir } from "../../shared/src/host-paths";
import type { AgentTaskResult, ChatTimelineMarker, HostIoFs, HostIoSteps, UsageTokens } from "@codeterm/plugin-sdk";
import type { ChatTurn, ContextMode, Profile } from "./types";
import type { BoundaryReceipt, InboundState } from "./inbound";
import { canonicalToolArgs, isEffectful } from "./toolspec";
import { wellFormed } from "./textCut";
import {
  buildExternalPluginArgs,
  parseExternalToolRef,
  validateSpecializationContext,
} from "./specializations";

/** Log format: an append-only transcript of segments with per-segment checkpoints (see the persistence notes). */
export const HISTORY_VERSION = 4 as const;
export const LEDGER_RECENT_LIMIT = 64;
export const LEDGER_RECENT_MAX_BYTES = 256 * 1024;
export const CALL_FINGERPRINT_LIMIT = 2048;
export const MAX_PERSISTED_EVENTS = 64;

export interface CallRecord {
  signature: string;
  state: "claimed" | "completed";
  result?: string;
}

export interface CallFingerprint {
  id: string;
  argsDigest: string;
  state: "uncertain" | "settled";
}

export interface LedgerBounds {
  recentLimit?: number;
  recentMaxBytes?: number;
  fingerprintLimit?: number;
}

export interface CompactionState {
  mode: ContextMode;
  epoch: number;
  summary?: string;
  compactedTurnCount: number;
  compactedAt?: number;
  evictedTurnCount?: number;
  evictedAt?: number;
}

export interface ContextOccupancy {
  usedTokens: number;
  windowTokens: number | null;
  compactionThresholdTokens: number | null;
  mode: ContextMode;
  updatedAt: number;
  atTurnCount: number;
  compactionEpoch: number;
  measured: boolean;
  systemPromptTokens?: number;
}

export interface PersistedTimelineEvent {
  id: string;
  type: "system";
  content: string;
  systemSubtype: string;
  timelineMarker?: ChatTimelineMarker;
  seq: number;
  /** Transcript ordinal of this event's record in the session log; set once persisted. */
  tx?: number;
}

export interface CompletedUsage {
  response_id: string;
  timestamp: number;
  model: string;
  tokens: UsageTokens;
}

export interface History {
  version: typeof HISTORY_VERSION;
  id: string;
  profile: Profile;
  turns: ChatTurn[];
  ledger: Record<string, CallRecord>;
  callFingerprints?: CallFingerprint[];
  compaction?: CompactionState;
  occupancy?: ContextOccupancy;
  events?: PersistedTimelineEvent[];
  run: number;
  taskResult?: AgentTaskResult;
  nextRow?: number;
  inbound?: InboundState;
  usage?: CompletedUsage[];
}

export class EffectUnconfirmed extends Error {
  constructor() {
    super("tool effect outcome unconfirmed; never replayed");
  }
}

export class CallLedgerLimitError extends Error {
  /** Without counts: the recent window is full of calls of the response in progress. */
  constructor(uncertain?: number, limit?: number) {
    super(
      uncertain === undefined
        ? "call ledger limit reached; open a fresh session"
        : `call ledger limit reached: ${uncertain} tool effects with an unconfirmed outcome exceed the cap of ${limit}; open a fresh session`,
    );
  }
}

const SHA256_K = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];

function utf8Bytes(text: string): number[] {
  const encoded = unescape(encodeURIComponent(wellFormed(text)));
  const out = new Array<number>(encoded.length);
  for (let i = 0; i < encoded.length; i++) out[i] = encoded.charCodeAt(i);
  return out;
}

function sha256Fallback(text: string): string {
  const bytes = utf8Bytes(text);
  const bitLen = bytes.length * 8;
  bytes.push(0x80);
  while ((bytes.length % 64) !== 56) bytes.push(0);
  const hi = Math.floor(bitLen / 0x100000000);
  const lo = bitLen >>> 0;
  bytes.push((hi >>> 24) & 0xff, (hi >>> 16) & 0xff, (hi >>> 8) & 0xff, hi & 0xff);
  bytes.push((lo >>> 24) & 0xff, (lo >>> 16) & 0xff, (lo >>> 8) & 0xff, lo & 0xff);

  let h0 = 0x6a09e667, h1 = 0xbb67ae85, h2 = 0x3c6ef372, h3 = 0xa54ff53a;
  let h4 = 0x510e527f, h5 = 0x9b05688c, h6 = 0x1f83d9ab, h7 = 0x5be0cd19;
  const w = new Array<number>(64);
  const rotr = (v: number, n: number) => (v >>> n) | (v << (32 - n));

  for (let offset = 0; offset < bytes.length; offset += 64) {
    for (let i = 0; i < 16; i++) {
      const j = offset + i * 4;
      w[i] = ((bytes[j] << 24) | (bytes[j + 1] << 16) | (bytes[j + 2] << 8) | bytes[j + 3]) >>> 0;
    }
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7;
    for (let i = 0; i < 64; i++) {
      const s1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + s1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const s0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (s0 + maj) >>> 0;
      h = g; g = f; f = e; e = (d + temp1) >>> 0;
      d = c; c = b; b = a; a = (temp1 + temp2) >>> 0;
    }
    h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0; h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0; h5 = (h5 + f) >>> 0; h6 = (h6 + g) >>> 0; h7 = (h7 + h) >>> 0;
  }
  return [h0, h1, h2, h3, h4, h5, h6, h7].map((v) => v.toString(16).padStart(8, "0")).join("");
}

export function digestCallSignature(signature: string): string {
  if (typeof host !== "undefined" && typeof host.sha256 === "function") {
    const hash = host.sha256(signature);
    if (typeof hash === "string" && /^[a-f0-9]{64}$/i.test(hash)) return hash.toLowerCase();
  }
  return sha256Fallback(signature);
}

function canonicalValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalValue);
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return Object.fromEntries(
      Object.keys(record).sort().map((key) => [key, canonicalValue(record[key])]),
    );
  }
  return value;
}

export function callSignature(name: string, argumentsText: string, profile?: Profile): string {
  try {
    const parsed: unknown = JSON.parse(argumentsText);
    if (isEffectful(name, profile)) {
      if (parseExternalToolRef(name)?.kind === "plugin") {
        return `${name}:${JSON.stringify(buildExternalPluginArgs(name, parsed))}`;
      }
      return `${name}:${JSON.stringify(canonicalToolArgs(name, parsed, profile?.ownTab?.id))}`;
    }
    return `${name}:${JSON.stringify(canonicalValue(parsed))}`;
  } catch {
    return `${name}:${argumentsText}`;
  }
}

export function createHistory(id: string, profile: Profile, turns: ChatTurn[] = [], run = 0): History {
  return {
    version: HISTORY_VERSION,
    id,
    profile,
    turns,
    ledger: {},
    callFingerprints: [],
    run,
  };
}

function ownRecord<T>(obj: Record<string, T>, key: string): T | undefined {
  return Object.prototype.hasOwnProperty.call(obj, key) ? obj[key] : undefined;
}

const byteLength = utf8Length;

function resolveBounds(bounds?: LedgerBounds): {
  recentLimit: number;
  recentMaxBytes: number;
  fingerprintLimit: number;
} {
  return {
    recentLimit: bounds?.recentLimit ?? LEDGER_RECENT_LIMIT,
    recentMaxBytes: bounds?.recentMaxBytes ?? LEDGER_RECENT_MAX_BYTES,
    fingerprintLimit: bounds?.fingerprintLimit ?? CALL_FINGERPRINT_LIMIT,
  };
}

function selectFoldCandidates(
  ledger: Record<string, CallRecord>,
  neededCount: number,
  recentMaxBytes: number,
  protectedIds?: ReadonlySet<string>,
): string[] {
  const keys = Object.keys(ledger);
  const ordered = keys.filter((k) => !protectedIds?.has(k));

  const toFold: string[] = [];
  const foldedSet = new Set<string>();

  for (const key of ordered) {
    if (toFold.length >= neededCount) break;
    toFold.push(key);
    foldedSet.add(key);
  }

  let remainingBytes = 0;
  for (const key of keys) {
    if (foldedSet.has(key)) continue;
    remainingBytes += byteLength(JSON.stringify(ledger[key])) + byteLength(key) + 4;
  }

  if (remainingBytes > recentMaxBytes) {
    for (const key of ordered) {
      if (foldedSet.has(key)) continue;
      if (remainingBytes <= recentMaxBytes) break;
      remainingBytes -= byteLength(JSON.stringify(ledger[key])) + byteLength(key) + 4;
      toFold.push(key);
      foldedSet.add(key);
    }
  }

  return toFold;
}

export function claim(
  history: History,
  id: string,
  signature: string,
  bounds?: LedgerBounds,
  protectedIds?: ReadonlySet<string>,
): string | null {
  const old = ownRecord(history.ledger, id);
  if (old) {
    if (old.signature !== signature) return JSON.stringify({ error: "call id reused with different arguments" });
    return old.state === "completed" ? old.result! : JSON.stringify({ error: "call outcome unconfirmed; never replayed" });
  }

  const argsDigest = digestCallSignature(signature);
  const fingerprints = history.callFingerprints ?? [];
  const existingFp = fingerprints.find((fp) => fp.id === id);
  if (existingFp) {
    if (existingFp.argsDigest !== argsDigest) {
      return JSON.stringify({ error: "call id reused with different arguments" });
    }
    return existingFp.state === "uncertain"
      ? JSON.stringify({ error: "call outcome unconfirmed; never replayed" })
      : JSON.stringify({ error: "call already settled; never replayed" });
  }

  const toolName = signature.split(":", 1)[0];
  const fullTool = signature.startsWith("plugin:")
    ? signature.split(":", 3).join(":")
    : toolName;
  if (isEffectful(fullTool, history.profile)) {
    const hasUncertainLedger = Object.values(history.ledger).some(
      (record) => record.signature === signature && record.state === "claimed",
    );
    const hasUncertainFingerprint = fingerprints.some(
      (fp) => fp.argsDigest === argsDigest && fp.state === "uncertain",
    );
    if (hasUncertainLedger || hasUncertainFingerprint) {
      return JSON.stringify({ error: "same effect remains unconfirmed; never replayed" });
    }
  }

  const { recentLimit, recentMaxBytes, fingerprintLimit } = resolveBounds(bounds);
  const currentKeys = Object.keys(history.ledger);
  const neededCount = Math.max(0, currentKeys.length - recentLimit + 1);
  const toFold = selectFoldCandidates(history.ledger, neededCount, recentMaxBytes, protectedIds);

  if (currentKeys.length - toFold.length >= recentLimit) {
    throw new CallLedgerLimitError();
  }

  // Everything is decided before anything changes: a refusal leaves the ledger and the fingerprints untouched.
  const folded: CallFingerprint[] = toFold.map((key) => ({
    id: key,
    argsDigest: digestCallSignature(history.ledger[key].signature),
    state: history.ledger[key].state === "completed" ? "settled" : "uncertain",
  }));
  const next = fingerprints.length + folded.length > fingerprintLimit
    ? evictSettledFingerprints([...fingerprints, ...folded], fingerprintLimit)
    : null;

  if (next) history.callFingerprints = next;
  else if (folded.length > 0) (history.callFingerprints ??= []).push(...folded);
  for (const key of toFold) delete history.ledger[key];

  history.ledger[id] = { signature, state: "claimed" };
  return null;
}

/**
 * Makes room in a fingerprint list that grew past `limit` by dropping its oldest `settled` entries; the list is
 * ordered oldest first. An eviction takes a further eighth of the cap at once, so a session at the cap rewrites
 * its persisted fingerprints (one `fpreset`) once per that many folds rather than on every call.
 *
 * Why this keeps "never replay": a settled fingerprint records a call whose result was confirmed. Forgetting it
 * only loses the refusal of that exact call id coming back thousands of calls later; ids are minted by the server
 * or scoped by run and round, a crash recovery answers an unknown id as unconfirmed (`recover` never executes), and
 * the call's transcript turn stays on disk. An `uncertain` fingerprint is never evicted: it is what refuses
 * re-running an effect whose outcome is unknown, under its own id or as the same effect under a new id. When the
 * uncertain ones alone exceed the cap the session refuses new tool calls, as before.
 */
function evictSettledFingerprints(list: CallFingerprint[], limit: number): CallFingerprint[] {
  const overflow = list.length - limit;
  let settled = 0;
  for (const fp of list) if (fp.state === "settled") settled++;
  if (settled < overflow) throw new CallLedgerLimitError(list.length - settled, limit);
  let evict = Math.min(settled, overflow + Math.floor(limit / 8));
  return list.filter((fp) => !(fp.state === "settled" && evict-- > 0));
}

export function complete(history: History, id: string, result: string, unconfirmed = false): void {
  const existing = ownRecord(history.ledger, id);
  if (existing) {
    history.ledger[id] = { ...existing, state: unconfirmed ? "claimed" : "completed", result };
    return;
  }
  const fp = history.callFingerprints?.find((entry) => entry.id === id);
  if (fp) {
    fp.state = unconfirmed ? "uncertain" : "settled";
    return;
  }
  history.ledger[id] = { signature: "", state: unconfirmed ? "claimed" : "completed", result };
}

export function appendPersistedEvent(history: History, event: PersistedTimelineEvent): void {
  const events = (history.events ??= []);
  events.push(event);
  if (events.length > MAX_PERSISTED_EVENTS) {
    history.events = events.slice(-MAX_PERSISTED_EVENTS);
  }
}

export function recover(history: History): void {
  const answered = new Set(history.turns.filter((t) => t.role === "tool").map((t) => t.toolCallId));
  const fingerprints = history.callFingerprints ?? [];
  let nextSeq = history.nextRow ?? 0;
  for (const turn of history.turns) {
    if (turn.rowSeq !== undefined && turn.rowSeq >= nextSeq) nextSeq = turn.rowSeq + 1;
  }
  for (const event of history.events ?? []) {
    if (event.seq >= nextSeq) nextSeq = event.seq + 1;
  }
  let appended = false;
  for (const turn of [...history.turns]) {
    for (const call of turn.toolCalls || []) {
      if (answered.has(call.id)) continue;
      const result = ownRecord(history.ledger, call.id);
      if (result) {
        history.turns.push({
          role: "tool",
          toolCallId: call.id,
          content: result.state === "completed" ? result.result! : JSON.stringify({ error: "call outcome unconfirmed; never replayed" }),
          rowSeq: nextSeq++,
        });
      } else {
        const fp = fingerprints.find((entry) => entry.id === call.id);
        history.turns.push({
          role: "tool",
          toolCallId: call.id,
          content: fp?.state === "settled"
            ? JSON.stringify({ error: "call already settled; never replayed" })
            : JSON.stringify({ error: "call outcome unconfirmed; never replayed" }),
          rowSeq: nextSeq++,
        });
      }
      answered.add(call.id);
      appended = true;
    }
  }
  if (appended) history.nextRow = Math.max(history.nextRow ?? 0, nextSeq);
}

/** Returns the session base path; transcript segment n is `<base>.t<n>.jsonl`, its checkpoint `<base>.t<n>.ckpt.json`. */
function* basePath(id: string, create = true): HostIoSteps<string> {
  if (!/^[A-Za-z0-9_-]{1,120}$/.test(id)) throw new Error("invalid session id");
  const manifest = host.manifestJson();
  const pluginId: unknown = manifest ? JSON.parse(manifest).id : null;
  if (typeof pluginId !== "string") throw new Error("Host plugin identity is unavailable");
  const dir = stateDir(host.dataDir(), pluginId);
  if (!dir || (create && !(yield* host.io.fs.makeDirs(dir)))) throw new Error("history directory unavailable");
  return `${dir}/session-${id}`;
}

function segmentPath(base: string, seg: number): string {
  return `${base}.t${seg}.jsonl`;
}

function checkpointPath(base: string, seg: number): string {
  return `${base}.t${seg}.ckpt.json`;
}

/** The pre-0.2.10 log (version 3): segment 0 is `<base>.jsonl`, later segments `<base>.<n>.jsonl`. */
function legacySegmentPath(base: string, seg: number): string {
  return seg === 0 ? `${base}.jsonl` : `${base}.${seg}.jsonl`;
}

/** A live session never holds more than the cap (`claim` evicts settled fingerprints first), so a longer list is corrupt. */
function validateFingerprints(raw: unknown): void {
  if (raw === undefined) return;
  if (!Array.isArray(raw) || raw.length > CALL_FINGERPRINT_LIMIT) {
    throw new Error("invalid persisted call fingerprints");
  }
  const seen = new Set<string>();
  for (const item of raw) {
    if (
      !item ||
      typeof item !== "object" ||
      typeof (item as CallFingerprint).id !== "string" ||
      !(item as CallFingerprint).id ||
      typeof (item as CallFingerprint).argsDigest !== "string" ||
      !(item as CallFingerprint).argsDigest ||
      ((item as CallFingerprint).state !== "uncertain" && (item as CallFingerprint).state !== "settled") ||
      seen.has((item as CallFingerprint).id)
    ) {
      throw new Error("invalid persisted call fingerprints");
    }
    seen.add((item as CallFingerprint).id);
  }
}

/*
 * Session history is an append-only JSONL transcript in segment files, plus one small checkpoint per segment:
 *
 *   `<base>.t<n>.jsonl`      segment n: a header line, then records; once rotated it is never written again
 *   `<base>.t<n>.ckpt.json`  the bounded session state at the start of segment n (n >= 1): no turns, ever
 *
 * Records (one JSON object per line):
 *
 *   header     {t,v,id,gen,seg,tx,ckpt?}  first line; `tx` is the transcript ordinal at the segment start
 *   profile    {t,profile}                the session profile (when it changes)
 *   state      {t,run?,nextRow?,occupancy?,taskResult?,inbound?,unset?}
 *   compaction {t,compaction|null}        compaction state and the latest summary
 *   ctx        {t,pin,from}               the model context: turns with tx in `pin` or tx >= `from`
 *   turn       {t,tx,turn}                one transcript turn
 *   event      {t,tx,event}               one timeline event row
 *   meter      {t,tx,meter}               the status line later attached to turn `tx`
 *   usage      {t,usage}                  one completed usage record
 *   ledger     {t,id,rec|del}             call-ledger claim / completion / fold
 *   fp         {t,fp}, fpreset {t}        call fingerprint insert or state change; reset
 *
 * The transcript keeps every turn and event: compaction and trimming change only the in-memory model context and
 * move the persisted `ctx` window, never the stored records. A save appends only its delta lines (host
 * `appendFile`; a host without it rewrites just the tail segment, capped lower). Past the segment cap a save
 * writes the checkpoint of the state so far and opens the next segment, so the total log is unbounded while
 * a load reads the tail segment, its checkpoint and only the segments that hold the context window and the
 * first page of rows. Reads go through ranged chunks (`readFileRange`) or the tail window, with no size
 * ceiling and no throw: a corrupt line is skipped and logged. `gen` names one log instance: a fresh session
 * starts a new generation and stale segments of an older one stop matching.
 */

const STATE_KEYS = ["run", "nextRow", "occupancy", "taskResult", "inbound"] as const;
type StateKey = (typeof STATE_KEYS)[number];

export const LEGACY_HISTORY_VERSION = 3;
/** Rotation threshold of one segment; the log as a whole has no size limit. */
export const HISTORY_SEGMENT_BYTES = 256 * 1024;
/** On a host without `appendFile` every save rewrites the tail segment: a smaller cap bounds that rewrite. */
export const HISTORY_REWRITE_SEGMENT_BYTES = 128 * 1024;

function segmentCap(): number {
  return canAppend() ? HISTORY_SEGMENT_BYTES : HISTORY_REWRITE_SEGMENT_BYTES;
}
/** Model-context turns restored on load are read back from the log tail up to this many bytes. */
export const HISTORY_CONTEXT_LOAD_BYTES = 4 * 1024 * 1024;
/** Rows restored into a reopened session: the UI's first page, read from the tail. */
export const HISTORY_FIRST_PAGE_ROWS = 300;
/**
 * Maximum host I/O continuations a single history load (`loadSession` / `peek` / `resync`) or page read
 * (`readTranscriptPage`) may spend. The host caps one plugin call at 256 continuations; staying well below
 * half leaves room for profile revisions, context-window discovery, and the post-open save.
 */
export const HISTORY_LOAD_IO_BUDGET = 96;
export const HISTORY_PAGE_IO_BUDGET = 96;
/** Steps kept aside inside `readLog` for locating/reading pinned turns older than the loaded tail. */
const PIN_IO_RESERVE = 20;
/** Maximum checkpoint-scan segments walked backward if the tail checkpoint is missing or invalid. */
const MAX_CKPT_SCAN_SEGMENTS = 16;
/** Maximum segments created in one `startLog` migration write so it stays well below 256 continuations. */
const MAX_START_LOG_SEGMENTS = 32;
/** Maximum gap-recovery restarts in `locateLog` so missing segments never loop unboundedly. */
const MAX_LOCATE_GAP_RESTARTS = 2;
const READ_CHUNK_BYTES = 1024 * 1024;
const TAIL_READ_LIMIT = 4 * 1024 * 1024;
const HEAD_READ_LIMIT = 1024 * 1024;
const HEADER_PROBE_BYTES = 4096;
const PERSISTED_USAGE_LIMIT = 1024;

/** Raised when a history operation exhausts its host I/O continuation budget and must fail closed or resume. */
export class HistoryIoBudgetError extends Error {
  constructor(
    readonly stage: string,
    readonly limit: number,
    readonly used: number,
  ) {
    super(`history ${stage} exceeded the ${limit}-step host I/O budget (${used} steps used); retry the operation`);
    this.name = "HistoryIoBudgetError";
  }
}

/** Enforces a hard ceiling on host I/O continuations for a single history operation (refuses steps past `limit`). */
class IoBudget {
  used = 0;
  constructor(readonly limit: number, private stage = "load") {}
  setStage(stage: string): void {
    this.stage = stage;
  }
  left(): number {
    return Math.max(0, this.limit - this.used);
  }
  *run<T>(steps: HostIoSteps<T>): HostIoSteps<T> {
    let next = steps.next();
    while (!next.done) {
      if (this.used >= this.limit) {
        throw new HistoryIoBudgetError(this.stage, this.limit, this.used);
      }
      this.used++;
      let reply: unknown;
      try {
        reply = yield next.value;
      } catch (error) {
        next = steps.throw(error);
        continue;
      }
      next = steps.next(reply);
    }
    return next.value;
  }
}

function* io<T>(budget: IoBudget | undefined, steps: HostIoSteps<T>): HostIoSteps<T> {
  return budget ? yield* budget.run(steps) : yield* steps;
}

interface FingerprintSnapshot {
  id: string;
  argsDigest: string;
  state: CallFingerprint["state"];
}

interface ContextWindowSpec {
  pin: number[];
  from: number;
}

/** What the log on disk replays to, held by reference so a save can find its delta without serializing history. */
interface PersistedState {
  profileRef?: Profile;
  profileJson?: string;
  run?: number;
  nextRow?: number;
  occupancyJson?: string;
  taskResultRef?: AgentTaskResult;
  taskResultJson?: string;
  compactionRef?: CompactionState;
  compactionJson?: string;
  inbound?: InboundState;
  inboundFields?: Map<string, unknown>;
  inboundReadyJson?: string;
  inboundContJson?: string;
  inboundReceipts?: Map<string, BoundaryReceipt>;
  inboundClaims?: Map<string, { hash: string; boundaryId: string }>;
  ctx: ContextWindowSpec;
  /** The persisted context turns held in memory, by transcript ordinal. */
  ctxTurns: Map<number, ChatTurn>;
  /** Every persisted context turn is in `ctxTurns` (false after a byte-budget cut or while still hydrating). */
  complete: boolean;
  /** True while older context segments or pins are still loading across calls; `nextContext` never narrows `ctx`. */
  hydrating?: boolean;
  /** Persisted context turns with `ctx.from <= tx < loadedFrom` were not loaded. */
  loadedFrom: number;
  usage: CompletedUsage[];
  events: PersistedTimelineEvent[];
  ledger: Map<string, CallRecord>;
  fps: FingerprintSnapshot[];
  nextTx: number;
}

interface SegmentHeader {
  v: number;
  id: string;
  gen: string;
  seg: number;
  tx: number;
  ckpt?: boolean;
}

/** One row-bearing transcript record; its object carries the record's `tx`. */
export interface TranscriptRecord {
  turn?: ChatTurn;
  event?: PersistedTimelineEvent;
  /** When the record was written (ms since epoch), if the log stored it. */
  at?: number;
}

interface LogCursor {
  base: string;
  gen: string;
  seg: number;
  segBytes: number;
  /** Text of the tail segment, kept only when the host has no appendFile and a save rewrites the tail. */
  tail?: string;
  /** The next save opens a new segment (the tail may end in a torn line or could not be read whole). */
  rotate?: boolean;
  /** A write failed and the tail on disk is unknown: the next save re-reads the log first. */
  broken?: boolean;
  headers: Map<number, SegmentHeader>;
  diskSegSizes?: Map<number, number>;
  page?: { seg: number; records: TranscriptRecord[] };
  state: PersistedState;
}

/** A transcript object and the ordinal a save gave it. */
type Stamp = [{ tx?: number }, number];

/** The live log cursor of each session; only a save or an explicit adopt() replaces it. */
const cursors = new Map<string, LogCursor>();
/** Sessions with a save in progress: saves of one session never interleave (every host step yields the VM). */
const saving = new Map<string, { token: number; startedAt: number }>();
let saveTokenSeq = 0;
/** Lease past which an in-flight save whose generator was abandoned mid-yield is reclaimed (strictly above SAVE_WAIT_MS). */
export const SAVE_IN_FLIGHT_LEASE_MS = 120_000;
/** Write attempts per session, so a load that raced a write is never adopted. */
const writeCounts = new Map<string, number>();
/** Ordinals of a delta whose write reported failure; its bytes may still have landed. */
const unconfirmed = new Map<string, Stamp[]>();
/** Per-session observers of committed records (the harness maps row ids to ordinals). */
const commitObservers = new Map<string, (stamps: readonly Stamp[]) => void>();
let generation = 0;
/** How long a save waits for another save of the same session before failing closed. */
const SAVE_WAIT_MS = 60_000;
/** Ends the wait on a host whose clock does not advance; the time bound ends it everywhere else. */
const SAVE_WAIT_MAX_STEPS = 1 << 20;
/** Checkpoints kept behind the tail segment; older ones are removed (segments are never removed). */
const CHECKPOINTS_KEPT = 4;
/** Segments probed past an apparent end of the log, so a missing or unreadable one does not hide later ones. */
const LOCATE_GAP_PROBES = 8;

/** Calls `observer` with every committed record of session `id` (its object and ordinal); null unregisters. */
export function observeCommits(id: string, observer: ((stamps: readonly Stamp[]) => void) | null): void {
  if (observer) commitObservers.set(id, observer);
  else commitObservers.delete(id);
}

function bumpWrites(id: string): void {
  writeCounts.set(id, (writeCounts.get(id) ?? 0) + 1);
}

function isSaving(id: string): boolean {
  const entry = saving.get(id);
  if (!entry) return false;
  if (host.unixNowMs() - entry.startedAt < SAVE_IN_FLIGHT_LEASE_MS) return true;
  // Abandoned save generator never ran finally: reclaim the lease and mark the cursor broken so the next save resyncs.
  saving.delete(id);
  const cursor = cursors.get(id);
  if (cursor) cursor.broken = true;
  return false;
}

function* awaitSaves(id: string, base: string): HostIoSteps<void> {
  if (!isSaving(id)) return;
  // Bounded by time, not steps: a slow write of the save in flight is no reason to fail this one.
  const until = host.unixNowMs() + SAVE_WAIT_MS;
  for (let step = 0; isSaving(id); step++) {
    if (host.unixNowMs() >= until || step >= SAVE_WAIT_MAX_STEPS) throw new Error("history persistence busy; execution stopped");
    // Any host step lets the save in flight progress.
    yield* logFs().fileExists(segmentPath(base, 0));
  }
}

/** Reads of a log file that exists but reads as nothing (a lock held by an antivirus scan or a sandbox). */
const UNREADABLE_ATTEMPTS = 3;
/** Host time those reads are spread over before the load or save fails closed. */
const UNREADABLE_WINDOW_MS = 2_000;
/** Host steps between two reads at most: bounded well below the host's 256-continuation ceiling. */
const UNREADABLE_GAP_MAX_STEPS = 24;

/** A file that still exists but could not be read: the load or save stops rather than taking it for absent. */
function unreadable(path: string, attempts: number, elapsed: number): Error {
  const elapsedMs = Math.round(elapsed);
  const name = path.slice(Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) + 1);
  logWarning(`${path} exists but could not be read (${attempts} attempts over ${elapsedMs} ms)`);
  return new Error(
    `history unreadable: ${name} exists but could not be read (${attempts} attempts over ${elapsedMs} ms; another process, ` +
      `such as an antivirus scan, may be holding it). Nothing was written; retry once the file is readable; execution stopped`,
  );
}

/**
 * `read()` of a log file, which returns null when it gets nothing. Null passes for "absent" only when the file
 * does not exist; an existing file is read again, spread over a short window of host time (a plugin cannot sleep:
 * cheap host steps pass the time), and throws `history unreadable` if it still cannot be read.
 */
function* readExisting<T>(path: string, read: () => HostIoSteps<T | null>, budget?: IoBudget): HostIoSteps<T | null> {
  const started = host.unixNowMs();
  for (let attempt = 1; ; attempt++) {
    const value = yield* read();
    if (value !== null) return value;
    if (!(yield* io(budget, logFs().fileExists(path)))) return null;
    const elapsed = host.unixNowMs() - started;
    if (attempt >= UNREADABLE_ATTEMPTS || elapsed >= UNREADABLE_WINDOW_MS) throw unreadable(path, attempt, elapsed);
    const next = started + (attempt * UNREADABLE_WINDOW_MS) / UNREADABLE_ATTEMPTS;
    for (let step = 0; step < UNREADABLE_GAP_MAX_STEPS && host.unixNowMs() < next; step++) {
      // Reserve steps for the next retry read + fileExists check; never spin past the budget.
      if (budget && budget.left() <= 2) throw new HistoryIoBudgetError("read", budget.limit, budget.used);
      if (!(yield* io(budget, logFs().fileExists(path)))) break;
    }
  }
}

interface FileRange {
  text: string;
  offset: number;
  bytes: number;
  size: number;
  eof: boolean;
}

/** Host fs with the optional primitives of the host contract (appendFile, readFileRange, fileSize). */
type LogFs = HostIoFs & {
  appendFile?: (path: string, contents: string) => HostIoSteps<boolean>;
  readFileRange?: (path: string, offset: number, maxBytes: number) => HostIoSteps<FileRange | null>;
  fileSize?: (path: string) => HostIoSteps<number | null>;
};

function logFs(): LogFs {
  return host.io.fs as LogFs;
}

function canAppend(): boolean {
  return typeof logFs().appendFile === "function";
}

function utf8Length(text: string): number {
  let n = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c <= 0xdbff && i + 1 < text.length) {
      const d = text.charCodeAt(i + 1);
      if (d >= 0xdc00 && d <= 0xdfff) {
        n += 4;
        i++;
      } else n += 3;
    } else n += 3;
  }
  return n;
}

function logWarning(message: string): void {
  try {
    host.log("warn", `[rotterdom.history] ${message}`);
  } catch {
    /* logging is best effort */
  }
}

function emptyState(): PersistedState {
  return {
    ctx: { pin: [], from: 0 },
    ctxTurns: new Map(),
    complete: true,
    loadedFrom: 0,
    usage: [],
    events: [],
    ledger: new Map(),
    fps: [],
    nextTx: 0,
  };
}

function line(record: Record<string, unknown>): string {
  return `${JSON.stringify(record)}\n`;
}

function headerLine(id: string, gen: string, seg: number, tx: number, ckpt = false): string {
  return line({ t: "header", v: HISTORY_VERSION, id, gen, seg, tx, ...(ckpt ? { ckpt: true } : {}) });
}

/** A turn or event as stored: the record carries its ordinal, the object never a stale one. */
function recordJson(value: { tx?: number }): string {
  return JSON.stringify(value.tx === undefined ? value : { ...value, tx: undefined });
}

function snapshotInbound(inbound: InboundState | undefined): {
  inboundReadyJson?: string;
  inboundContJson?: string;
  inboundReceipts?: Map<string, BoundaryReceipt>;
  inboundClaims?: Map<string, { hash: string; boundaryId: string }>;
} {
  if (!inbound) return {};
  const receipts = new Map<string, BoundaryReceipt>();
  for (const key of Object.keys(inbound.receipts ?? {})) receipts.set(key, inbound.receipts[key]);
  const claims = new Map<string, { hash: string; boundaryId: string }>();
  for (const key of Object.keys(inbound.claims ?? {})) claims.set(key, inbound.claims[key]);
  return {
    inboundReadyJson: JSON.stringify(inbound.ready),
    inboundContJson: JSON.stringify(inbound.continuation),
    inboundReceipts: receipts,
    inboundClaims: claims,
  };
}

/** Emits only changed inbound fields/entries instead of re-serializing the entire claims+receipts maps on every round. */
function diffInbound(
  prev: PersistedState,
  cur: InboundState,
  out: string[],
): ReturnType<typeof snapshotInbound> {
  const patch: Record<string, unknown> = { t: "inbound" };
  let changed = false;
  const readyJson = JSON.stringify(cur.ready);
  if (readyJson !== prev.inboundReadyJson) {
    patch.ready = cur.ready ?? null;
    changed = true;
  }
  const contJson = JSON.stringify(cur.continuation);
  if (contJson !== prev.inboundContJson) {
    patch.continuation = cur.continuation ?? null;
    changed = true;
  }
  const prevReceipts = prev.inboundReceipts ?? new Map<string, BoundaryReceipt>();
  const nextReceipts = new Map<string, BoundaryReceipt>();
  const rSet: Record<string, BoundaryReceipt> = {};
  let hasRSet = false;
  for (const key of Object.keys(cur.receipts ?? {})) {
    const rec = cur.receipts[key];
    nextReceipts.set(key, rec);
    if (prevReceipts.get(key) !== rec) {
      setOwn(rSet, key, rec);
      hasRSet = true;
    }
  }
  const rDel: string[] = [];
  for (const key of prevReceipts.keys()) {
    if (!nextReceipts.has(key)) rDel.push(key);
  }
  if (hasRSet) {
    patch.rSet = rSet;
    changed = true;
  }
  if (rDel.length) {
    patch.rDel = rDel;
    changed = true;
  }
  const prevClaims = prev.inboundClaims ?? new Map<string, { hash: string; boundaryId: string }>();
  const nextClaims = new Map<string, { hash: string; boundaryId: string }>();
  const cSet: Record<string, { hash: string; boundaryId: string }> = {};
  let hasCSet = false;
  for (const key of Object.keys(cur.claims ?? {})) {
    const entry = cur.claims[key];
    nextClaims.set(key, entry);
    if (prevClaims.get(key) !== entry) {
      setOwn(cSet, key, entry);
      hasCSet = true;
    }
  }
  const cDel: string[] = [];
  for (const key of prevClaims.keys()) {
    if (!nextClaims.has(key)) cDel.push(key);
  }
  if (hasCSet) {
    patch.cSet = cSet;
    changed = true;
  }
  if (cDel.length) {
    patch.cDel = cDel;
    changed = true;
  }
  if (changed) out.push(line(patch));
  return {
    inboundReadyJson: readyJson,
    inboundContJson: contJson,
    inboundReceipts: nextReceipts,
    inboundClaims: nextClaims,
  };
}

function shallowFields(value: object | undefined): Map<string, unknown> | undefined {
  if (!value) return undefined;
  const record = value as Record<string, unknown>;
  return new Map(Object.keys(record).map((key) => [key, record[key]]));
}

function sameShallow(value: object | undefined, ref: object | undefined, fields: Map<string, unknown> | undefined): boolean {
  if (value !== ref) return false;
  if (!value || !fields) return value === ref;
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record);
  return keys.length === fields.size && keys.every((key) => fields.has(key) && fields.get(key) === record[key]);
}

function diffLedger(prev: Map<string, CallRecord>, cur: Record<string, CallRecord>, out: string[]): Map<string, CallRecord> {
  const next = new Map<string, CallRecord>();
  const order = new Map<string, number>();
  let n = 0;
  for (const key of prev.keys()) order.set(key, n++);
  let last = -1;
  let moved = false;
  for (const key of Object.keys(cur)) {
    const rec = cur[key];
    next.set(key, rec);
    const at = order.get(key);
    if (at !== undefined && !moved && at > last) {
      last = at;
      if (prev.get(key) !== rec) out.push(line({ t: "ledger", id: key, rec }));
      continue;
    }
    // Replay appends new keys; a key out of its persisted order is re-inserted to keep fold order exact.
    moved = true;
    if (at !== undefined) out.push(line({ t: "ledger", id: key, del: true }));
    out.push(line({ t: "ledger", id: key, rec }));
  }
  for (const key of prev.keys()) {
    if (!next.has(key)) out.push(line({ t: "ledger", id: key, del: true }));
  }
  return next;
}

function diffFingerprints(prev: FingerprintSnapshot[], cur: readonly CallFingerprint[], out: string[]): () => FingerprintSnapshot[] {
  let prefix = cur.length >= prev.length;
  for (let i = 0; prefix && i < prev.length; i++) {
    if (cur[i].id !== prev[i].id || cur[i].argsDigest !== prev[i].argsDigest) prefix = false;
  }
  if (!prefix) out.push(line({ t: "fpreset" }));
  let changed = !prefix;
  for (let i = 0; i < cur.length; i++) {
    if (prefix && i < prev.length && cur[i].state === prev[i].state) continue;
    const { id, argsDigest, state } = cur[i];
    out.push(line({ t: "fp", fp: { id, argsDigest, state } }));
    changed = true;
  }
  return changed ? () => cur.map(({ id, argsDigest, state }) => ({ id, argsDigest, state })) : () => prev;
}

/**
 * The persisted context window after a save whose in-memory context holds `ctxTx`. Turns leave the context
 * only from its front (compaction keeps an optional pinned head plus a recent suffix), so the window is the
 * pinned ordinals plus everything from `from` on; turns appended later join it by construction.
 */
function nextContext(prev: PersistedState, ctxTx: readonly number[], kept: number, foreign: number): ContextWindowSpec {
  // Never narrow `ctx.from` or drop pins while older context segments are still hydrating across calls.
  if (prev.hydrating) return prev.ctx;
  if (prev.complete && foreign === 0 && kept === prev.ctxTurns.size) return prev.ctx;
  let excludedMax = Math.max(prev.ctx.from, prev.loadedFrom) - 1;
  const current = new Set(ctxTx);
  for (const tx of prev.ctxTurns.keys()) {
    if (!current.has(tx) && tx > excludedMax) excludedMax = tx;
  }
  const from = excludedMax + 1;
  const pin = ctxTx.filter((tx) => tx < from).sort((a, b) => a - b);
  if (from === prev.ctx.from && pin.length === prev.ctx.pin.length && pin.every((tx, i) => tx === prev.ctx.pin[i])) {
    return prev.ctx;
  }
  return { pin, from };
}

interface Delta {
  /** State records: profile, state, compaction, ledger, fingerprints, usage. */
  head: string[];
  /** Transcript records (turns and events), ordinals `prev.nextTx` upward. */
  body: string[];
  /** Records about earlier transcript entries: meters and the context window. */
  tail: string[];
  /** The transcript objects of `body` and the ordinals they are written under. */
  stamped: Stamp[];
  /** Adopts the saved state once the lines are durable and stamps the new records' ordinals on their objects. */
  commit: () => PersistedState;
}

/** Records that turn the persisted state into `h`. */
function diff(prev: PersistedState, h: History): Delta {
  const head: string[] = [];
  let profileJson = prev.profileJson;
  if (h.profile !== prev.profileRef) {
    profileJson = JSON.stringify(h.profile);
    if (profileJson !== prev.profileJson) head.push(`{"t":"profile","profile":${profileJson}}\n`);
  }

  const set: Record<string, unknown> = {};
  const unset: StateKey[] = [];
  const assign = (key: StateKey, value: unknown) => {
    if (value === undefined) unset.push(key);
    else set[key] = value;
  };
  if (h.run !== prev.run) assign("run", h.run);
  if (h.nextRow !== prev.nextRow) assign("nextRow", h.nextRow);
  const occupancyJson = JSON.stringify(h.occupancy);
  if (occupancyJson !== prev.occupancyJson) assign("occupancy", h.occupancy);
  let taskResultJson = prev.taskResultJson;
  if (h.taskResult !== prev.taskResultRef) {
    taskResultJson = JSON.stringify(h.taskResult);
    if (taskResultJson !== prev.taskResultJson) assign("taskResult", h.taskResult);
  }
  const inboundSame = sameShallow(h.inbound, prev.inbound, prev.inboundFields);
  let inboundSnap: ReturnType<typeof snapshotInbound> | undefined;
  const inboundDelta: string[] = [];
  if (!inboundSame) {
    if (!h.inbound) {
      assign("inbound", undefined);
      inboundSnap = {};
    } else if (!prev.inbound || !prev.inboundReceipts || !prev.inboundClaims) {
      assign("inbound", h.inbound);
      inboundSnap = snapshotInbound(h.inbound);
    } else {
      inboundSnap = diffInbound(prev, h.inbound, inboundDelta);
    }
  }
  if (Object.keys(set).length || unset.length) head.push(line({ t: "state", ...set, ...(unset.length ? { unset } : {}) }));
  if (inboundDelta.length) head.push(...inboundDelta);

  let compactionJson = prev.compactionJson;
  if (h.compaction !== prev.compactionRef) {
    compactionJson = JSON.stringify(h.compaction);
    if (compactionJson !== prev.compactionJson) head.push(`{"t":"compaction","compaction":${compactionJson ?? "null"}}\n`);
  }

  const ledger = diffLedger(prev.ledger, h.ledger, head);
  const fps = diffFingerprints(prev.fps, h.callFingerprints ?? [], head);
  // Keyed by response id: after a resync the log's copies are other objects than the in-memory ones.
  const knownUsage = new Set<string>(prev.usage.map((item) => item.response_id));
  for (const item of h.usage ?? []) {
    if (!knownUsage.has(item.response_id)) {
      knownUsage.add(item.response_id);
      head.push(line({ t: "usage", usage: item }));
    }
  }

  // Transcript: turns and events not yet in the log, merged in row order; ordinals continue the log.
  const body: string[] = [];
  const tail: string[] = [];
  const stamped: Stamp[] = [];
  const ctxTx: number[] = [];
  const at = host.unixNowMs();
  const persisted = (value: { tx?: number }) => typeof value.tx === "number" && value.tx < prev.nextTx;
  const events = h.events ?? [];
  const fresh = events.filter((event) => !persisted(event));
  let next = prev.nextTx;
  let e = 0;
  const pushEvent = (event: PersistedTimelineEvent) => {
    body.push(`{"t":"event","tx":${next},"at":${at},"event":${recordJson(event)}}\n`);
    stamped.push([event, next++]);
  };
  let kept = 0;
  let foreign = 0;
  for (const turn of h.turns) {
    if (persisted(turn)) {
      ctxTx.push(turn.tx!);
      const ref = prev.ctxTurns.get(turn.tx!);
      if (!ref) foreign++;
      else {
        kept++;
        if (ref !== turn && (ref.meter ?? null) !== (turn.meter ?? null)) {
          tail.push(line({ t: "meter", tx: turn.tx, meter: turn.meter ?? null }));
        }
      }
      continue;
    }
    const seq = turn.rowSeq;
    while (e < fresh.length && seq !== undefined && fresh[e].seq < seq) pushEvent(fresh[e++]);
    body.push(`{"t":"turn","tx":${next},"at":${at},"turn":${recordJson(turn)}}\n`);
    stamped.push([turn, next]);
    ctxTx.push(next++);
  }
  while (e < fresh.length) pushEvent(fresh[e++]);

  const ctx = nextContext(prev, ctxTx, kept, foreign);
  if (ctx !== prev.ctx) tail.push(line({ t: "ctx", pin: ctx.pin, from: ctx.from }));

  return {
    head,
    body,
    tail,
    stamped,
    commit: () => {
      for (const [target, tx] of stamped) target.tx = tx;
      if (stamped.length) commitObservers.get(h.id)?.(stamped);
      const ctxTurns = new Map<number, ChatTurn>();
      for (const turn of h.turns) if (typeof turn.tx === "number") ctxTurns.set(turn.tx, turn);
      const live = cursors.get(h.id);
      const stillHydrating = live ? live.state.hydrating === true : prev.hydrating === true;
      return {
        profileRef: h.profile,
        profileJson,
        run: h.run,
        nextRow: h.nextRow,
        occupancyJson,
        taskResultRef: h.taskResult,
        taskResultJson,
        compactionRef: h.compaction,
        compactionJson,
        inbound: h.inbound,
        inboundFields: inboundSame ? prev.inboundFields : shallowFields(h.inbound),
        inboundReadyJson: inboundSame ? prev.inboundReadyJson : inboundSnap?.inboundReadyJson,
        inboundContJson: inboundSame ? prev.inboundContJson : inboundSnap?.inboundContJson,
        inboundReceipts: inboundSame ? prev.inboundReceipts : inboundSnap?.inboundReceipts,
        inboundClaims: inboundSame ? prev.inboundClaims : inboundSnap?.inboundClaims,
        ctx,
        ctxTurns,
        complete: stillHydrating ? false : true,
        ...(stillHydrating ? { hydrating: true } : {}),
        loadedFrom: ctx.from,
        usage: (h.usage ?? []).slice(-PERSISTED_USAGE_LIMIT),
        events: events.slice(-MAX_PERSISTED_EVENTS),
        ledger,
        fps: fps(),
        nextTx: next,
      };
    },
  };
}

/** The bounded session state a segment starts from: never a turn, only cursors, the summary and bookkeeping. */
function checkpointText(id: string, gen: string, seg: number, s: PersistedState): string {
  const state: Record<string, unknown> = {};
  if (s.run !== undefined) state.run = s.run;
  if (s.nextRow !== undefined) state.nextRow = s.nextRow;
  if (s.inbound !== undefined) state.inbound = s.inbound;
  const parts = [`{"t":"ckpt","v":${HISTORY_VERSION},"id":${JSON.stringify(id)},"gen":${JSON.stringify(gen)},"seg":${seg},"tx":${s.nextTx}`];
  if (s.profileJson !== undefined) parts.push(`"profile":${s.profileJson}`);
  if (s.occupancyJson !== undefined) parts.push(`"occupancy":${s.occupancyJson}`);
  if (s.taskResultJson !== undefined) parts.push(`"taskResult":${s.taskResultJson}`);
  if (s.compactionJson !== undefined) parts.push(`"compaction":${s.compactionJson}`);
  parts.push(
    `"state":${JSON.stringify(state)}`,
    `"ctx":${JSON.stringify(s.ctx)}`,
    `"ledger":${JSON.stringify([...s.ledger])}`,
    `"fps":${JSON.stringify(s.fps)}`,
    `"usage":${JSON.stringify(s.usage)}`,
    `"events":${JSON.stringify(s.events)}`,
  );
  return `${parts.join(",")}}\n`;
}

function newGeneration(): string {
  generation = (generation + 1) % 0x7fffffff;
  return `${host.unixNowMs().toString(36)}-${generation.toString(36)}-${Math.floor(Math.random() * 0x7fffffff).toString(36)}`;
}

function* durable(cursor: LogCursor | null, steps: HostIoSteps<boolean>): HostIoSteps<void> {
  let written = false;
  try {
    written = yield* steps;
  } finally {
    // The outcome on disk is unknown after a failure; the next save re-reads the log and opens a new segment.
    if (!written && cursor) cursor.broken = true;
  }
  if (!written) throw new Error("history persistence failed; execution stopped");
}

/** Full state as one fresh log generation (test seam and fresh-log writer): segment 0 text. */
export function encodeHistoryLog(history: History, gen = newGeneration()): { text: string; commit: () => PersistedState } {
  const delta = diff(emptyState(), history);
  return {
    text: headerLine(history.id, gen, 0, 0) + delta.head.join("") + delta.body.join("") + delta.tail.join(""),
    commit: delta.commit,
  };
}

/**
 * Starts a new log generation holding `history`. A migrated legacy history can exceed one segment: the later
 * segments (the newest few with a checkpoint) are written first and segment 0 last, so a crash leaves the old
 * log in force.
 */
function* startLog(history: History, base: string): HostIoSteps<void> {
  const id = history.id;
  const fs = logFs();
  // Only where no log exists (a new session, or a legacy one migrating to its first v4 log): a segment 0 on
  // disk that the load did not see (written since it looked) is never replaced by a new generation.
  if (yield* fs.fileExists(segmentPath(base, 0))) throw new Error("history log changed on disk; execution stopped");
  const gen = newGeneration();
  const delta = diff(emptyState(), history);
  const first = delta.head.join("") + delta.tail.join("");
  const firstBytes = utf8Length(first);
  const bodyBytes = delta.body.map((text) => utf8Length(text));
  const totalBytes = firstBytes + bodyBytes.reduce((sum, n) => sum + n, 0);
  const segments: { tx: number; lines: string[]; bytes: number }[] = [{ tx: 0, lines: [first], bytes: firstBytes }];
  // Keep one migration write well below the host's 256-continuation ceiling.
  const cap = Math.max(segmentCap(), Math.ceil(totalBytes / MAX_START_LOG_SEGMENTS));
  delta.body.forEach((text, tx) => {
    const bytes = bodyBytes[tx];
    let seg = segments[segments.length - 1];
    if (seg.bytes + bytes > cap && seg.bytes > 0 && (segments.length > 1 || seg.lines.length > 1)) {
      seg = { tx, lines: [], bytes: 0 };
      segments.push(seg);
    }
    seg.lines.push(text);
    seg.bytes += bytes;
  });
  const state = delta.commit();
  const headers = new Map<number, SegmentHeader>();
  let lastText = "";
  for (let n = segments.length - 1; n >= 0; n--) {
    const seg = segments[n];
    const ckpt = n > 0 && n >= segments.length - CHECKPOINTS_KEPT;
    if (ckpt) {
      const snapshot: PersistedState = {
        ...state,
        nextTx: seg.tx,
        events: state.events.filter((event) => (event.tx ?? 0) < seg.tx),
      };
      yield* durable(null, fs.writeFileAtomic(checkpointPath(base, n), checkpointText(id, gen, n, snapshot)));
    }
    const text = headerLine(id, gen, n, seg.tx, ckpt) + seg.lines.join("");
    yield* durable(null, fs.writeFileAtomic(segmentPath(base, n), text));
    headers.set(n, { v: HISTORY_VERSION, id, gen, seg: n, tx: seg.tx, ...(ckpt ? { ckpt: true } : {}) });
    if (n === segments.length - 1) lastText = text;
  }
  cursors.set(id, {
    base,
    gen,
    seg: segments.length - 1,
    segBytes: utf8Length(lastText),
    ...(canAppend() ? {} : { tail: lastText }),
    headers,
    state,
  });
}

/** Whether a transcript object is the record the log holds at its planned ordinal (same turn or event). */
function sameRecord(target: { tx?: number }, found: TranscriptRecord): boolean {
  const t = target as Partial<ChatTurn> & Partial<PersistedTimelineEvent>;
  if (found.turn) {
    const turn = found.turn;
    return t.role === turn.role && t.sourceId === turn.sourceId && t.rowSeq === turn.rowSeq && t.content === turn.content;
  }
  return Boolean(found.event) && t.role === undefined && t.id === found.event!.id;
}

/**
 * Takes the log on disk as the save base: after a failed write (its outcome unknown), or when a save finds no
 * live cursor (a closed or never-opened session). The in-memory context is kept; records of a failed delta
 * that did land get their ordinals, so they are never written twice. Without a log, returns undefined.
 */
function* resync(history: History): HostIoSteps<LogCursor | undefined> {
  const id = history.id;
  const prevCursor = cursors.get(id);
  const failed = prevCursor?.broken === true;
  const wasHydrating = prevCursor?.state.hydrating === true;
  const pending = unconfirmed.get(id);
  unconfirmed.delete(id);
  cursors.delete(id);
  const loaded = yield* readLog(id, 0, false, { stateOnly: true });
  const cursor = loaded?.cursor;
  if (!cursor) return undefined;
  const { ctx, nextTx } = cursor.state;
  if (pending?.length) {
    const onDisk = new Map<number, TranscriptRecord>();
    for (const record of loaded!.replayed) {
      const tx = (record.turn ?? record.event)?.tx;
      if (typeof tx === "number") onDisk.set(tx, record);
    }
    const landed: Stamp[] = [];
    for (const [target, tx] of pending) {
      if (typeof target.tx === "number" || tx >= nextTx) continue;
      const found = onDisk.get(tx);
      if (found && sameRecord(target, found)) {
        target.tx = tx;
        landed.push([target, tx]);
      }
    }
    if (landed.length) commitObservers.get(id)?.(landed);
  }
  const pins = new Set(ctx.pin);
  const ctxTurns = new Map<number, ChatTurn>();
  for (const turn of history.turns) {
    if (typeof turn.tx === "number" && turn.tx < nextTx && (turn.tx >= ctx.from || pins.has(turn.tx))) ctxTurns.set(turn.tx, turn);
  }
  cursor.state = {
    ...cursor.state,
    ctxTurns,
    complete: false,
    ...(wasHydrating ? { hydrating: true } : {}),
    loadedFrom: ctx.from,
  };
  if (failed) cursor.rotate = true;
  return cursor;
}

/**
 * Appends what changed since the last save. Saves of one session are serialized (each diffs against the state
 * the previous one committed). Without a live cursor the log on disk is adopted and continued; a log is started
 * only when the session has none.
 */
export function* save(history: History): HostIoSteps<void> {
  const id = history.id;
  const base = yield* basePath(id);
  yield* awaitSaves(id, base);
  const token = ++saveTokenSeq;
  saving.set(id, { token, startedAt: host.unixNowMs() });
  try {
    yield* saveLocked(history, base);
  } finally {
    if (saving.get(id)?.token === token) saving.delete(id);
  }
}

function* saveLocked(history: History, base: string): HostIoSteps<void> {
  const id = history.id;
  let cursor = cursors.get(id);
  if (!cursor || cursor.broken) {
    cursor = yield* resync(history);
    // The log just read is the save base from now on: later saves do not read it again.
    if (cursor) cursors.set(id, cursor);
  }
  if (!cursor) {
    bumpWrites(id);
    yield* startLog(history, base);
    return;
  }
  const delta = diff(cursor.state, history);
  // Transcript records first: an append cut short can persist turns without the state that refers to them (an
  // inbound receipt, a ledger entry), never a receipt without its user turn.
  const text = delta.body.join("") + delta.head.join("") + delta.tail.join("");
  if (!text) return;
  const bytes = utf8Length(text);
  const fs = logFs();
  const append = canAppend();
  bumpWrites(id);
  try {
    if (cursor.rotate || cursor.segBytes + bytes > segmentCap() || (!append && cursor.tail === undefined)) {
      const seg = cursor.seg + 1;
      // Segments are only ever added past the last one: a same-generation segment there means the log moved on,
      // and one that exists but cannot be read may be one.
      const blocked = new Map<number, Error>();
      if ((yield* probeHeader(base, id, cursor.gen, seg, new Map(), blocked)) || blocked.size) {
        cursor.broken = true;
        throw blocked.get(seg) ?? new Error("history log changed on disk; execution stopped");
      }
      const head = headerLine(id, cursor.gen, seg, cursor.state.nextTx, true);
      yield* durable(cursor, fs.writeFileAtomic(checkpointPath(base, seg), checkpointText(id, cursor.gen, seg, cursor.state)));
      yield* durable(cursor, fs.writeFileAtomic(segmentPath(base, seg), head + text));
      cursor.headers.set(seg, { v: HISTORY_VERSION, id, gen: cursor.gen, seg, tx: cursor.state.nextTx, ckpt: true });
      cursor.seg = seg;
      cursor.segBytes = utf8Length(head) + bytes;
      cursor.tail = append ? undefined : head + text;
      cursor.rotate = false;
      cursor.page = undefined;
      cursor.state = delta.commit();
      // Only the newest checkpoints are ever read; an older one is replaced by a replay from an earlier one.
      const stale = seg - CHECKPOINTS_KEPT;
      if (stale >= 1) {
        try {
          yield* fs.removeFile(checkpointPath(base, stale));
        } catch {
          /* best effort */
        }
      }
      return;
    }
    const path = segmentPath(base, cursor.seg);
    if (append) yield* durable(cursor, fs.appendFile!(path, text));
    else yield* durable(cursor, fs.writeFileAtomic(path, cursor.tail + text));
  } catch (error) {
    // The bytes may have landed: the resync before the next save stamps the records it finds on disk.
    if (delta.stamped.length) unconfirmed.set(id, [...(unconfirmed.get(id) ?? []), ...delta.stamped]);
    throw error;
  }
  cursor.segBytes += bytes;
  if (!append) cursor.tail += text;
  cursor.page = undefined;
  cursor.state = delta.commit();
}

/** Drops the in-memory log cursor of a closed session; a later load or save re-reads the log. */
export function forget(id: string): void {
  cursors.delete(id);
  unconfirmed.delete(id);
  commitObservers.delete(id);
}

function isObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function isOrdinal(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function parseHeader(raw: string): (Record<string, unknown> & { t: "header" }) | null {
  const end = raw.indexOf("\n");
  if (end < 0) return null;
  try {
    const record = JSON.parse(raw.slice(0, end)) as unknown;
    return isObject(record) && record.t === "header" ? (record as Record<string, unknown> & { t: "header" }) : null;
  } catch {
    return null;
  }
}

/** Whole-file read through ranged chunks; without readFileRange, the tail window (plus the head beyond 4 MiB). */
function* readWhole(path: string, budget?: IoBudget): HostIoSteps<{ text: string; complete: boolean } | null> {
  const fs = logFs();
  if (typeof fs.readFileRange === "function") {
    const parts: string[] = [];
    let offset = 0;
    for (;;) {
      // If `budget` is exhausted, `io()` throws `HistoryIoBudgetError` instead of returning a half-read prefix.
      const range = yield* io(budget, fs.readFileRange(path, offset, READ_CHUNK_BYTES));
      if (!range) return offset === 0 ? null : { text: parts.join(""), complete: false };
      parts.push(range.text);
      if (range.eof) break;
      // A chunk that does not advance before EOF leaves the rest unread.
      if (range.bytes <= 0) return { text: parts.join(""), complete: false };
      offset = range.offset + range.bytes;
    }
    return { text: parts.join(""), complete: true };
  }
  const tail = yield* io(budget, fs.readFileTail(path, TAIL_READ_LIMIT));
  if (tail === null) return null;
  if (utf8Length(tail) < TAIL_READ_LIMIT - 4) return { text: tail, complete: true };
  // Larger than the tail window: read the head too; the unread middle splits two lines, which parse skips.
  const head = yield* io(budget, fs.readFileHead(path, HEAD_READ_LIMIT));
  logWarning(`${path} exceeds the ${TAIL_READ_LIMIT}-byte read window; its middle is unread (host readFileRange unavailable)`);
  return { text: `${head ?? ""}\n${tail}`, complete: false };
}

interface ParsedSegment {
  header: SegmentHeader;
  records: Record<string, unknown>[];
  sizes: number[];
  bytes: number;
  /** Segment text up to its last complete line (the tail rewrite base on hosts without appendFile). */
  text: string;
  /** The file ends in an unterminated line (an interrupted write); appending after it would corrupt a record. */
  torn: boolean;
}

function parseLines(raw: string, where: string): { records: Record<string, unknown>[]; sizes: number[]; complete: string; torn: boolean } {
  const lines = raw.split("\n");
  const last = lines.length - 1;
  const records: Record<string, unknown>[] = [];
  const sizes: number[] = [];
  for (let i = 1; i < last; i++) {
    const text = lines[i];
    if (!text) continue;
    try {
      const record: unknown = JSON.parse(text);
      if (!isObject(record) || typeof record.t !== "string") throw new Error("not a record");
      records.push(record);
      sizes.push(text.length + 1);
    } catch {
      logWarning(`skipped a corrupt line ${i + 1} of ${where}`);
    }
  }
  const torn = lines[last] !== "";
  if (torn && last > 0) {
    // A record written whole but for its newline still counts; the segment stays torn (the next save rotates).
    try {
      const record: unknown = JSON.parse(lines[last]);
      if (isObject(record) && typeof record.t === "string") {
        records.push(record);
        sizes.push(lines[last].length + 1);
      }
    } catch {
      /* an interrupted write: the fragment is dropped */
    }
  }
  return { records, sizes, complete: torn ? raw.slice(0, raw.length - lines[last].length) : raw, torn };
}

/** A segment of generation `gen`; null when missing or not of it. With `mustRead`, an existing segment that cannot be read throws. */
function* readSegment(
  base: string,
  id: string,
  gen: string,
  seg: number,
  mustRead = false,
  budget?: IoBudget,
): HostIoSteps<ParsedSegment | null> {
  const path = segmentPath(base, seg);
  const raw = mustRead
    ? yield* readExisting(path, () => readWhole(path, budget), budget)
    : yield* readWhole(path, budget);
  if (!raw) return null;
  const header = parseHeader(raw.text);
  if (!header || header.v !== HISTORY_VERSION || header.id !== id || header.gen !== gen || header.seg !== seg || !isOrdinal(header.tx)) {
    logWarning(`${path} has no matching segment header; skipped`);
    return null;
  }
  const parsed = parseLines(raw.text, path);
  return {
    header: header as unknown as SegmentHeader,
    records: parsed.records,
    sizes: parsed.sizes,
    bytes: utf8Length(parsed.complete),
    text: parsed.complete,
    torn: parsed.torn || !raw.complete,
  };
}

function* readCheckpoint(
  base: string,
  id: string,
  gen: string,
  seg: number,
  budget?: IoBudget,
): HostIoSteps<Record<string, unknown> | null> {
  const path = checkpointPath(base, seg);
  const raw = yield* readWhole(path, budget);
  if (!raw) return null;
  try {
    const ckpt: unknown = JSON.parse(raw.text);
    if (isObject(ckpt) && ckpt.t === "ckpt" && ckpt.v === HISTORY_VERSION && ckpt.id === id && ckpt.gen === gen && ckpt.seg === seg && isOrdinal(ckpt.tx)) {
      return ckpt;
    }
  } catch {
    /* fall through */
  }
  logWarning(`${path} is not a valid checkpoint; replaying from an earlier one`);
  return null;
}

/** Replay accumulator: session state plus the transcript entries collected from the segments read. */
interface Replay {
  h: History;
  ctx: ContextWindowSpec;
  nextTx: number;
  usage: CompletedUsage[];
  events: PersistedTimelineEvent[];
  fpIndex: Map<string, number>;
  turns: Map<number, ChatTurn>;
  turnBytes: Map<number, number>;
  meters: Map<number, string | null>;
  records: TranscriptRecord[];
}

function newReplay(id: string): Replay {
  return {
    h: { version: HISTORY_VERSION, id, turns: [], ledger: {}, callFingerprints: [], run: 0 } as unknown as History,
    ctx: { pin: [], from: 0 },
    nextTx: 0,
    usage: [],
    events: [],
    fpIndex: new Map(),
    turns: new Map(),
    turnBytes: new Map(),
    meters: new Map(),
    records: [],
  };
}

function setOwn<T>(obj: Record<string, T>, key: string, value: T): void {
  Object.defineProperty(obj, key, { value, enumerable: true, writable: true, configurable: true });
}

function setLedger(h: History, key: string, rec: CallRecord): void {
  setOwn(h.ledger, key, rec);
}

function validContextSpec(value: unknown): value is ContextWindowSpec {
  return isObject(value) && isOrdinal(value.from) && Array.isArray(value.pin) && value.pin.every(isOrdinal);
}

function applyCheckpoint(r: Replay, c: Record<string, unknown>): void {
  if (isObject(c.profile)) r.h.profile = c.profile as unknown as Profile;
  const state = isObject(c.state) ? c.state : {};
  for (const key of STATE_KEYS) {
    if (Object.prototype.hasOwnProperty.call(state, key)) (r.h as unknown as Record<string, unknown>)[key] = state[key];
  }
  if (c.occupancy !== undefined) r.h.occupancy = c.occupancy as ContextOccupancy;
  if (c.taskResult !== undefined) r.h.taskResult = c.taskResult as AgentTaskResult;
  if (isObject(c.compaction)) r.h.compaction = c.compaction as unknown as CompactionState;
  if (validContextSpec(c.ctx)) r.ctx = { pin: [...c.ctx.pin], from: c.ctx.from };
  if (Array.isArray(c.ledger)) {
    for (const entry of c.ledger) {
      if (Array.isArray(entry) && typeof entry[0] === "string" && isObject(entry[1])) setLedger(r.h, entry[0], entry[1] as unknown as CallRecord);
    }
  }
  if (Array.isArray(c.fps)) {
    for (const fp of c.fps) {
      if (isObject(fp) && typeof fp.id === "string") {
        r.fpIndex.set(fp.id, r.h.callFingerprints!.length);
        r.h.callFingerprints!.push(fp as unknown as CallFingerprint);
      }
    }
  }
  if (Array.isArray(c.usage)) r.usage = c.usage.filter(isObject) as unknown as CompletedUsage[];
  if (Array.isArray(c.events)) r.events = c.events.filter(isObject) as unknown as PersistedTimelineEvent[];
  r.nextTx = Math.max(r.nextTx, c.tx as number);
}

/**
 * Applies one segment's records. `state` replays session state; otherwise only transcript entries are taken
 * (a segment older than the replay base). `rows` collects row records; `want` filters which turns to keep.
 */
function replaySegment(r: Replay, seg: ParsedSegment, opts: { state: boolean; rows: boolean; want?: (tx: number) => boolean }): void {
  const where = `segment ${seg.header.seg}`;
  if (opts.state) r.nextTx = Math.max(r.nextTx, seg.header.tx);
  const skip = (record: Record<string, unknown>) => logWarning(`skipped an invalid ${String(record.t)} record in ${where}`);
  seg.records.forEach((rec, i) => {
    switch (rec.t) {
      case "turn": {
        if (!isOrdinal(rec.tx) || !isObject(rec.turn)) return skip(rec);
        if (opts.state) r.nextTx = Math.max(r.nextTx, rec.tx + 1);
        if (opts.want && !opts.want(rec.tx)) return;
        const turn = rec.turn as unknown as ChatTurn;
        turn.tx = rec.tx;
        r.turns.set(rec.tx, turn);
        r.turnBytes.set(rec.tx, seg.sizes[i]);
        if (opts.rows) r.records.push(isOrdinal(rec.at) ? { turn, at: rec.at } : { turn });
        return;
      }
      case "event": {
        if (!isOrdinal(rec.tx) || !isObject(rec.event)) return skip(rec);
        const event = rec.event as unknown as PersistedTimelineEvent;
        event.tx = rec.tx;
        if (opts.state) {
          r.nextTx = Math.max(r.nextTx, rec.tx + 1);
          r.events.push(event);
          if (r.events.length > MAX_PERSISTED_EVENTS * 2) r.events = r.events.slice(-MAX_PERSISTED_EVENTS);
        }
        if (opts.rows) r.records.push(isOrdinal(rec.at) ? { event, at: rec.at } : { event });
        return;
      }
      case "meter":
        if (!isOrdinal(rec.tx) || (rec.meter !== null && typeof rec.meter !== "string")) return skip(rec);
        r.meters.set(rec.tx, rec.meter as string | null);
        return;
    }
    if (!opts.state) return;
    switch (rec.t) {
      case "profile":
        if (!isObject(rec.profile)) return skip(rec);
        r.h.profile = rec.profile as unknown as Profile;
        return;
      case "state": {
        if (rec.unset !== undefined && (!Array.isArray(rec.unset) || rec.unset.some((key) => !STATE_KEYS.some((allowed) => allowed === key)))) {
          return skip(rec);
        }
        for (const key of STATE_KEYS) {
          if (Object.prototype.hasOwnProperty.call(rec, key)) (r.h as unknown as Record<string, unknown>)[key] = rec[key];
        }
        for (const key of (rec.unset as string[] | undefined) ?? []) delete (r.h as unknown as Record<string, unknown>)[key];
        return;
      }
      case "inbound": {
        const cur: InboundState = r.h.inbound
          ? {
              ...r.h.inbound,
              receipts: Object.assign(Object.create(null) as Record<string, BoundaryReceipt>, r.h.inbound.receipts),
              claims: Object.assign(
                Object.create(null) as Record<string, { hash: string; boundaryId: string }>,
                r.h.inbound.claims,
              ),
            }
          : { receipts: Object.create(null), claims: Object.create(null) };
        if (Object.prototype.hasOwnProperty.call(rec, "ready")) {
          if (rec.ready === null) delete cur.ready;
          else if (isObject(rec.ready)) cur.ready = rec.ready as unknown as InboundState["ready"];
          else return skip(rec);
        }
        if (Object.prototype.hasOwnProperty.call(rec, "continuation")) {
          if (rec.continuation === null) delete cur.continuation;
          else if (isObject(rec.continuation)) cur.continuation = rec.continuation as unknown as InboundState["continuation"];
          else return skip(rec);
        }
        if (rec.rSet !== undefined) {
          if (!isObject(rec.rSet)) return skip(rec);
          for (const key of Object.keys(rec.rSet)) {
            const val = rec.rSet[key];
            if (isObject(val)) setOwn(cur.receipts, key, val as unknown as BoundaryReceipt);
          }
        }
        if (rec.rDel !== undefined) {
          if (!Array.isArray(rec.rDel)) return skip(rec);
          for (const key of rec.rDel) if (typeof key === "string") delete cur.receipts[key];
        }
        if (rec.cSet !== undefined) {
          if (!isObject(rec.cSet)) return skip(rec);
          for (const key of Object.keys(rec.cSet)) {
            const val = rec.cSet[key];
            if (isObject(val)) setOwn(cur.claims, key, val as unknown as { hash: string; boundaryId: string });
          }
        }
        if (rec.cDel !== undefined) {
          if (!Array.isArray(rec.cDel)) return skip(rec);
          for (const key of rec.cDel) if (typeof key === "string") delete cur.claims[key];
        }
        r.h.inbound = cur;
        return;
      }
      case "compaction":
        if (rec.compaction === null) delete r.h.compaction;
        else if (isObject(rec.compaction)) r.h.compaction = rec.compaction as unknown as CompactionState;
        else skip(rec);
        return;
      case "ctx":
        if (!validContextSpec(rec)) return skip(rec);
        r.ctx = { pin: [...rec.pin], from: rec.from };
        return;
      case "usage":
        if (!isObject(rec.usage)) return skip(rec);
        r.usage.push(rec.usage as unknown as CompletedUsage);
        if (r.usage.length > PERSISTED_USAGE_LIMIT * 2) r.usage = r.usage.slice(-PERSISTED_USAGE_LIMIT);
        return;
      case "ledger":
        if (typeof rec.id !== "string") return skip(rec);
        if (rec.del === true) delete r.h.ledger[rec.id];
        else if (isObject(rec.rec)) setLedger(r.h, rec.id, rec.rec as unknown as CallRecord);
        else skip(rec);
        return;
      case "fp": {
        const fp = rec.fp as CallFingerprint;
        if (!isObject(fp) || typeof fp.id !== "string") return skip(rec);
        const at = r.fpIndex.get(fp.id);
        if (at === undefined) {
          r.fpIndex.set(fp.id, r.h.callFingerprints!.length);
          r.h.callFingerprints!.push(fp);
        } else r.h.callFingerprints![at] = fp;
        return;
      }
      case "fpreset":
        r.h.callFingerprints = [];
        r.fpIndex = new Map();
        return;
      default:
        skip(rec);
    }
  });
}

function finishReplay(r: Replay): void {
  const usage = r.usage.slice(-PERSISTED_USAGE_LIMIT);
  const events = r.events.slice(-MAX_PERSISTED_EVENTS);
  if (usage.length) r.h.usage = usage;
  else delete r.h.usage;
  if (events.length) r.h.events = events;
  else delete r.h.events;
}

/** The context window's turns among those collected, ordinal order, with their meters applied. */
function contextTurns(r: Replay, txs: number[]): ChatTurn[] {
  return txs.map((tx) => {
    const turn = r.turns.get(tx)!;
    const meter = r.meters.get(tx);
    if (meter === null) delete turn.meter;
    else if (meter !== undefined) turn.meter = meter;
    return turn;
  });
}

export function transcriptRowCount(record: TranscriptRecord): number {
  if (record.event) return 1;
  const turn = record.turn!;
  return (turn.synthetic ? 0 : 1) + (turn.toolCalls?.length ?? 0);
}

function recordTx(record: TranscriptRecord): number {
  return (record.turn ?? record.event)!.tx ?? Number.MAX_SAFE_INTEGER;
}

/** The newest records holding at least `maxRows` rows (never fewer than one record), oldest first. */
function newestRecords(records: TranscriptRecord[], maxRows: number): TranscriptRecord[] {
  if (maxRows <= 0) return [];
  let rows = 0;
  let start = records.length;
  while (start > 0 && rows < maxRows) rows += transcriptRowCount(records[--start]);
  return records.slice(start);
}

/** Turns and events in row order (events slot in before the first later turn), for logs without ordinals. */
function mergeBySeq(turns: readonly ChatTurn[], events: readonly PersistedTimelineEvent[]): TranscriptRecord[] {
  const out: TranscriptRecord[] = [];
  const pending = [...events].sort((a, b) => a.seq - b.seq);
  let e = 0;
  for (const turn of turns) {
    while (e < pending.length && turn.rowSeq !== undefined && pending[e].seq < turn.rowSeq) out.push({ event: pending[e++] });
    out.push({ turn });
  }
  while (e < pending.length) out.push({ event: pending[e++] });
  return out;
}

interface SessionDirListing {
  segs: number[];
  segSizes: Map<number, number>;
  ckpts: Set<number>;
  legacy: number[];
}

interface LogLocation {
  gen: string;
  last: number;
  headers: Map<number, SegmentHeader>;
  diskSegs?: number[];
  diskSegSizes?: Map<number, number>;
  diskCkpts?: Set<number>;
}

/** One `readDir` over the plugin state directory to discover this session's existing segments and checkpoints. */
function* listSessionFiles(base: string, budget?: IoBudget): HostIoSteps<SessionDirListing> {
  const slash = Math.max(base.lastIndexOf("/"), base.lastIndexOf("\\"));
  const dir = slash > 0 ? base.slice(0, slash) : "";
  const prefix = `${base.slice(slash + 1)}.`;
  const segs: number[] = [];
  const segSizes = new Map<number, number>();
  const ckpts = new Set<number>();
  const legacy: number[] = [];
  if (!dir || typeof logFs().readDir !== "function") return { segs, segSizes, ckpts, legacy };
  let entries: unknown;
  try {
    entries = yield* io(budget, logFs().readDir(dir));
  } catch (error) {
    if (error instanceof HistoryIoBudgetError) throw error;
    return { segs, segSizes, ckpts, legacy };
  }
  if (!Array.isArray(entries)) return { segs, segSizes, ckpts, legacy };
  for (const entry of entries) {
    const name =
      entry && typeof entry === "object" && typeof (entry as { name?: unknown }).name === "string"
        ? (entry as { name: string }).name
        : "";
    if (!name.startsWith(prefix)) continue;
    const rest = name.slice(prefix.length);
    if (rest === "jsonl") {
      legacy.push(0);
      continue;
    }
    const tSeg = /^t([0-9]+)\.jsonl$/.exec(rest);
    if (tSeg) {
      const seg = Number(tSeg[1]);
      segs.push(seg);
      const size = (entry as { size?: unknown }).size;
      if (typeof size === "number" && Number.isFinite(size) && size > 0) segSizes.set(seg, size);
      continue;
    }
    const ckpt = /^t([0-9]+)\.ckpt\.json$/.exec(rest);
    if (ckpt) {
      ckpts.add(Number(ckpt[1]));
      continue;
    }
    const leg = /^([1-9][0-9]*)\.jsonl$/.exec(rest);
    if (leg) legacy.push(Number(leg[1]));
  }
  segs.sort((a, b) => a - b);
  legacy.sort((a, b) => a - b);
  return { segs, segSizes, ckpts, legacy };
}

/**
 * Segment `seg`'s header if it belongs to generation `gen`. With `blocked`, an existing segment whose head still
 * cannot be read after the retries joins it with its error. Budget exhaustion always propagates (fail closed).
 */
function* probeHeader(
  base: string,
  id: string,
  gen: string,
  seg: number,
  headers: Map<number, SegmentHeader>,
  blocked?: Map<number, Error>,
  budget?: IoBudget,
): HostIoSteps<SegmentHeader | null> {
  const known = headers.get(seg);
  if (known) return known;
  const path = segmentPath(base, seg);
  const head = () => io(budget, logFs().readFileHead(path, HEADER_PROBE_BYTES));
  let raw: string | null = null;
  if (!blocked) raw = yield* head();
  else {
    try {
      raw = yield* readExisting(path, head, budget);
    } catch (error) {
      if (error instanceof HistoryIoBudgetError) throw error;
      blocked.set(seg, error as Error);
    }
  }
  const header = raw === null ? null : parseHeader(raw);
  if (!header || header.v !== HISTORY_VERSION || header.id !== id || header.gen !== gen || header.seg !== seg || !isOrdinal(header.tx)) {
    return null;
  }
  const found = header as unknown as SegmentHeader;
  headers.set(seg, found);
  return found;
}

/**
 * Segment 0's header, then the last segment of its generation. Uses the single directory listing when available
 * (O(1) — 3 host steps regardless of segment count in the normal case, O(log N) binary search on stale tails);
 * falls back to exponential + binary search on hosts/mocks whose `readDir` omits segment 0. Exhausting the I/O
 * budget always throws `HistoryIoBudgetError` instead of returning a guessed `last`.
 */
function* locateLog(
  id: string,
  base: string,
  budget?: IoBudget,
): HostIoSteps<LogLocation | null> {
  budget?.setStage("locate");
  const first = segmentPath(base, 0);
  // "No log" only when there is none: a segment 0 that exists but cannot be read (a lock, a sandbox refusal)
  // must never let a save start a new generation over it, or an open start an empty session.
  const raw = yield* readExisting(first, () => io(budget, logFs().readFileHead(first, HEADER_PROBE_BYTES)), budget);
  if (raw === null) return null;
  const header = parseHeader(raw);
  if (!header) throw new Error("invalid persisted history");
  if (header.v !== HISTORY_VERSION) {
    throw new Error(`unsupported persisted history version: ${String(header.v)} (expected ${HISTORY_VERSION})`);
  }
  if (header.id !== id || header.seg !== 0 || typeof header.gen !== "string" || !isOrdinal(header.tx)) {
    throw new Error("invalid persisted history");
  }
  const gen = header.gen;
  const headers = new Map<number, SegmentHeader>([[0, header as unknown as SegmentHeader]]);
  const blocked = new Map<number, Error>();

  const listing = yield* listSessionFiles(base, budget);
  const segs = listing.segs;
  const hasListing = segs.length > 0 && segs[0] === 0;
  if (hasListing) {
    if (segs.length === 1) {
      return { gen, last: 0, headers, diskSegs: segs, diskSegSizes: listing.segSizes, diskCkpts: listing.ckpts };
    }
    const top = segs[segs.length - 1];
    if (yield* probeHeader(base, id, gen, top, headers, blocked, budget)) {
      return { gen, last: top, headers, diskSegs: segs, diskSegSizes: listing.segSizes, diskCkpts: listing.ckpts };
    }
    let loIdx = 0;
    let hiIdx = segs.length - 1;
    // Fast check: a single stale segment past the active tail.
    if (hiIdx >= 2 && (yield* probeHeader(base, id, gen, segs[hiIdx - 1], headers, blocked, budget))) {
      loIdx = hiIdx - 1;
    } else {
      while (hiIdx - loIdx > 1) {
        const midIdx = (loIdx + hiIdx) >> 1;
        if (yield* probeHeader(base, id, gen, segs[midIdx], headers, blocked, budget)) loIdx = midIdx;
        else hiIdx = midIdx;
      }
    }
    let restarts = 0;
    for (;;) {
      const lastSeg = segs[loIdx];
      let nextIdx = -1;
      for (let i = loIdx + 1; i < segs.length && segs[i] <= lastSeg + LOCATE_GAP_PROBES; i++) {
        if (yield* probeHeader(base, id, gen, segs[i], headers, blocked, budget)) {
          nextIdx = i;
          break;
        }
      }
      if (nextIdx < 0) {
        for (let seg = lastSeg + 1; seg <= lastSeg + LOCATE_GAP_PROBES; seg++) {
          if (blocked.has(seg)) throw blocked.get(seg)!;
        }
        return { gen, last: lastSeg, headers, diskSegs: segs, diskSegSizes: listing.segSizes, diskCkpts: listing.ckpts };
      }
      if (restarts >= MAX_LOCATE_GAP_RESTARTS) {
        throw new HistoryIoBudgetError("locate", budget?.limit ?? HISTORY_LOAD_IO_BUDGET, budget?.used ?? 0);
      }
      logWarning(`segment ${lastSeg + 1} of session ${id} is missing or unreadable; continuing from segment ${segs[nextIdx]}`);
      loIdx = nextIdx;
      restarts++;
      let hi = segs.length - 1;
      while (hi - loIdx > 1) {
        const mid = (loIdx + hi) >> 1;
        if (yield* probeHeader(base, id, gen, segs[mid], headers, blocked, budget)) loIdx = mid;
        else hi = mid;
      }
    }
  }

  let lo = 0;
  let restarts = 0;
  for (;;) {
    let step = 1;
    while (yield* probeHeader(base, id, gen, lo + step, headers, blocked, budget)) {
      lo += step;
      step *= 2;
    }
    let hi = lo + step;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (yield* probeHeader(base, id, gen, mid, headers, blocked, budget)) lo = mid;
      else hi = mid;
    }
    // The search assumes contiguous segments; one that is missing or invalid must not hide later ones. (Segment
    // lo + 1 was probed by the search.)
    let next = -1;
    for (let seg = lo + 2; seg <= lo + LOCATE_GAP_PROBES; seg++) {
      if (yield* probeHeader(base, id, gen, seg, headers, blocked, budget)) {
        next = seg;
        break;
      }
    }
    if (next < 0) {
      // The end is only where the next segments are absent or of another log: one that exists but could not be
      // read may continue this log, and writing past an earlier segment would reuse its ordinals.
      for (let seg = lo + 1; seg <= lo + LOCATE_GAP_PROBES; seg++) if (blocked.has(seg)) throw blocked.get(seg)!;
      return { gen, last: lo, headers };
    }
    if (restarts >= MAX_LOCATE_GAP_RESTARTS) {
      throw new HistoryIoBudgetError("locate", budget?.limit ?? HISTORY_LOAD_IO_BUDGET, budget?.used ?? 0);
    }
    logWarning(`segment ${lo + 1} of session ${id} is missing or unreadable; continuing from segment ${next}`);
    lo = next;
    restarts++;
  }
}

/** The segment whose ordinals cover `tx`, searching segments 0..`hi` by their headers (narrowed by cache first). */
function* segmentOfTx(
  base: string,
  id: string,
  loc: LogLocation,
  tx: number,
  hi: number,
  budget?: IoBudget,
): HostIoSteps<number | null> {
  let lo = 0;
  let upper = hi;
  let found: number | null = null;
  for (const [seg, header] of loc.headers) {
    if (seg < 0 || seg > hi) continue;
    if (header.tx <= tx) {
      if (found === null || seg > found) found = seg;
      if (seg + 1 > lo) lo = seg + 1;
    } else if (seg - 1 < upper) {
      upper = seg - 1;
    }
  }
  while (lo <= upper) {
    const mid = (lo + upper) >> 1;
    const header = yield* probeHeader(base, id, loc.gen, mid, loc.headers, undefined, budget);
    if (!header) return found;
    if (header.tx <= tx) {
      found = mid;
      lo = mid + 1;
    } else upper = mid - 1;
  }
  return found;
}

/** Resumable cursor for loading older context segments and pinned turns across calls without narrowing `ctx`. */
export interface PendingHydration {
  readonly id: string;
  readonly base: string;
  readonly gen: string;
  readonly loc: LogLocation;
  readonly ctx: ContextWindowSpec;
  /** Next transcript ordinal of the log when `openSession` read the tail. */
  readonly initialNextTx: number;
  /** Lowest segment index already read (the next segment to read is `low - 1`). */
  low: number;
  windowBytes: number;
  turns: Map<number, ChatTurn>;
  turnBytes: Map<number, number>;
  meters: Map<number, string | null>;
  /** Pinned ordinals `< ctx.from` still waiting to be loaded. */
  pinsRemaining: number[];
  /** Window segments that were missing or had an invalid header (surfaced as visible warnings). */
  missingSegments: number[];
  /** True only when the 4 MiB byte budget (`HISTORY_CONTEXT_LOAD_BYTES`) or an oversized segment cut the window. */
  byteBudgetCut: boolean;
}

export interface HydrationStepResult {
  done: boolean;
  /** When `done === true`, the restored context turns (pins + window), ordinal order, with meters applied. */
  turns?: ChatTurn[];
  /** Visible warning rows (byte-budget cut, missing/corrupt window segments). */
  warnings?: string[];
}

export interface LoadedHistory {
  history: History;
  /** The newest transcript records (the first page of rows), oldest first; their objects carry `tx`. */
  records: TranscriptRecord[];
  /** Next transcript ordinal of the log (used to anchor `pageFloor` even when tail segments hold no rows). */
  nextTx: number;
  /** Visible warnings about missing/corrupt window segments encountered during `loadSession`. */
  warnings?: string[];
  /** Present when older context segments or pins still need to load across subsequent `poll`/`pump` calls. */
  hydration?: PendingHydration;
  /**
   * Makes this load the session's save base: later saves diff against `history`. A load never touches the live
   * cursor by itself, so reading a session (peek, a task lookup) cannot disturb saves of the open one.
   */
  adopt: () => void;
}

/** One read of a session log. */
interface ReadLog {
  history: History;
  records: TranscriptRecord[];
  /** Every transcript record replayed, oldest first (resync matches a failed delta against them). */
  replayed: TranscriptRecord[];
  /** Next transcript ordinal of the log. */
  nextTx: number;
  /** Visible warnings about missing/corrupt window segments encountered during load. */
  warnings?: string[];
  /** Present when older context segments or pins still need to finish loading across subsequent calls. */
  hydration?: PendingHydration;
  /** The log position this read describes; none for a legacy log (the next save starts a new log). */
  cursor?: LogCursor;
  /** The session's write count when the read began: a write since then may be missing from the read. */
  writes: number;
}

function estimatedSegmentReads(sizes: Map<number, number> | undefined, seg: number): number {
  const bytes = sizes?.get(seg);
  return bytes !== undefined && bytes > 0 ? Math.max(1, Math.ceil(bytes / READ_CHUNK_BYTES)) : 1;
}

function missingSegmentWarning(id: string, seg: number): string {
  return `History segment session-${id}.t${seg}.jsonl is missing or has an invalid header; older context could not be restored from it.`;
}

function finalizeWindow(
  id: string,
  ctx: ContextWindowSpec,
  turnsMap: Map<number, ChatTurn>,
  turnBytesMap: Map<number, number>,
  metersMap: Map<number, string | null>,
  priorByteCut: boolean,
  missingSegments: readonly number[] = [],
): {
  turns: ChatTurn[];
  pins: number[];
  kept: number[];
  byteBudgetCut: boolean;
  warnings: string[];
} {
  const inWindow = (tx: number) => tx >= ctx.from;
  const window = [...turnsMap.keys()].filter(inWindow).sort((a, b) => a - b);
  let bytes = 0;
  let cut = 0;
  let byteBudgetCut = priorByteCut;
  for (let i = window.length - 1; i >= 0; i--) {
    bytes += turnBytesMap.get(window[i]) ?? 0;
    if (bytes > HISTORY_CONTEXT_LOAD_BYTES) {
      cut = i + 1;
      byteBudgetCut = true;
      break;
    }
  }
  let kept = window.slice(cut);
  if (byteBudgetCut || missingSegments.length > 0) {
    // Never open the window on a tool result whose call was left behind.
    while (kept.length && turnsMap.get(kept[0])!.role === "tool") kept = kept.slice(1);
  }
  const pins = ctx.pin.filter((tx) => tx < ctx.from && turnsMap.has(tx));
  const turns = [...pins, ...kept].map((tx) => {
    const turn = turnsMap.get(tx)!;
    const meter = metersMap.get(tx);
    if (meter === null) delete turn.meter;
    else if (meter !== undefined) turn.meter = meter;
    return turn;
  });
  const warnings: string[] = [];
  for (const seg of missingSegments) warnings.push(missingSegmentWarning(id, seg));
  if (byteBudgetCut) {
    warnings.push(
      `Restored the newest ${kept.length} turns of the model context${pins.length ? ` (plus ${pins.length} pinned)` : ""}; older context exceeds the ${HISTORY_CONTEXT_LOAD_BYTES}-byte load budget and stays in the transcript.`,
    );
  }
  return { turns, pins, kept, byteBudgetCut, warnings };
}

/**
 * Advances a resumable context/pin hydration by at most `HISTORY_LOAD_IO_BUDGET` host I/O steps. Never half-reads
 * a segment, never finalizes while a save/resync is in flight (`saving.has(id)`), and never narrows `ctx.from`
 * unless the 4 MiB byte budget (`HISTORY_CONTEXT_LOAD_BYTES`) is exceeded.
 */
export function* advanceHydration(
  pending: PendingHydration,
  isCurrent?: () => boolean,
): HostIoSteps<HydrationStepResult> {
  const budget = new IoBudget(HISTORY_LOAD_IO_BUDGET, "context");
  const inWindow = (tx: number) => tx >= pending.ctx.from;
  let progress = false;

  const replayView = (): Replay => ({
    h: { version: HISTORY_VERSION, id: pending.id, turns: [], ledger: {}, callFingerprints: [], run: 0 } as unknown as History,
    ctx: pending.ctx,
    nextTx: pending.initialNextTx,
    usage: [],
    events: [],
    fpIndex: new Map(),
    turns: pending.turns,
    turnBytes: pending.turnBytes,
    meters: pending.meters,
    records: [],
  });

  // 1. Continue walking older context segments until `ctx.from`, missing segment, or 4 MiB byte budget is reached.
  while (pending.low > 0 && !pending.byteBudgetCut && pending.missingSegments.length === 0) {
    const lowTx = pending.loc.headers.get(pending.low)?.tx ?? 0;
    if (lowTx <= pending.ctx.from) break;
    if (pending.windowBytes >= HISTORY_CONTEXT_LOAD_BYTES) {
      pending.byteBudgetCut = true;
      break;
    }
    const nextSeg = pending.low - 1;
    const needed = estimatedSegmentReads(pending.loc.diskSegSizes, nextSeg);
    if (budget.left() < needed) {
      if (!progress) {
        // Single segment exceeds an entire fresh 96-step budget: cut above it as a load-budget cut so the session cannot wedge.
        pending.byteBudgetCut = true;
        break;
      }
      return { done: false };
    }
    let parsed: ParsedSegment | null;
    try {
      parsed = yield* readSegment(pending.base, pending.id, pending.gen, nextSeg, true, budget);
    } catch (error) {
      if (error instanceof HistoryIoBudgetError) {
        if (!progress) {
          pending.byteBudgetCut = true;
          break;
        }
        return { done: false };
      }
      throw error;
    }
    pending.low = nextSeg;
    progress = true;
    if (!parsed) {
      pending.missingSegments.push(nextSeg);
      break;
    }
    pending.loc.headers.set(nextSeg, parsed.header);
    const prevTurnCount = pending.turnBytes.size;
    const seenTurns = prevTurnCount > 0 ? new Set(pending.turnBytes.keys()) : null;
    replaySegment(replayView(), parsed, { state: false, rows: false });
    if (pending.turnBytes.size > prevTurnCount) {
      for (const [tx, bytes] of pending.turnBytes) {
        if ((!seenTurns || !seenTurns.has(tx)) && inWindow(tx)) pending.windowBytes += bytes;
      }
    }
  }

  const lowTxNow = pending.loc.headers.get(pending.low)?.tx ?? 0;
  if (pending.low > 0 && lowTxNow > pending.ctx.from && !pending.byteBudgetCut && pending.missingSegments.length === 0) {
    return { done: false };
  }

  // 2. Continue loading any pinned turns older than `ctx.from`.
  while (pending.pinsRemaining.length > 0) {
    const pin = pending.pinsRemaining[0];
    if (pending.turns.has(pin)) {
      pending.pinsRemaining.shift();
      continue;
    }
    if (budget.left() < 2) {
      if (!progress) throw new HistoryIoBudgetError("pins", budget.limit, budget.used);
      return { done: false };
    }
    const headersBefore = pending.loc.headers.size;
    let seg: number | null;
    let parsed: ParsedSegment | null = null;
    try {
      seg = yield* segmentOfTx(pending.base, pending.id, pending.loc, pin, Math.max(0, pending.low - 1), budget);
      if (seg !== null) {
        const needed = estimatedSegmentReads(pending.loc.diskSegSizes, seg);
        if (budget.left() < needed) {
          if (!progress && pending.loc.headers.size === headersBefore) {
            pending.pinsRemaining.shift();
            continue;
          }
          return { done: false };
        }
        parsed = yield* readSegment(pending.base, pending.id, pending.gen, seg, true, budget);
      }
    } catch (error) {
      if (error instanceof HistoryIoBudgetError) {
        if (!progress && pending.loc.headers.size === headersBefore) {
          pending.pinsRemaining.shift();
          continue;
        }
        return { done: false };
      }
      throw error;
    }
    progress = true;
    if (seg !== null && parsed) {
      pending.loc.headers.set(seg, parsed.header);
      replaySegment(replayView(), parsed, { state: false, rows: false, want: (tx) => tx === pin });
    }
    pending.pinsRemaining.shift();
  }

  // 3. Defer finalize while a save/resync is in flight (0 I/O; next call finalizes) or if superseded by adopt()/close().
  if (isSaving(pending.id)) return { done: false };
  if (isCurrent && !isCurrent()) return { done: false };

  const finalized = finalizeWindow(
    pending.id,
    pending.ctx,
    pending.turns,
    pending.turnBytes,
    pending.meters,
    pending.byteBudgetCut,
    pending.missingSegments,
  );
  const cursor = cursors.get(pending.id);
  if (cursor && cursor.gen === pending.gen) {
    const expectedPins = pending.ctx.pin.filter((tx) => tx < pending.ctx.from).length;
    const nextCtxTurns = new Map<number, ChatTurn>();
    for (const turn of finalized.turns) {
      if (typeof turn.tx === "number") {
        nextCtxTurns.set(turn.tx, cursor.state.ctxTurns.get(turn.tx) ?? turn);
      }
    }
    // Keep any turns appended since reopen (tx >= initialNextTx) already tracked in cursor.state.ctxTurns.
    for (const [tx, turn] of cursor.state.ctxTurns) {
      if (tx >= pending.initialNextTx && !nextCtxTurns.has(tx)) nextCtxTurns.set(tx, turn);
    }
    cursor.state = {
      ...cursor.state,
      ctxTurns: nextCtxTurns,
      hydrating: false,
      complete: !finalized.byteBudgetCut && pending.missingSegments.length === 0 && finalized.pins.length === expectedPins,
      loadedFrom: finalized.byteBudgetCut ? (finalized.kept[0] ?? pending.initialNextTx) : pending.ctx.from,
    };
  }
  return {
    done: true,
    turns: finalized.turns,
    ...(finalized.warnings.length ? { warnings: finalized.warnings } : {}),
  };
}

export function* load(id: string): HostIoSteps<History | null> {
  return (yield* loadSession(id, 0))?.history ?? null;
}

/** The persisted state of an open session; `adopt` makes it the save base when the caller switches to it. */
export function* peek(
  id: string,
): HostIoSteps<{ history: History; hydration?: PendingHydration; adopt: () => void } | null> {
  const loaded = yield* loadSession(id, 0);
  return loaded ? { history: loaded.history, hydration: loaded.hydration, adopt: loaded.adopt } : null;
}

/**
 * Loads a session from the tail of its log within `HISTORY_LOAD_IO_BUDGET`: the state from the newest checkpoint
 * plus the records after it, the newest `maxRows` rows of transcript, and as much of the model context (`ctx.from`
 * + `ctx.pin`) as fits the per-call I/O budget. If older context segments or pins remain, returns a resumable
 * `hydration` cursor to continue across `poll`/`pump` calls without narrowing `ctx`.
 */
export function* loadSession(id: string, maxRows = HISTORY_FIRST_PAGE_ROWS): HostIoSteps<LoadedHistory | null> {
  const read = yield* readLog(id, maxRows, true);
  if (!read) return null;
  return {
    history: read.history,
    records: read.records,
    nextTx: read.nextTx,
    ...(read.warnings?.length ? { warnings: read.warnings } : {}),
    ...(read.hydration ? { hydration: read.hydration } : {}),
    adopt: () => {
      unconfirmed.delete(id);
      if (!read.cursor) {
        cursors.delete(id);
        return;
      }
      // A save that ran while the log was read may be missing from it: re-read before the next save.
      if ((writeCounts.get(id) ?? 0) !== read.writes) read.cursor.broken = true;
      cursors.set(id, read.cursor);
    },
  };
}

function* readLog(
  id: string,
  maxRows: number,
  wait: boolean,
  opts?: { stateOnly?: boolean },
): HostIoSteps<ReadLog | null> {
  const base = yield* basePath(id, false);
  if (wait) yield* awaitSaves(id, base);
  const writes = writeCounts.get(id) ?? 0;
  const budget = new IoBudget(HISTORY_LOAD_IO_BUDGET, "locate");
  const loc = yield* locateLog(id, base, budget);
  if (!loc) return yield* loadLegacy(id, base, maxRows, writes, budget);

  const segments = new Map<number, ParsedSegment | null>();
  // A segment that exists but cannot be read stops the load: replaying past it would lose its state and reuse
  // its ordinals. A missing or invalid one is a hole.
  const read = function* (seg: number): HostIoSteps<ParsedSegment | null> {
    if (!segments.has(seg)) {
      const parsed = yield* readSegment(base, id, loc.gen, seg, true, budget);
      if (parsed) loc.headers.set(seg, parsed.header);
      segments.set(seg, parsed);
    }
    return segments.get(seg) ?? null;
  };

  // State: the newest valid checkpoint at or before the tail, then every record after it.
  // Any I/O budget exhaustion during state replay fails closed (`HistoryIoBudgetError`).
  budget.setStage("state");
  let start = loc.last;
  let ckpt: Record<string, unknown> | null = null;
  let ckptScanned = 0;
  for (;;) {
    const seg = yield* read(start);
    ckptScanned++;
    if (start === 0) break;
    const mayHaveCkpt = !loc.diskCkpts || loc.diskCkpts.size === 0 || loc.diskCkpts.has(start);
    if (seg?.header.ckpt && mayHaveCkpt) {
      ckpt = yield* readCheckpoint(base, id, loc.gen, start, budget);
      if (ckpt) break;
    }
    if (ckptScanned >= MAX_CKPT_SCAN_SEGMENTS) {
      throw new HistoryIoBudgetError("checkpoint", budget.limit, budget.used);
    }
    start--;
  }
  const r = newReplay(id);
  if (ckpt) applyCheckpoint(r, ckpt);
  for (let seg = start; seg <= loc.last; seg++) {
    const parsed = segments.get(seg);
    if (parsed) replaySegment(r, parsed, { state: true, rows: true });
  }

  // Context window and first page: read back from the tail while I/O budget remains; stop cleanly before any
  // half-read segment and hand off remaining older segments/pins via `PendingHydration`.
  budget.setStage("context");
  const inWindow = (tx: number) => tx >= r.ctx.from;
  let windowBytes = 0;
  for (const [tx, bytes] of r.turnBytes) if (inWindow(tx)) windowBytes += bytes;
  let rowsLoaded = r.records.reduce((n, record) => n + transcriptRowCount(record), 0);
  const pinsRemaining = opts?.stateOnly ? [] : r.ctx.pin.filter((pin) => pin < r.ctx.from && !r.turns.has(pin));
  const missingSegments: number[] = [];
  let low = start;
  let byteBudgetCut = false;
  if (!opts?.stateOnly) {
    while (low > 0) {
      const lowTx = segments.get(low)?.header.tx ?? loc.headers.get(low)?.tx ?? 0;
      const needWindow = lowTx > r.ctx.from;
      if (needWindow && windowBytes >= HISTORY_CONTEXT_LOAD_BYTES) byteBudgetCut = true;
      const wantMoreWindow = needWindow && !byteBudgetCut;
      const wantMoreRows = rowsLoaded < maxRows;
      if (!wantMoreWindow && !wantMoreRows) break;
      const nextSeg = low - 1;
      const needed = estimatedSegmentReads(loc.diskSegSizes, nextSeg);
      if (budget.left() < needed) break;
      let parsed: ParsedSegment | null;
      try {
        parsed = yield* read(nextSeg);
      } catch (error) {
        if (error instanceof HistoryIoBudgetError) break;
        throw error;
      }
      low = nextSeg;
      if (!parsed) {
        if (wantMoreWindow) {
          missingSegments.push(nextSeg);
          break;
        }
        continue;
      }
      const beforeRecords = r.records.length;
      const prevTurnCount = r.turnBytes.size;
      const seenTurns = prevTurnCount > 0 ? new Set(r.turnBytes.keys()) : null;
      replaySegment(r, parsed, { state: false, rows: true });
      if (r.turnBytes.size > prevTurnCount) {
        for (const [tx, bytes] of r.turnBytes) {
          if ((!seenTurns || !seenTurns.has(tx)) && inWindow(tx)) windowBytes += bytes;
        }
      }
      for (let i = beforeRecords; i < r.records.length; i++) {
        rowsLoaded += transcriptRowCount(r.records[i]);
      }
    }

    // Only begin loading pinned turns once the contiguous window itself is complete (or cut/stopped at missing segment).
    const lowTxAfter = segments.get(low)?.header.tx ?? loc.headers.get(low)?.tx ?? 0;
    const windowDone = low === 0 || lowTxAfter <= r.ctx.from || byteBudgetCut || missingSegments.length > 0;
    if (windowDone) {
      while (pinsRemaining.length > 0) {
        const pin = pinsRemaining[0];
        if (r.turns.has(pin)) {
          pinsRemaining.shift();
          continue;
        }
        if (budget.left() < 2) break;
        let seg: number | null;
        let parsed: ParsedSegment | null = null;
        try {
          seg = yield* segmentOfTx(base, id, loc, pin, Math.max(0, low - 1), budget);
          if (seg !== null) {
            const needed = estimatedSegmentReads(loc.diskSegSizes, seg);
            if (budget.left() < needed) break;
            parsed = yield* read(seg);
          }
        } catch (error) {
          if (error instanceof HistoryIoBudgetError) break;
          throw error;
        }
        if (seg !== null && parsed) {
          replaySegment(r, parsed, { state: false, rows: false, want: (tx) => tx === pin });
        }
        pinsRemaining.shift();
      }
    }
  }

  const lowTxFinal = segments.get(low)?.header.tx ?? loc.headers.get(low)?.tx ?? 0;
  const moreWindowNeeded =
    !opts?.stateOnly && low > 0 && lowTxFinal > r.ctx.from && !byteBudgetCut && missingSegments.length === 0;
  const morePinsNeeded = !opts?.stateOnly && pinsRemaining.length > 0;
  const hydrating = moreWindowNeeded || morePinsNeeded;

  let turns: ChatTurn[];
  let byteWarning: string | undefined;
  let missingWarnings: string[] = [];
  let finalByteCut = false;
  let loadedFrom = r.ctx.from;
  let complete = false;
  if (hydrating) {
    // Still hydrating across calls: hold the loaded tail turns without narrowing `ctx.from` or emitting a warning.
    const partialWindow = [...r.turns.keys()].filter(inWindow).sort((a, b) => a - b);
    const loadedPins = r.ctx.pin.filter((tx) => tx < r.ctx.from && r.turns.has(tx));
    turns = contextTurns(r, [...loadedPins, ...partialWindow]);
  } else {
    const finalized = finalizeWindow(id, r.ctx, r.turns, r.turnBytes, r.meters, byteBudgetCut, missingSegments);
    turns = finalized.turns;
    finalByteCut = finalized.byteBudgetCut;
    missingWarnings = missingSegments.map((seg) => missingSegmentWarning(id, seg));
    byteWarning = finalByteCut ? finalized.warnings[finalized.warnings.length - 1] : undefined;
    loadedFrom = finalByteCut ? (finalized.kept[0] ?? r.nextTx) : r.ctx.from;
    complete =
      !finalByteCut &&
      missingSegments.length === 0 &&
      finalized.pins.length === r.ctx.pin.filter((tx) => tx < r.ctx.from).length;
  }

  finishReplay(r);
  const h = r.h;
  h.turns = turns;
  validated(id, h);
  // A measured occupancy described the prompt of a past request; a loaded session re-estimates its own.
  if (h.occupancy) h.occupancy = { ...h.occupancy, measured: false };
  // Records are written ahead of the state that counts them: rows never reuse a sequence number on disk.
  let nextRow = h.nextRow ?? 0;
  for (const turn of r.turns.values()) if (turn.rowSeq !== undefined && turn.rowSeq >= nextRow) nextRow = turn.rowSeq + 1;
  for (const event of r.events) if (event.seq >= nextRow) nextRow = event.seq + 1;
  if (nextRow > (h.nextRow ?? 0)) h.nextRow = nextRow;

  const inboundSnap = snapshotInbound(h.inbound);
  const state: PersistedState = {
    profileRef: h.profile,
    profileJson: JSON.stringify(h.profile),
    run: h.run,
    nextRow: h.nextRow,
    occupancyJson: JSON.stringify(h.occupancy),
    taskResultRef: h.taskResult,
    taskResultJson: JSON.stringify(h.taskResult),
    compactionRef: h.compaction,
    compactionJson: JSON.stringify(h.compaction),
    inbound: h.inbound,
    inboundFields: shallowFields(h.inbound),
    ...inboundSnap,
    ctx: r.ctx,
    ctxTurns: new Map(turns.map((turn) => [turn.tx!, turn])),
    complete,
    ...(hydrating ? { hydrating: true } : {}),
    loadedFrom,
    usage: (h.usage ?? []).slice(),
    events: (h.events ?? []).slice(),
    ledger: new Map(Object.keys(h.ledger).map((key) => [key, h.ledger[key]])),
    fps: (h.callFingerprints ?? []).map(({ id: fpId, argsDigest, state: fpState }) => ({ id: fpId, argsDigest, state: fpState })),
    nextTx: r.nextTx,
  };
  const tail = segments.get(loc.last) ?? null;
  const cursor: LogCursor = {
    base,
    gen: loc.gen,
    seg: loc.last,
    segBytes: tail?.bytes ?? 0,
    // A tail read whole and ending in a complete line is the rewrite base on hosts without appendFile.
    ...(canAppend() || !tail || tail.torn ? {} : { tail: tail.text }),
    // After a torn, partly read or unread tail a save opens a new segment: never append to or rewrite it.
    rotate: !tail || tail.torn,
    headers: loc.headers,
    diskSegSizes: loc.diskSegSizes,
    state,
  };
  const replayed = r.records.slice();

  const answered = h.turns.length;
  recover(h);
  // Results recovered for unanswered calls are new transcript entries: they show as the newest rows.
  for (const turn of h.turns.slice(answered)) r.records.push({ turn });
  if (byteWarning) {
    const seq = h.nextRow ?? 0;
    h.nextRow = seq + 1;
    const event: PersistedTimelineEvent = {
      id: `row_${id}_${seq}`,
      type: "system",
      content: byteWarning,
      systemSubtype: "warning",
      seq,
    };
    appendPersistedEvent(h, event);
    r.records.push({ event });
  }
  r.records.sort((a, b) => recordTx(a) - recordTx(b));
  const hydration: PendingHydration | undefined = hydrating
    ? {
        id,
        base,
        gen: loc.gen,
        loc,
        ctx: r.ctx,
        initialNextTx: r.nextTx,
        low,
        windowBytes,
        turns: r.turns,
        turnBytes: r.turnBytes,
        meters: r.meters,
        pinsRemaining,
        missingSegments,
        byteBudgetCut,
      }
    : undefined;
  return {
    history: h,
    records: newestRecords(r.records, maxRows),
    replayed,
    nextTx: r.nextTx,
    ...(missingWarnings.length ? { warnings: missingWarnings } : {}),
    ...(hydration ? { hydration } : {}),
    cursor,
    writes,
  };
}

/** Pre-0.2.10 (version 3) log: replayed within the load I/O budget (fails closed on budget exhaustion). */
function* loadLegacy(
  id: string,
  base: string,
  maxRows: number,
  writes: number,
  budget?: IoBudget,
): HostIoSteps<ReadLog | null> {
  budget?.setStage("legacy");
  const legacyPath = legacySegmentPath(base, 0);
  const first = yield* readExisting(legacyPath, () => readWhole(legacyPath, budget), budget);
  if (first === null) return null;
  const raws = [first.text];
  const header = parseHeader(first.text);
  if (!header) throw new Error("invalid persisted history");
  if (header.v !== LEGACY_HISTORY_VERSION) {
    throw new Error(`unsupported persisted history version: ${String(header.v)} (expected ${HISTORY_VERSION})`);
  }
  if (header.id !== id || header.seg !== 0 || typeof header.gen !== "string") throw new Error("invalid persisted history");
  const listedSegs = (yield* listSessionFiles(base, budget)).legacy;
  const maxListed = listedSegs.length ? listedSegs[listedSegs.length - 1] : undefined;
  for (let seg = 1; ; seg++) {
    if (maxListed !== undefined && seg > maxListed) break;
    const raw = yield* readWhole(legacySegmentPath(base, seg), budget);
    const next = raw === null ? null : parseHeader(raw.text);
    if (!next || next.v !== LEGACY_HISTORY_VERSION || next.id !== id || next.gen !== header.gen || next.seg !== seg) break;
    raws.push(raw!.text);
  }
  const h = validated(id, legacyReplay(id, raws));
  if (h.occupancy) h.occupancy = { ...h.occupancy, measured: false };
  recover(h);
  const merged = mergeBySeq(h.turns, h.events ?? []);
  return { history: h, records: newestRecords(merged, maxRows), replayed: [], nextTx: merged.length, writes };
}

function keepRanges<T>(list: T[], ranges: unknown): T[] | null {
  if (!Array.isArray(ranges)) return null;
  const kept: T[] = [];
  let last = 0;
  for (const range of ranges) {
    if (!Array.isArray(range) || range.length !== 2) return null;
    const [start, end] = range as unknown[];
    if (!Number.isInteger(start) || !Number.isInteger(end) || (start as number) < last || (end as number) <= (start as number) || (end as number) > list.length) {
      return null;
    }
    for (let i = start as number; i < (end as number); i++) kept.push(list[i]);
    last = end as number;
  }
  return kept;
}

/** Replays a version-3 log generation; corrupt lines and invalid records are skipped and logged. */
function legacyReplay(id: string, segments: string[]): History {
  const h = { version: HISTORY_VERSION, id, turns: [], ledger: {}, callFingerprints: [], run: 0 } as unknown as History;
  let usage: CompletedUsage[] = [];
  let events: PersistedTimelineEvent[] = [];
  let fpIndex = new Map<string, number>();
  segments.forEach((raw, s) => {
    const where = `legacy segment ${s}`;
    const skip = (record: Record<string, unknown>) => logWarning(`skipped an invalid ${String(record.t)} record in ${where}`);
    for (const r of parseLines(raw, where).records) {
      switch (r.t) {
        case "profile":
          if (!isObject(r.profile)) skip(r);
          else h.profile = r.profile as unknown as Profile;
          break;
        case "state":
          if (r.unset !== undefined && (!Array.isArray(r.unset) || r.unset.some((key) => !STATE_KEYS.some((allowed) => allowed === key)))) {
            skip(r);
            break;
          }
          for (const key of STATE_KEYS) {
            if (Object.prototype.hasOwnProperty.call(r, key)) (h as unknown as Record<string, unknown>)[key] = r[key];
          }
          for (const key of (r.unset as string[] | undefined) ?? []) delete (h as unknown as Record<string, unknown>)[key];
          break;
        case "compaction":
          if (r.compaction === null) delete h.compaction;
          else if (isObject(r.compaction)) h.compaction = r.compaction as unknown as CompactionState;
          else skip(r);
          break;
        case "keep": {
          const lists: Record<string, unknown[]> = { turns: h.turns, usage, events, fps: h.callFingerprints! };
          const list = typeof r.list === "string" ? lists[r.list] : undefined;
          const kept = list ? keepRanges(list, r.ranges) : null;
          if (!kept) {
            skip(r);
            break;
          }
          if (r.list === "turns") h.turns = kept as ChatTurn[];
          else if (r.list === "usage") usage = kept as CompletedUsage[];
          else if (r.list === "events") events = kept as PersistedTimelineEvent[];
          else {
            h.callFingerprints = kept as CallFingerprint[];
            fpIndex = new Map(h.callFingerprints.map((fp, i) => [fp.id, i]));
          }
          break;
        }
        case "turn":
          if (!isObject(r.turn)) skip(r);
          else h.turns.push(r.turn as unknown as ChatTurn);
          break;
        case "usage":
          if (!isObject(r.usage)) skip(r);
          else usage.push(r.usage as unknown as CompletedUsage);
          break;
        case "event":
          if (!isObject(r.event)) skip(r);
          else events.push(r.event as unknown as PersistedTimelineEvent);
          break;
        case "ledger":
          if (typeof r.id !== "string") skip(r);
          else if (r.del === true) delete h.ledger[r.id];
          else if (isObject(r.rec)) setLedger(h, r.id, r.rec as unknown as CallRecord);
          else skip(r);
          break;
        case "fp": {
          const fp = r.fp as CallFingerprint;
          if (!isObject(fp) || typeof fp.id !== "string") {
            skip(r);
            break;
          }
          const at = fpIndex.get(fp.id);
          if (at === undefined) {
            fpIndex.set(fp.id, h.callFingerprints!.length);
            h.callFingerprints!.push(fp);
          } else h.callFingerprints![at] = fp;
          break;
        }
        default:
          skip(r);
      }
    }
  });
  if (usage.length) h.usage = usage.slice(-PERSISTED_USAGE_LIMIT);
  if (events.length) h.events = events.slice(-MAX_PERSISTED_EVENTS);
  return h;
}

/** Test seam: replays raw segment texts (index = segment number) from segment 0 without host IO. */
export function decodeHistoryLog(id: string, raws: (string | null)[]): History | null {
  const decoded = decodeLog(id, raws);
  return decoded ? decoded.history : null;
}

/** Test seam: every turn the log's transcript holds, ordinal order (the stored transcript, not the context). */
export function decodeTranscript(id: string, raws: (string | null)[]): ChatTurn[] {
  const decoded = decodeLog(id, raws);
  return decoded ? decoded.transcript : [];
}

function decodeLog(id: string, raws: (string | null)[]): { history: History; transcript: ChatTurn[] } | null {
  const first = raws[0];
  if (first === null || first === undefined) return null;
  const header = parseHeader(first);
  if (!header) throw new Error("invalid persisted history");
  if (header.v === LEGACY_HISTORY_VERSION) {
    const legacy: string[] = [first];
    for (let seg = 1; seg < raws.length; seg++) {
      const next = raws[seg] ? parseHeader(raws[seg]!) : null;
      if (!next || next.gen !== header.gen || next.seg !== seg) break;
      legacy.push(raws[seg]!);
    }
    const h = validated(id, legacyReplay(id, legacy));
    return { history: h, transcript: h.turns.slice() };
  }
  if (header.v !== HISTORY_VERSION) {
    throw new Error(`unsupported persisted history version: ${String(header.v)} (expected ${HISTORY_VERSION})`);
  }
  if (header.id !== id || header.seg !== 0 || typeof header.gen !== "string") throw new Error("invalid persisted history");
  const r = newReplay(id);
  for (let seg = 0; seg < raws.length; seg++) {
    const raw = raws[seg];
    const segHeader = raw ? parseHeader(raw) : null;
    if (!segHeader || segHeader.gen !== header.gen || segHeader.seg !== seg || !isOrdinal(segHeader.tx)) break;
    const parsed = parseLines(raw!, `segment ${seg}`);
    replaySegment(r, {
      header: segHeader as unknown as SegmentHeader,
      records: parsed.records,
      sizes: parsed.sizes,
      bytes: 0,
      text: "",
      torn: parsed.torn,
    }, { state: true, rows: false });
  }
  const all = [...r.turns.keys()].sort((a, b) => a - b);
  const pins = new Set(r.ctx.pin);
  const turns = contextTurns(r, all.filter((tx) => tx >= r.ctx.from || pins.has(tx)));
  finishReplay(r);
  r.h.turns = turns;
  return { history: validated(id, r.h), transcript: all.map((tx) => r.turns.get(tx)!) };
}

/**
 * Up to `maxRows` rows of records strictly older than `beforeTx`, oldest first. A `gen` (from a cursor handed out
 * earlier) must name the live log generation and `beforeTx` lie within it, or the cursor is invalid. A segment
 * that cannot be read ends the page early with a cursor that retries it.
 */
export function* readTranscriptPage(
  id: string,
  beforeTx: number,
  maxRows: number,
  gen?: string,
): HostIoSteps<{ records: TranscriptRecord[]; cursor: number | null; gen: string }> {
  const cursor = cursors.get(id);
  if (!cursor) throw new Error("session is not open");
  if (gen !== undefined && (gen !== cursor.gen || !isOrdinal(beforeTx) || beforeTx > cursor.state.nextTx)) {
    throw new Error("invalid cursor");
  }
  if (!isOrdinal(beforeTx) || beforeTx === 0) return { records: [], cursor: null, gen: cursor.gen };
  const budget = new IoBudget(HISTORY_PAGE_IO_BUDGET, "page");
  const loc: LogLocation = {
    gen: cursor.gen,
    last: cursor.seg,
    headers: cursor.headers,
    diskSegSizes: cursor.diskSegSizes,
  };
  let seg = yield* segmentOfTx(cursor.base, id, loc, beforeTx - 1, cursor.seg, budget);
  const collected: TranscriptRecord[] = [];
  let rows = 0;
  let full = false;
  let retry: number | null = null;
  let emptyStreak = 0;
  let earliestSeenTx = beforeTx;
  let progress = false;
  while (seg !== null && seg >= 0 && !full) {
    let records: TranscriptRecord[];
    let segStartTx: number | undefined;
    if (cursor.page?.seg === seg) {
      records = cursor.page.records;
      segStartTx = cursor.headers.get(seg)?.tx;
    } else {
      const needed = estimatedSegmentReads(cursor.diskSegSizes, seg);
      if (budget.left() < needed) {
        if (!progress && collected.length === 0) throw new HistoryIoBudgetError("page", budget.limit, budget.used);
        retry = collected.length ? recordTx(collected[collected.length - 1]) : earliestSeenTx;
        break;
      }
      let parsed: ParsedSegment | null;
      try {
        parsed = yield* readSegment(cursor.base, id, cursor.gen, seg, false, budget);
      } catch (error) {
        if (error instanceof HistoryIoBudgetError) {
          if (!progress && collected.length === 0) throw error;
          retry = collected.length ? recordTx(collected[collected.length - 1]) : earliestSeenTx;
          break;
        }
        throw error;
      }
      if (!parsed) {
        // Unreadable now (a host error or a missing file): what was read so far, and a cursor that retries here.
        retry = collected.length ? recordTx(collected[collected.length - 1]) : earliestSeenTx;
        break;
      }
      cursor.headers.set(seg, parsed.header);
      segStartTx = parsed.header.tx;
      const r = newReplay(id);
      replaySegment(r, parsed, { state: false, rows: true });
      records = r.records.sort((a, b) => recordTx(a) - recordTx(b));
      if (seg !== cursor.seg) cursor.page = { seg, records };
    }
    progress = true;
    let addedHere = 0;
    for (let i = records.length - 1; i >= 0; i--) {
      const record = records[i];
      if (recordTx(record) >= beforeTx) continue;
      const n = transcriptRowCount(record);
      if (collected.length && rows + n > maxRows) {
        full = true;
        break;
      }
      collected.push(record);
      rows += n;
      addedHere++;
    }
    if (segStartTx !== undefined && segStartTx < earliestSeenTx) earliestSeenTx = segStartTx;
    if (full || seg === 0) break;
    if (addedHere === 0 && segStartTx !== undefined && segStartTx > 0) {
      // Skip arbitrarily long runs of zero-turn segments via header binary search.
      emptyStreak++;
      if (emptyStreak >= 2 && budget.left() >= 2) {
        try {
          const jumpTo = yield* segmentOfTx(cursor.base, id, loc, segStartTx - 1, seg - 1, budget);
          seg = jumpTo !== null && jumpTo < seg ? jumpTo : seg - 1;
        } catch (error) {
          if (error instanceof HistoryIoBudgetError) {
            retry = collected.length ? recordTx(collected[collected.length - 1]) : earliestSeenTx;
            break;
          }
          throw error;
        }
        emptyStreak = 0;
        continue;
      }
    } else {
      emptyStreak = 0;
    }
    seg--;
  }
  collected.reverse();
  if (retry !== null) return { records: collected, cursor: retry > 0 ? retry : null, gen: cursor.gen };
  const oldest = collected.length ? recordTx(collected[0]) : 0;
  return { records: collected, cursor: oldest > 0 ? oldest : null, gen: cursor.gen };
}

function validated(id: string, h: History): History {
  if (
    h.id !== id ||
    !Array.isArray(h.turns) ||
    !h.ledger ||
    typeof h.ledger !== "object" ||
    Array.isArray(h.ledger) ||
    !h.profile
  ) {
    throw new Error("invalid persisted history");
  }
  validateFingerprints(h.callFingerprints);
  if (h.profile.context !== undefined) {
    if (typeof h.profile.context === "string") {
      if (h.profile.context.length > 16384) throw new Error("invalid persisted history context");
    } else {
      validateSpecializationContext(h.profile.context);
    }
  }
  if (h.events !== undefined && !Array.isArray(h.events)) {
    throw new Error("invalid persisted history events");
  }
  return h;
}
