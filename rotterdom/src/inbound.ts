import type { HostIoSteps } from "@codeterm/plugin-sdk";
import type { ChatTurn, IncomingImageAttachment } from "./types";
import { appendPersistedEvent, peek, save, type History, type PendingHydration, type PersistedTimelineEvent } from "./history";
import { MAX_IMAGE_ATTACHMENTS_PER_TURN, MAX_INBOUND_ATTACHMENT_BYTES } from "./images";
import { utf8Length } from "./textCut";
export interface BoundaryIdentity {
  sessionId: string; bindingNonce: string; boundaryId: string; run: number; round: number;
  kind: "domios_result" | "idle"; callId?: string; resultId?: string;
}
export interface ReadyBoundary extends BoundaryIdentity { state: "ready" }
export interface BoundaryReceipt extends BoundaryIdentity {
  sendIds: string[]; state: "consumed" | "released" | "refused_before_acceptance" | "unknown" | "ready";
}
export interface InboundClaim { sendId: string; text: string; attachments?: IncomingImageAttachment[] }
export interface ConsumeRequest extends Omit<BoundaryIdentity,"sessionId"> { sessionId?: string; claims: InboundClaim[] }
export interface InboundState {
  ready?: ReadyBoundary;
  receipts: Record<string, BoundaryReceipt>;
  claims: Record<string, { hash: string; boundaryId: string }>;
  continuation?: { round: number; tokens: number; deadline: number };
}
export interface BoundarySession {
  history: History; done: boolean; rounds: number; tokens: number; deadline: number;
  boundary?: ReadyBoundary; frozen?: BoundaryReceipt; hydration?: PendingHydration;
}
export type PrepareClaimTurns = (
  claims: readonly InboundClaim[],
  nextRowSeq: number,
  run: number,
) => HostIoSteps<{ turns: ChatTurn[]; events: PersistedTimelineEvent[]; nextRowSeq: number }>;
const identityKeys = ["sessionId","bindingNonce","boundaryId","run","round","kind","callId","resultId"] as const;
function sameIdentity(a: BoundaryIdentity, b: BoundaryIdentity): boolean { return identityKeys.every(key => a[key] === b[key]); }
function own<T>(record: Record<string,T>, key: string): T | undefined { return Object.prototype.hasOwnProperty.call(record,key) ? record[key] : undefined; }
function receipt(identity: BoundaryIdentity, sendIds: string[], state: BoundaryReceipt["state"]): BoundaryReceipt {
  const { sessionId,bindingNonce,boundaryId,run,round,kind,callId,resultId } = identity;
  return { sessionId,bindingNonce,boundaryId,run,round,kind,...(callId ? {callId}:{}),...(resultId ? {resultId}:{}),sendIds,state };
}
/**
 * Maximum consumed send claims retained per session. When a new batch would exceed this cap, the oldest settled
 * claims are evicted (plus an eighth of the cap at once, leaving at least 896 claims — well above the host's
 * 256-entry ChatSendLedger / UserSendStore receipt window and 32-entry unsettled queue). Claims belonging to a
 * frozen or unsettled boundary are never evicted.
 */
export const INBOUND_CLAIM_LIMIT = 1024;
/**
 * Maximum inbound boundary receipts retained per session. Empty `released` receipts are already trimmed to
 * `RELEASED_RECEIPTS_KEPT`; when total receipts still reach this cap, the oldest settled receipts are evicted
 * (plus an eighth of the cap at once, leaving at least 1791 receipts — well above the host's 8-boundary
 * retention window). Unsettled/frozen receipts (`unknown`, `ready`, or the session's frozen/ready boundary)
 * are never evicted.
 */
export const INBOUND_RECEIPT_LIMIT = 2048;
/**
 * Empty releases kept: every tool round opens a boundary and most are released with nothing to hand over. Such a
 * receipt holds no claim (no send to keep from being consumed twice) and the host only ever tracks its latest few
 * boundaries, so the oldest ones are dropped instead of filling the receipt cap of a long-lived session.
 */
export const RELEASED_RECEIPTS_KEPT = 64;

function kindRank(kind: BoundaryIdentity["kind"]): number {
  return kind === "idle" ? 0 : 1;
}

function protectedBoundaries(s: BoundarySession, inbound: InboundState, extraBoundaryId?: string): Set<string> {
  const ids = new Set<string>();
  if (s.frozen) ids.add(s.frozen.boundaryId);
  if (s.boundary) ids.add(s.boundary.boundaryId);
  if (inbound.ready) ids.add(inbound.ready.boundaryId);
  if (extraBoundaryId) ids.add(extraBoundaryId);
  return ids;
}

function isSettledReceipt(id: string, entry: BoundaryReceipt, protectedIds: ReadonlySet<string>): boolean {
  if (protectedIds.has(id) || protectedIds.has(entry.boundaryId)) return false;
  return entry.state === "consumed" || entry.state === "released" || entry.state === "refused_before_acceptance";
}

function evictSettledReceipts(
  receipts: Record<string, BoundaryReceipt>,
  limit: number,
  protectedIds: ReadonlySet<string>,
): Record<string, BoundaryReceipt> | null {
  const keys = Object.keys(receipts);
  const overflow = keys.length - limit;
  if (overflow <= 0) return receipts;
  const settled: { id: string; run: number; round: number; kind: number; index: number }[] = [];
  for (let index = 0; index < keys.length; index++) {
    const id = keys[index];
    const entry = receipts[id];
    if (!isSettledReceipt(id, entry, protectedIds)) continue;
    settled.push({
      id,
      run: typeof entry.run === "number" ? entry.run : 0,
      round: typeof entry.round === "number" ? entry.round : 0,
      kind: kindRank(entry.kind),
      index,
    });
  }
  if (settled.length < overflow) return null;
  settled.sort((a, b) => a.run - b.run || a.round - b.round || a.kind - b.kind || a.index - b.index);
  const evictCount = Math.min(settled.length, overflow + Math.floor(INBOUND_RECEIPT_LIMIT / 8));
  const next = { ...receipts };
  for (let i = 0; i < evictCount; i++) delete next[settled[i].id];
  return next;
}

function evictSettledClaims(
  claims: Record<string, { hash: string; boundaryId: string }>,
  receipts: Record<string, BoundaryReceipt>,
  incomingCount: number,
  protectedBoundaryIds: ReadonlySet<string>,
  protectedSendIds: ReadonlySet<string>,
): Record<string, { hash: string; boundaryId: string }> | null {
  const keys = Object.keys(claims);
  const overflow = keys.length + incomingCount - INBOUND_CLAIM_LIMIT;
  if (overflow <= 0) return { ...claims };
  const settled: { id: string; hasReceipt: number; run: number; round: number; kind: number; index: number }[] = [];
  for (let index = 0; index < keys.length; index++) {
    const id = keys[index];
    if (protectedSendIds.has(id)) continue;
    const entry = claims[id];
    if (protectedBoundaryIds.has(entry.boundaryId)) continue;
    const rec = own(receipts, entry.boundaryId);
    if (rec && !isSettledReceipt(entry.boundaryId, rec, protectedBoundaryIds)) continue;
    settled.push({
      id,
      hasReceipt: rec ? 1 : 0,
      run: rec && typeof rec.run === "number" ? rec.run : 0,
      round: rec && typeof rec.round === "number" ? rec.round : 0,
      kind: rec ? kindRank(rec.kind) : 0,
      index,
    });
  }
  if (settled.length < overflow) return null;
  settled.sort(
    (a, b) =>
      a.hasReceipt - b.hasReceipt ||
      a.run - b.run ||
      a.round - b.round ||
      a.kind - b.kind ||
      a.index - b.index,
  );
  const evictCount = Math.min(settled.length, overflow + Math.floor(INBOUND_CLAIM_LIMIT / 8));
  const next = { ...claims };
  for (let i = 0; i < evictCount; i++) delete next[settled[i].id];
  return next;
}

function withReceipt(
  receipts: Record<string, BoundaryReceipt>,
  boundaryId: string,
  accepted: BoundaryReceipt,
  protectedIds: ReadonlySet<string>,
): Record<string, BoundaryReceipt> | null {
  const next = { ...receipts, [boundaryId]: accepted };
  if (!accepted.sendIds.length) {
    const empty = Object.keys(next).filter(
      (id) => !protectedIds.has(id) && next[id].state === "released" && next[id].sendIds.length === 0,
    );
    const keepOlder = Math.max(0, RELEASED_RECEIPTS_KEPT - (accepted.state === "released" ? 1 : 0));
    for (const id of empty.slice(0, Math.max(0, empty.length - keepOlder))) delete next[id];
  }
  return evictSettledReceipts(next, INBOUND_RECEIPT_LIMIT, protectedIds);
}

export function inboundBoundary(s: BoundarySession): ReadyBoundary | null {
  const caller=s.history.profile.ownTab;
  if (!caller || s.frozen) return null;
  if (s.boundary) return s.boundary;
  if (!s.done) return null;
  return { sessionId:s.history.id,bindingNonce:caller.bindingNonce,boundaryId:`${s.history.id}:idle:${s.history.run+1}`,run:s.history.run+1,round:0,kind:"idle",state:"ready" };
}
export function* pauseForResult(s: BoundarySession, callId: string, resultId: string): HostIoSteps<void> {
  const caller=s.history.profile.ownTab;
  if (!caller) return;
  const ready:ReadyBoundary={sessionId:s.history.id,bindingNonce:caller.bindingNonce,boundaryId:`${s.history.id}:result:${s.history.run}:${s.rounds}:${callId}`,run:s.history.run,round:s.rounds,kind:"domios_result",callId,resultId,state:"ready"};
  const inbound: InboundState = s.history.inbound ?? {receipts:Object.create(null),claims:Object.create(null)};
  let receipts = inbound.receipts;
  if (Object.keys(receipts).length >= INBOUND_RECEIPT_LIMIT) {
    const trimmed = evictSettledReceipts(receipts, INBOUND_RECEIPT_LIMIT - 1, protectedBoundaries(s, inbound, ready.boundaryId));
    if (!trimmed) throw new Error("inbound receipt limit reached");
    receipts = trimmed;
  }
  const next={...s.history,inbound:{...inbound,receipts,ready,continuation:{round:s.rounds,tokens:s.tokens,deadline:s.deadline}}};
  yield* save(next);
  s.history=next;s.boundary=ready;
}
const ATTACHMENT_KEYS = new Set(["id", "mimeType", "data", "url", "path"]);

function validateAttachments(raw: unknown, budget: { attachmentBytes: number }): string[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw) || raw.length > MAX_IMAGE_ATTACHMENTS_PER_TURN) {
    throw new Error("invalid inbound attachments");
  }
  const tokens: string[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      throw new Error("invalid inbound attachment");
    }
    const rec = item as Record<string, unknown>;
    if (Object.keys(rec).some((k) => !ATTACHMENT_KEYS.has(k))) {
      throw new Error("invalid inbound attachment field");
    }
    if (typeof rec.id !== "string" || !rec.id || rec.id.length > 2048) {
      throw new Error("invalid inbound attachment id");
    }
    if (typeof rec.mimeType !== "string" || !rec.mimeType || rec.mimeType.length > 128) {
      throw new Error("invalid inbound attachment mimeType");
    }
    for (const opt of ["data", "url", "path"] as const) {
      if (rec[opt] !== undefined && typeof rec[opt] !== "string") {
        throw new Error(`invalid inbound attachment ${opt}`);
      }
    }
    let dataHash = "";
    if (typeof rec.data === "string" && rec.data.length > 0) {
      budget.attachmentBytes += rec.data.length;
      if (budget.attachmentBytes > MAX_INBOUND_ATTACHMENT_BYTES) {
        throw new Error("inbound attachment budget exceeded");
      }
      dataHash = host.sha256!(rec.data);
    }
    tokens.push(`${rec.id}|${rec.mimeType}|${typeof rec.path === "string" ? rec.path : ""}|${typeof rec.url === "string" ? rec.url : ""}|${dataHash}`);
  }
  return tokens;
}

function hashes(claims: InboundClaim[]): Map<string,string> {
  if (!Array.isArray(claims) || claims.length > 32 || (claims.length > 0 && !host.sha256)) throw new Error("invalid inbound batch");
  const values=new Map<string,string>();let bytes=0;
  const budget={ attachmentBytes: 0 };
  for (const claim of claims) {
    if (!claim || Object.keys(claim).some(key=>key !== "sendId" && key !== "text" && key !== "attachments") || typeof claim.sendId !== "string" || !claim.sendId || claim.sendId.length > 256 || typeof claim.text !== "string" || claim.text.length > 32768 || values.has(claim.sendId)) throw new Error("invalid inbound claim");
    const attTokens = validateAttachments(claim.attachments, budget);
    if (!claim.text && attTokens.length === 0) throw new Error("invalid inbound claim");
    bytes+=utf8Length(claim.text);
    if (bytes > 32*1024) throw new Error("inbound batch exceeds limit");
    const hashInput = attTokens.length ? `${claim.text}\0att:${attTokens.join("\0")}` : claim.text;
    const hash=host.sha256!(hashInput);
    if (!/^[a-f0-9]{64}$/i.test(hash)) throw new Error("claim identity unavailable");
    values.set(claim.sendId,hash);
  }
  return values;
}
export function* consumeInboundBoundary(s:BoundarySession, request:ConsumeRequest, prepareTurns?: PrepareClaimTurns):HostIoSteps<BoundaryReceipt> {
  const sendIds=Array.isArray(request?.claims) ? request.claims.map(claim=>claim?.sendId).filter(id=>typeof id === "string") : [];
  const ready=inboundBoundary(s);
  const identity={...request,sessionId:s.history.id};
  const reject=()=>receipt(identity,sendIds,"refused_before_acceptance");
  if (s.frozen) return s.frozen;
  if (!request || Object.keys(request).some(key=>key !== "claims" && !identityKeys.some(allowed=>allowed === key)) || (request.sessionId !== undefined && request.sessionId !== s.history.id) || request.bindingNonce !== s.history.profile.ownTab?.bindingNonce) return reject();
  let digests:Map<string,string>;
  try { digests=hashes(request.claims); } catch { return reject(); }
  const inbound: InboundState = s.history.inbound ?? {receipts:Object.create(null),claims:Object.create(null)};
  const previous=own(inbound.receipts,request.boundaryId);
  if (previous) {
    if (!sameIdentity(previous,identity) || previous.sendIds.length !== sendIds.length || previous.sendIds.some((id,i)=>id !== sendIds[i] || own(inbound.claims,id)?.hash !== digests.get(id))) return reject();
    return previous;
  }
  if (!ready || !sameIdentity(ready,identity)) return reject();
  if (sendIds.some(id=>own(inbound.claims,id) || s.history.turns.some(turn=>turn.sourceId === id || turn.toolCalls?.some(call=>call.sourceId === id)))) return reject();
  if (ready.kind === "idle" && !sendIds.length) return receipt(ready,[],"released");
  const accepted=receipt(ready,sendIds,sendIds.length ? "consumed" : "released");
  const protectedIds=protectedBoundaries(s,inbound,ready.boundaryId);
  const protectedSends=new Set<string>();
  for (const id of Object.keys(inbound.receipts)) {
    const rec=inbound.receipts[id];
    if (!isSettledReceipt(id,rec,protectedIds)) {
      for (const sendId of rec.sendIds) protectedSends.add(sendId);
    }
  }
  const nextReceipts=withReceipt(inbound.receipts,ready.boundaryId,accepted,protectedIds);
  if (!nextReceipts) return reject();
  const nextClaims=evictSettledClaims(inbound.claims,inbound.receipts,digests.size,protectedIds,protectedSends);
  if (!nextClaims) return reject();
  for (const [id,hash] of digests) Object.defineProperty(nextClaims,id,{value:{hash,boundaryId:ready.boundaryId},enumerable:true,writable:true,configurable:true});
  const nextInbound:InboundState={...inbound,ready:undefined,claims:nextClaims,receipts:nextReceipts};
  const nextRun = ready.kind === "idle" ? ready.run : s.history.run;
  let nextRowSeq = s.history.nextRow ?? 0;
  let appendedTurns: ChatTurn[];
  let appendedEvents: PersistedTimelineEvent[] = [];
  if (prepareTurns) {
    const built = yield* prepareTurns(request.claims, nextRowSeq, nextRun);
    appendedTurns = built.turns;
    appendedEvents = built.events;
    nextRowSeq = built.nextRowSeq;
  } else {
    appendedTurns = request.claims.map(claim => ({ role: "user" as const, content: claim.text, sourceId: claim.sendId, rowSeq: nextRowSeq++ }));
  }
  const next:History={
    ...s.history,
    run:nextRun,
    nextRow:nextRowSeq,
    turns:[...s.history.turns,...appendedTurns],
    inbound:nextInbound,
    ...(s.history.events ? { events: [...s.history.events] } : {}),
  };
  for (const event of appendedEvents) appendPersistedEvent(next, event);
  try { yield* save(next); }
  catch { s.frozen=receipt(ready,sendIds,"unknown");return s.frozen; }
  s.history=next;s.boundary=undefined;
  if (ready.kind === "idle") { s.rounds=0;s.tokens=0;s.deadline=host.unixNowMs()+next.profile.budgets.deadlineMs; }
  s.done=false;
  return accepted;
}
export function* inboundBoundaryStatus(s:BoundarySession,boundaryId:string):HostIoSteps<BoundaryReceipt> {
  const peeked=yield* peek(s.history.id);
  const persisted=peeked?.history;
  const held=persisted?.inbound && own(persisted.inbound.receipts,boundaryId);
  if (held) {
    if (s.frozen?.boundaryId === boundaryId && sameIdentity(s.frozen,held)) {
      // A receipt whose user turns did not land (a write cut short) never settles as consumed: the outcome stays unknown.
      if (held.state === "consumed" && held.sendIds.some(id=>!persisted!.turns.some(turn=>turn.role === "user" && turn.sourceId === id))) return s.frozen;
      peeked!.adopt();
      s.history=persisted!;s.hydration=peeked!.hydration;s.frozen=undefined;s.boundary=undefined;s.done=false;
      if (held.kind === "idle") { s.rounds=0;s.tokens=0;s.deadline=host.unixNowMs()+s.history.profile.budgets.deadlineMs; }
    }
    return held;
  }
  if (s.frozen?.boundaryId === boundaryId) return s.frozen;
  const ready=inboundBoundary(s);
  if (ready?.boundaryId === boundaryId) return receipt(ready,[],"ready");
  throw new Error("boundary status unknown");
}
