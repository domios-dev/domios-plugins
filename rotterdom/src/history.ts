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

export const HISTORY_VERSION = 2 as const;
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

function* path(id: string, create = true): HostIoSteps<string> {
  if (!/^[A-Za-z0-9_-]{1,120}$/.test(id)) throw new Error("invalid session id");
  const manifest = host.manifestJson();
  const pluginId: unknown = manifest ? JSON.parse(manifest).id : null;
  if (typeof pluginId !== "string") throw new Error("Host plugin identity is unavailable");
  const dir = stateDir(host.dataDir(), pluginId);
  if (!dir || (create && !(yield* host.io.fs.makeDirs(dir)))) throw new Error("history directory unavailable");
  return `${dir}/session-${id}.json`;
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

export function* save(history: History): HostIoSteps<void> {
  const encoded = JSON.stringify(history);
  if (byteLength(encoded) >= 1024 * 1024) throw new Error("history exceeds storage limit");
  if (!(yield* host.io.fs.writeFileAtomic(yield* path(history.id), encoded))) {
    throw new Error("history persistence failed; execution stopped");
  }
}

export function* load(id: string): HostIoSteps<History | null> {
  const raw = yield* host.io.fs.readFileHead(yield* path(id, false), 1024 * 1024);
  if (raw === null) return null;
  if (byteLength(raw) >= 1024 * 1024) throw new Error("history exceeds storage limit");
  const h = JSON.parse(raw) as History;
  if (!h || typeof h !== "object") throw new Error("invalid persisted history");
  if (h.version !== HISTORY_VERSION) {
    throw new Error(`unsupported persisted history version: ${String((h as { version?: unknown }).version)} (expected ${HISTORY_VERSION})`);
  }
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
  recover(h);
  return h;
}
