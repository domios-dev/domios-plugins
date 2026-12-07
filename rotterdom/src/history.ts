import { stateDir } from "../../shared/src/host-paths";
import type { AgentTaskResult, ChatTimelineMarker, HostIoSteps, UsageTokens } from "@codeterm/plugin-sdk";
import type { ChatTurn, ContextMode, Profile } from "./types";
import type { InboundState } from "./inbound";
import { canonicalToolArgs, isEffectful } from "./toolspec";
import {
  buildExternalPluginArgs,
  parseExternalToolRef,
  validateSpecializationContext,
} from "./specializations";

export const HISTORY_VERSION = 3 as const;
/** Host bounded-read ceiling; every log segment and every checkpoint stays strictly below it. */
export const HISTORY_STORAGE_LIMIT = 1024 * 1024;
/** Saves rewrite only the tail segment, so one save writes at most this much plus its own delta. */
export const HISTORY_SEGMENT_BYTES = 128 * 1024;
export const HISTORY_MAX_SEGMENTS = 64;
const LOG_COMPACT_MIN_BYTES = 512 * 1024;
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
  constructor() {
    super("call ledger fingerprint limit reached; open a fresh session");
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
  const encoded = unescape(encodeURIComponent(text));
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

function byteLength(text: string): number {
  return unescape(encodeURIComponent(text)).length;
}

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
  if (fingerprints.length + toFold.length > fingerprintLimit) {
    throw new CallLedgerLimitError();
  }

  if (toFold.length > 0) {
    if (!history.callFingerprints) history.callFingerprints = [];
    for (const key of toFold) {
      const rec = history.ledger[key];
      history.callFingerprints.push({
        id: key,
        argsDigest: digestCallSignature(rec.signature),
        state: rec.state === "completed" ? "settled" : "uncertain",
      });
      delete history.ledger[key];
    }
  }

  history.ledger[id] = { signature, state: "claimed" };
  return null;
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

/** Returns the segment base path; segment 0 is `<base>.jsonl`, later segments `<base>.<n>.jsonl`. */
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
  return seg === 0 ? `${base}.jsonl` : `${base}.${seg}.jsonl`;
}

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
 * Session history is an append-only JSONL log. Each line is one record:
 *
 *   header     {t,v,id,gen,seg}      first line of every segment; `gen` names the checkpoint it extends
 *   profile    {t,profile}           the session profile (on create and whenever it changes)
 *   state      {t,run?,nextRow?,occupancy?,taskResult?,inbound?,unset?}
 *   compaction {t,compaction|null}   compaction state and summary
 *   keep       {t,list,ranges}       a list kept only these index ranges (compaction, eviction, usage/event caps)
 *   turn       {t,turn}              one appended ChatTurn
 *   usage      {t,usage}             one completed usage record
 *   event      {t,event}             one persisted timeline event
 *   ledger     {t,id,rec|del}        call-ledger claim / completion / fold
 *   fp         {t,fp}                call fingerprint insert or state change
 *
 * The host offers no append primitive, so a log is a chain of segment files written with
 * writeFileAtomic: a save rewrites only the bounded tail segment (or starts the next one), making
 * its cost independent of session length. When the log outgrows twice its last checkpoint a save
 * writes a fresh checkpoint (the full state as the same records) into segment 0 under a new `gen`;
 * stale later segments then stop matching and are never replayed. A failed write forgets the
 * cursor, so the next save checkpoints from scratch whatever the disk holds.
 */

type ListName = "turns" | "usage" | "events" | "fps";
type Ranges = [number, number][];
const STATE_KEYS = ["run", "nextRow", "occupancy", "taskResult", "inbound"] as const;
type StateKey = (typeof STATE_KEYS)[number];

interface FingerprintSnapshot {
  id: string;
  argsDigest: string;
  state: CallFingerprint["state"];
}

/** What the log on disk replays to, held by reference so a save can find its delta without serializing history. */
interface PersistedState {
  profileJson?: string;
  run?: number;
  nextRow?: number;
  occupancyJson?: string;
  taskResultJson?: string;
  compactionJson?: string;
  inbound?: InboundState;
  inboundFields?: Map<string, unknown>;
  turns: ChatTurn[];
  usage: CompletedUsage[];
  events: PersistedTimelineEvent[];
  ledger: Map<string, CallRecord>;
  fps: FingerprintSnapshot[];
}

interface LogCursor {
  gen: string;
  seg: number;
  tail: string;
  tailBytes: number;
  logBytes: number;
  checkpointBytes: number;
  state: PersistedState;
}

const cursors = new Map<string, LogCursor>();
let generation = 0;

function emptyState(): PersistedState {
  return { turns: [], usage: [], events: [], ledger: new Map(), fps: [] };
}

function line(record: Record<string, unknown>): string {
  return `${JSON.stringify(record)}\n`;
}

function headerLine(id: string, gen: string, seg: number): string {
  return line({ t: "header", v: HISTORY_VERSION, id, gen, seg });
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

/** Splits `cur` into index ranges kept from `prev` (null when all of `prev` is an untouched prefix) plus appended items. */
function listDelta<T>(prev: readonly T[], cur: readonly T[]): { ranges: Ranges | null; added: T[] } {
  if (cur.length >= prev.length) {
    let i = 0;
    while (i < prev.length && cur[i] === prev[i]) i++;
    if (i === prev.length) return { ranges: null, added: cur.slice(i) };
  }
  const index = new Map<T, number>();
  prev.forEach((item, i) => {
    if (!index.has(item)) index.set(item, i);
  });
  const ranges: Ranges = [];
  let last = -1;
  let k = 0;
  for (; k < cur.length; k++) {
    const at = index.get(cur[k]);
    if (at === undefined || at <= last) break;
    const range = ranges[ranges.length - 1];
    if (range && range[1] === at) range[1] = at + 1;
    else ranges.push([at, at + 1]);
    last = at;
  }
  return { ranges, added: cur.slice(k) };
}

function diffList<T>(
  name: ListName,
  record: "turn" | "usage" | "event",
  prev: T[],
  cur: readonly T[],
  out: string[],
): () => T[] {
  const { ranges, added } = listDelta(prev, cur);
  if (ranges) out.push(line({ t: "keep", list: name, ranges }));
  for (const item of added) out.push(line({ t: record, [record]: item }));
  if (ranges) return () => cur.slice();
  if (!added.length) return () => prev;
  return () => {
    for (const item of added) prev.push(item);
    return prev;
  };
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
  if (!prefix) out.push(line({ t: "keep", list: "fps", ranges: [] }));
  let changed = !prefix;
  for (let i = 0; i < cur.length; i++) {
    if (prefix && i < prev.length && cur[i].state === prev[i].state) continue;
    const { id, argsDigest, state } = cur[i];
    out.push(line({ t: "fp", fp: { id, argsDigest, state } }));
    changed = true;
  }
  return changed ? () => cur.map(({ id, argsDigest, state }) => ({ id, argsDigest, state })) : () => prev;
}

/** Records that turn the persisted state into `h`, and the persisted state to adopt once they are durable. */
function diff(prev: PersistedState, h: History): { lines: string[]; commit: () => PersistedState } {
  const out: string[] = [];

  const profileJson = JSON.stringify(h.profile);
  if (profileJson !== prev.profileJson) out.push(`{"t":"profile","profile":${profileJson}}\n`);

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
  const taskResultJson = JSON.stringify(h.taskResult);
  if (taskResultJson !== prev.taskResultJson) assign("taskResult", h.taskResult);
  const inboundSame = sameShallow(h.inbound, prev.inbound, prev.inboundFields);
  if (!inboundSame) assign("inbound", h.inbound);
  if (Object.keys(set).length || unset.length) out.push(line({ t: "state", ...set, ...(unset.length ? { unset } : {}) }));

  const compactionJson = JSON.stringify(h.compaction);
  if (compactionJson !== prev.compactionJson) out.push(`{"t":"compaction","compaction":${compactionJson ?? "null"}}\n`);

  const turns = diffList("turns", "turn", prev.turns, h.turns, out);
  const ledger = diffLedger(prev.ledger, h.ledger, out);
  const fps = diffFingerprints(prev.fps, h.callFingerprints ?? [], out);
  const usage = diffList("usage", "usage", prev.usage, h.usage ?? [], out);
  const events = diffList("events", "event", prev.events, h.events ?? [], out);

  return {
    lines: out,
    commit: () => ({
      profileJson,
      run: h.run,
      nextRow: h.nextRow,
      occupancyJson,
      taskResultJson,
      compactionJson,
      inbound: h.inbound,
      inboundFields: inboundSame ? prev.inboundFields : shallowFields(h.inbound),
      turns: turns(),
      ledger,
      fps: fps(),
      usage: usage(),
      events: events(),
    }),
  };
}

function stateOf(h: History): PersistedState {
  return {
    profileJson: JSON.stringify(h.profile),
    run: h.run,
    nextRow: h.nextRow,
    occupancyJson: JSON.stringify(h.occupancy),
    taskResultJson: JSON.stringify(h.taskResult),
    compactionJson: JSON.stringify(h.compaction),
    inbound: h.inbound,
    inboundFields: shallowFields(h.inbound),
    turns: h.turns.slice(),
    usage: (h.usage ?? []).slice(),
    events: (h.events ?? []).slice(),
    ledger: new Map(Object.keys(h.ledger).map((key) => [key, h.ledger[key]])),
    fps: (h.callFingerprints ?? []).map(({ id, argsDigest, state }) => ({ id, argsDigest, state })),
  };
}

function newGeneration(): string {
  generation = (generation + 1) % 0x7fffffff;
  return `${host.unixNowMs().toString(36)}-${generation.toString(36)}-${Math.floor(Math.random() * 0x7fffffff).toString(36)}`;
}

function* writeSegment(id: string, target: string, contents: string): HostIoSteps<void> {
  let written = false;
  try {
    written = yield* host.io.fs.writeFileAtomic(target, contents);
  } finally {
    // The outcome on disk is unknown after a failure; the next save rewrites a full checkpoint.
    if (!written) cursors.delete(id);
  }
  if (!written) throw new Error("history persistence failed; execution stopped");
}

/** Full state as one fresh log generation in segment 0. */
export function encodeHistoryLog(history: History, gen = newGeneration()): { text: string; commit: () => PersistedState } {
  const delta = diff(emptyState(), history);
  return { text: headerLine(history.id, gen, 0) + delta.lines.join(""), commit: delta.commit };
}

function* checkpoint(history: History, base: string): HostIoSteps<void> {
  const gen = newGeneration();
  const { text, commit } = encodeHistoryLog(history, gen);
  const bytes = byteLength(text);
  if (bytes >= HISTORY_STORAGE_LIMIT) throw new Error("history exceeds storage limit");
  yield* writeSegment(history.id, segmentPath(base, 0), text);
  cursors.set(history.id, { gen, seg: 0, tail: text, tailBytes: bytes, logBytes: bytes, checkpointBytes: bytes, state: commit() });
}

export function* save(history: History): HostIoSteps<void> {
  const base = yield* basePath(history.id);
  const cursor = cursors.get(history.id);
  if (cursor) {
    const delta = diff(cursor.state, history);
    if (!delta.lines.length) return;
    const text = delta.lines.join("");
    const bytes = byteLength(text);
    const compactAt = Math.max(LOG_COMPACT_MIN_BYTES, 2 * cursor.checkpointBytes);
    const roll = cursor.tailBytes + bytes > HISTORY_SEGMENT_BYTES;
    const seg = roll ? cursor.seg + 1 : cursor.seg;
    const head = roll ? headerLine(history.id, cursor.gen, seg) : "";
    const headBytes = roll ? byteLength(head) : 0;
    const contentBytes = (roll ? headBytes : cursor.tailBytes) + bytes;
    if (cursor.logBytes + headBytes + bytes <= compactAt && seg < HISTORY_MAX_SEGMENTS && contentBytes < HISTORY_STORAGE_LIMIT) {
      const contents = (roll ? head : cursor.tail) + text;
      yield* writeSegment(history.id, segmentPath(base, seg), contents);
      cursors.set(history.id, {
        ...cursor,
        seg,
        tail: contents,
        tailBytes: contentBytes,
        logBytes: cursor.logBytes + headBytes + bytes,
        state: delta.commit(),
      });
      return;
    }
  }
  yield* checkpoint(history, base);
}

/** Drops the in-memory log cursor of a closed session; a later save starts from a checkpoint. */
export function forget(id: string): void {
  cursors.delete(id);
}

interface SegmentHeader {
  v: unknown;
  id: unknown;
  gen: unknown;
  seg: unknown;
}

function segmentHeader(raw: string): SegmentHeader | null {
  const end = raw.indexOf("\n");
  if (end < 0) return null;
  try {
    const record = JSON.parse(raw.slice(0, end)) as { t?: unknown } & SegmentHeader;
    return record && typeof record === "object" && record.t === "header" ? record : null;
  } catch {
    return null;
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function keepRanges<T>(list: T[], ranges: unknown): T[] {
  if (!Array.isArray(ranges)) throw new Error("invalid persisted history");
  const kept: T[] = [];
  let last = 0;
  for (const range of ranges) {
    if (!Array.isArray(range) || range.length !== 2) throw new Error("invalid persisted history");
    const [start, end] = range as unknown[];
    if (!Number.isInteger(start) || !Number.isInteger(end) || (start as number) < last || (end as number) <= (start as number) || (end as number) > list.length) {
      throw new Error("invalid persisted history");
    }
    for (let i = start as number; i < (end as number); i++) kept.push(list[i]);
    last = end as number;
  }
  return kept;
}

/** Replays the segments of one log generation; an unterminated final line (an interrupted write) is ignored. */
function replay(id: string, segments: string[]): { history: History; tail: string } {
  const h = { version: HISTORY_VERSION, id, turns: [], ledger: {}, callFingerprints: [], run: 0 } as unknown as History;
  let usage: CompletedUsage[] = [];
  let events: PersistedTimelineEvent[] = [];
  let fpIndex = new Map<string, number>();
  let tail = "";
  segments.forEach((raw, s) => {
    const lines = raw.split("\n");
    const complete = lines.length - 1;
    for (let j = 1; j < complete; j++) {
      let r: Record<string, unknown>;
      try {
        r = JSON.parse(lines[j]);
      } catch {
        throw new Error("invalid persisted history");
      }
      if (!isObject(r)) throw new Error("invalid persisted history");
      switch (r.t) {
        case "profile":
          if (!isObject(r.profile)) throw new Error("invalid persisted history");
          h.profile = r.profile as unknown as Profile;
          break;
        case "state":
          for (const key of STATE_KEYS) {
            if (Object.prototype.hasOwnProperty.call(r, key)) (h as unknown as Record<string, unknown>)[key] = r[key];
          }
          if (r.unset !== undefined) {
            if (!Array.isArray(r.unset)) throw new Error("invalid persisted history");
            for (const key of r.unset) {
              if (!STATE_KEYS.some((allowed) => allowed === key)) throw new Error("invalid persisted history");
              delete (h as unknown as Record<string, unknown>)[key as string];
            }
          }
          break;
        case "compaction":
          if (r.compaction === null) delete h.compaction;
          else if (isObject(r.compaction)) h.compaction = r.compaction as unknown as CompactionState;
          else throw new Error("invalid persisted history");
          break;
        case "keep":
          if (r.list === "turns") h.turns = keepRanges(h.turns, r.ranges);
          else if (r.list === "usage") usage = keepRanges(usage, r.ranges);
          else if (r.list === "events") events = keepRanges(events, r.ranges);
          else if (r.list === "fps") {
            h.callFingerprints = keepRanges(h.callFingerprints!, r.ranges);
            fpIndex = new Map(h.callFingerprints.map((fp, i) => [fp.id, i]));
          } else throw new Error("invalid persisted history");
          break;
        case "turn":
          if (!isObject(r.turn)) throw new Error("invalid persisted history");
          h.turns.push(r.turn as unknown as ChatTurn);
          break;
        case "usage":
          if (!isObject(r.usage)) throw new Error("invalid persisted history");
          usage.push(r.usage as unknown as CompletedUsage);
          break;
        case "event":
          if (!isObject(r.event)) throw new Error("invalid persisted history");
          events.push(r.event as unknown as PersistedTimelineEvent);
          break;
        case "ledger":
          if (typeof r.id !== "string") throw new Error("invalid persisted history");
          if (r.del === true) delete h.ledger[r.id];
          else if (isObject(r.rec)) {
            Object.defineProperty(h.ledger, r.id, { value: r.rec, enumerable: true, writable: true, configurable: true });
          } else throw new Error("invalid persisted history");
          break;
        case "fp": {
          const fp = r.fp as CallFingerprint;
          if (!isObject(fp) || typeof fp.id !== "string") throw new Error("invalid persisted history");
          const at = fpIndex.get(fp.id);
          if (at === undefined) {
            fpIndex.set(fp.id, h.callFingerprints!.length);
            h.callFingerprints!.push(fp);
          } else h.callFingerprints![at] = fp;
          break;
        }
        default:
          throw new Error("invalid persisted history");
      }
    }
    if (s === segments.length - 1) tail = lines.slice(0, complete).join("\n") + "\n";
    else if (lines[complete] !== "") throw new Error("invalid persisted history");
  });
  if (usage.length) h.usage = usage;
  if (events.length) h.events = events;
  return { history: h, tail };
}

/** Selects segment 0 and the later segments of its generation, refusing a foreign or older-format log. */
function logSegments(id: string, raws: (string | null)[]): string[] | null {
  const first = raws[0];
  if (first === null || first === undefined) return null;
  const header = segmentHeader(first);
  if (!header) throw new Error("invalid persisted history");
  if (header.v !== HISTORY_VERSION) {
    throw new Error(`unsupported persisted history version: ${String(header.v)} (expected ${HISTORY_VERSION})`);
  }
  if (header.id !== id || header.seg !== 0 || typeof header.gen !== "string") throw new Error("invalid persisted history");
  const segments = [first];
  for (let seg = 1; seg < raws.length; seg++) {
    const raw = raws[seg];
    const next = raw === null || raw === undefined ? null : segmentHeader(raw);
    if (!next || next.v !== HISTORY_VERSION || next.id !== id || next.gen !== header.gen || next.seg !== seg) break;
    segments.push(raw!);
  }
  return segments;
}

/** Test seam: replays raw segment texts (index = segment number) without host IO. */
export function decodeHistoryLog(id: string, raws: (string | null)[]): History | null {
  const segments = logSegments(id, raws);
  return segments ? validated(id, replay(id, segments).history) : null;
}

function* readSegment(target: string): HostIoSteps<string | null> {
  const raw = yield* host.io.fs.readFileHead(target, HISTORY_STORAGE_LIMIT);
  if (raw !== null && byteLength(raw) >= HISTORY_STORAGE_LIMIT) throw new Error("history exceeds storage limit");
  return raw;
}

export function* load(id: string): HostIoSteps<History | null> {
  const base = yield* basePath(id, false);
  cursors.delete(id);
  const first = yield* readSegment(segmentPath(base, 0));
  if (first === null) return null;
  const raws: (string | null)[] = [first];
  const gen = segmentHeader(first)?.gen;
  for (let seg = 1; seg < HISTORY_MAX_SEGMENTS; seg++) {
    const raw = yield* readSegment(segmentPath(base, seg));
    if (raw === null || segmentHeader(raw)?.gen !== gen) break;
    raws.push(raw);
  }
  const segments = logSegments(id, raws)!;
  const { history: h, tail } = replay(id, segments);
  validated(id, h);
  const prior = segments.slice(0, -1).reduce((sum, raw) => sum + byteLength(raw), 0);
  const tailBytes = byteLength(tail);
  cursors.set(id, {
    gen: gen as string,
    seg: segments.length - 1,
    tail,
    tailBytes,
    logBytes: prior + tailBytes,
    checkpointBytes: byteLength(segments[0]),
    state: stateOf(h),
  });
  recover(h);
  return h;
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
