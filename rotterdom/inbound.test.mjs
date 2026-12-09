import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { installTestHostIo, attachHostIo } = require("../scripts/host-io-fixture.cjs");
installTestHostIo();

import { createHistory, encodeHistoryLog, forget, loadSession } from "./src/history.ts";
import {
  INBOUND_CLAIM_LIMIT,
  INBOUND_RECEIPT_LIMIT,
  consumeInboundBoundary,
  inboundBoundary,
  inboundBoundaryStatus,
  pauseForResult,
} from "./src/inbound.ts";

function runSteps(steps) {
  let step = steps.next();
  while (!step.done) {
    const req = step.value;
    let res;
    if (req.op === "fileExists") res = globalThis.host.fileExists(req.path);
    else if (req.op === "readFile") res = globalThis.host.readFile(req.path);
    else if (req.op === "readFileHead") res = globalThis.host.readFileHead(req.path, req.maxBytes);
    else if (req.op === "readFileTail") res = globalThis.host.readFileTail(req.path, req.maxBytes);
    else if (req.op === "writeFileAtomic") res = globalThis.host.writeFileAtomic(req.path, req.contents);
    else if (req.op === "appendFile") res = globalThis.host.appendFile(req.path, req.contents);
    else if (req.op === "readFileRange") res = globalThis.host.readFileRange(req.path, req.offset, req.maxBytes);
    else if (req.op === "fileSize") res = globalThis.host.fileSize(req.path);
    else if (req.op === "makeDirs") res = globalThis.host.makeDirs(req.path);
    else if (req.op === "removeFile") res = globalThis.host.removeFile(req.path);
    else if (req.op === "readDir") res = globalThis.host.fs?.readDir ? globalThis.host.fs.readDir(req.path) : [];
    else throw new Error(`unexpected host io op: ${req.op}`);
    step = steps.next(res);
  }
  return step.value;
}

function installHost() {
  const files = new Map();
  let clock = 1_700_000_000_000;
  const host = {
    manifestJson: () => JSON.stringify({ id: "rotterdom" }),
    settingsJson: () => JSON.stringify({ endpoints: [], profiles: [] }),
    unixNowMs: () => clock,
    sha256: (text) => createHash("sha256").update(text).digest("hex"),
    log: () => {},
    dataDir: () => "/instance",
    fileExists: (p) => files.has(p),
    readFile: (p) => files.get(p) ?? null,
    readFileHead: (p, n) => (files.has(p) ? files.get(p).slice(0, n) : null),
    readFileTail: (p, n) => (files.has(p) ? files.get(p).slice(-n) : null),
    writeFileAtomic: (p, s) => {
      files.set(p, s);
      return true;
    },
    appendFile: (p, s) => {
      files.set(p, (files.get(p) ?? "") + s);
      return true;
    },
    fileSize: (p) => (files.has(p) ? Buffer.byteLength(files.get(p), "utf8") : null),
    readFileRange: (p, offset, maxBytes) => {
      if (!files.has(p)) return null;
      const buf = Buffer.from(files.get(p), "utf8");
      const size = buf.length;
      let start = Math.min(offset, size);
      while (start < size && (buf[start] & 0xc0) === 0x80) start++;
      let end = Math.min(size, start + maxBytes);
      if (end < size) while (end > start && (buf[end] & 0xc0) === 0x80) end--;
      return { text: buf.subarray(start, end).toString("utf8"), offset: start, bytes: end - start, size, eof: end >= size };
    },
    makeDirs: () => true,
    removeFile: (p) => {
      files.delete(p);
      return true;
    },
  };
  attachHostIo(host);
  host.io.fs.appendFile = function* (p, s) {
    return host.appendFile(p, s);
  };
  host.io.fs.fileSize = function* (p) {
    return host.fileSize(p);
  };
  host.io.fs.readFileRange = function* (p, offset, maxBytes) {
    return host.readFileRange(p, offset, maxBytes);
  };
  globalThis.host = host;
  return { files, host, tick: (ms = 1000) => (clock += ms) };
}

function makeProfile(id) {
  return {
    id: "coding",
    name: "Coding",
    endpoint: "local",
    model: "fixture",
    systemPrompt: "sys",
    root: "/project",
    allow: ["read_file"],
    deny: [],
    budgets: { tokens: 100_000, turns: 16, deadlineMs: 60_000 },
    ownTab: { id, bindingNonce: `nonce-${id}` },
  };
}

function makeSession(id) {
  forget(id);
  return {
    history: createHistory(id, makeProfile(id)),
    done: true,
    rounds: 0,
    tokens: 0,
    deadline: 0,
  };
}

function consumeReady(s, claims) {
  const ready = inboundBoundary(s);
  assert.ok(ready, "expected ready boundary");
  const { state: _state, sessionId: _sessionId, ...identity } = ready;
  return runSteps(consumeInboundBoundary(s, { ...identity, claims }));
}

test("1100 sequential consumed sends accepted; duplicate check runs before eviction and recent sendIds remain refused after eviction even when old turns are compacted", () => {
  installHost();
  const s = makeSession("seq-1100");

  // Fill up to the exact 1024 claim cap first.
  for (let i = 0; i < INBOUND_CLAIM_LIMIT; i++) {
    const r = consumeReady(s, [{ sendId: `send-${i}`, text: `msg-${i}` }]);
    assert.equal(r.state, "consumed", `send ${i}`);
    s.done = true;
  }
  assert.equal(Object.keys(s.history.inbound.claims).length, INBOUND_CLAIM_LIMIT);

  // At the exact cap, replaying the very oldest sendId (send-0) must be refused BEFORE any eviction happens.
  // Clear turns except a pinned turn to verify claims-level check catches send-0 without evicting it.
  const pinnedTurn = s.history.turns[0];
  s.history.turns = [];
  const dupAtCap = consumeReady(s, [{ sendId: "send-0", text: "msg-0" }]);
  assert.equal(dupAtCap.state, "refused_before_acceptance");
  assert.equal(Object.keys(s.history.inbound.claims).length, INBOUND_CLAIM_LIMIT);
  assert.ok(Object.prototype.hasOwnProperty.call(s.history.inbound.claims, "send-0"));

  // Restore pinned turn 0 and keep accepting through 1100 total sequential consumed sends.
  s.history.turns = [pinnedTurn];
  for (let i = INBOUND_CLAIM_LIMIT; i < 1100; i++) {
    const r = consumeReady(s, [{ sendId: `send-${i}`, text: `msg-${i}` }]);
    assert.equal(r.state, "consumed", `send ${i}`);
    s.done = true;
  }

  const claimKeys = Object.keys(s.history.inbound.claims);
  assert.ok(claimKeys.length <= INBOUND_CLAIM_LIMIT, `claims ${claimKeys.length} <= ${INBOUND_CLAIM_LIMIT}`);
  assert.ok(claimKeys.length >= INBOUND_CLAIM_LIMIT - Math.floor(INBOUND_CLAIM_LIMIT / 8), "retains at least 7/8 of cap");
  // Oldest settled claims were evicted (first eviction at 1025 drops 1 + 128 = 129 -> send-0..send-128).
  assert.equal(Object.prototype.hasOwnProperty.call(s.history.inbound.claims, "send-0"), false);
  assert.equal(Object.prototype.hasOwnProperty.call(s.history.inbound.claims, "send-128"), false);
  assert.equal(Object.prototype.hasOwnProperty.call(s.history.inbound.claims, "send-129"), true);

  // Even after old turns are compacted out of history.turns, replaying any recent sendId (including > 256 sends back,
  // well past the host's 256-entry ChatSendLedger / UserSendStore receipt window) is refused as a duplicate.
  s.history.turns = [pinnedTurn];
  for (const recentId of ["send-1099", "send-1000", "send-800", "send-500", "send-129"]) {
    const replay = consumeReady(s, [{ sendId: recentId, text: "replayed" }]);
    assert.equal(replay.state, "refused_before_acceptance", `recent replay ${recentId} must be refused`);
  }

  // Pinned turn 0's sourceId (send-0) was evicted from claims, yet history.turns sourceId check still refuses it.
  const pinnedReplay = consumeReady(s, [{ sendId: "send-0", text: "pinned-replay" }]);
  assert.equal(pinnedReplay.state, "refused_before_acceptance");
});

test("2100 boundaries accepted past the 2048 receipt cap across both idle and pauseForResult boundaries", () => {
  installHost();
  const s = makeSession("bounds-2100");

  // Run 2100 consumed boundaries (alternating idle + domios_result via pauseForResult).
  let total = 0;
  for (let run = 1; run <= 1050; run++) {
    const idleReceipt = consumeReady(s, [{ sendId: `idle-${run}`, text: `u-${run}` }]);
    assert.equal(idleReceipt.state, "consumed", `idle ${run}`);
    total++;

    // Tool round boundary via pauseForResult (previously threw at 2048 receipts).
    s.rounds = 1;
    runSteps(pauseForResult(s, `call-${run}`, `res-${run}`));
    const resultReceipt = consumeReady(s, [{ sendId: `round-${run}`, text: `r-${run}` }]);
    assert.equal(resultReceipt.state, "consumed", `round ${run}`);
    total++;

    // Compact turns periodically so the test models a long-lived compacted session.
    if (s.history.turns.length > 20) s.history.turns = s.history.turns.slice(-10);
    s.done = true;
  }

  assert.equal(total, 2100);
  const receiptKeys = Object.keys(s.history.inbound.receipts);
  const claimKeys = Object.keys(s.history.inbound.claims);
  assert.ok(receiptKeys.length <= INBOUND_RECEIPT_LIMIT, `receipts ${receiptKeys.length} <= ${INBOUND_RECEIPT_LIMIT}`);
  assert.ok(claimKeys.length <= INBOUND_CLAIM_LIMIT, `claims ${claimKeys.length} <= ${INBOUND_CLAIM_LIMIT}`);
  assert.ok(receiptKeys.length >= INBOUND_RECEIPT_LIMIT - Math.floor(INBOUND_RECEIPT_LIMIT / 8) - 1);

  // Latest boundary status is still queryable from disk.
  const latestBoundaryId = `${s.history.id}:result:1050:1:call-1050`;
  assert.equal(runSteps(inboundBoundaryStatus(s, latestBoundaryId)).state, "consumed");

  // Recent sendIds from both idle and round boundaries are still refused on replay.
  assert.equal(consumeReady(s, [{ sendId: "round-1050", text: "dup" }]).state, "refused_before_acceptance");
  assert.equal(consumeReady(s, [{ sendId: "idle-850", text: "dup" }]).state, "refused_before_acceptance");
});

test("frozen/unknown receipt and its claim survive eviction past both caps, while unsettled-only overflow refuses with nothing changed", () => {
  installHost();
  const s = makeSession("frozen-survives");
  const nonce = s.history.profile.ownTab.bindingNonce;
  const frozenBoundaryId = `${s.history.id}:idle:1`;
  const frozenSendId = "frozen-send-1";
  const frozenHash = globalThis.host.sha256("frozen-payload");

  // Seed an oldest frozen ("unknown") receipt and its claim at run=1.
  s.history.run = 1;
  s.history.inbound = {
    receipts: {
      [frozenBoundaryId]: {
        sessionId: s.history.id,
        bindingNonce: nonce,
        boundaryId: frozenBoundaryId,
        run: 1,
        round: 0,
        kind: "idle",
        sendIds: [frozenSendId],
        state: "unknown",
      },
    },
    claims: {
      [frozenSendId]: { hash: frozenHash, boundaryId: frozenBoundaryId },
    },
  };

  // Accept 2100 more boundaries (forcing multiple claim AND receipt evictions).
  for (let i = 0; i < 2100; i++) {
    const r = consumeReady(s, [{ sendId: `settled-${i}`, text: `ok-${i}` }]);
    assert.equal(r.state, "consumed", `settled ${i}`);
    if (s.history.turns.length > 10) s.history.turns = s.history.turns.slice(-5);
    s.done = true;
  }

  // The oldest frozen receipt and its claim MUST still be present!
  assert.equal(s.history.inbound.receipts[frozenBoundaryId]?.state, "unknown");
  assert.equal(s.history.inbound.claims[frozenSendId]?.boundaryId, frozenBoundaryId);
  // And replaying the frozen sendId is still refused!
  assert.equal(consumeReady(s, [{ sendId: frozenSendId, text: "frozen-payload" }]).state, "refused_before_acceptance");

  // If the receipt cap is filled solely with unsettled ("unknown") receipts, both pauseForResult and
  // consumeInboundBoundary refuse without evicting a single frozen receipt.
  const fullUnknown = makeSession("all-unknown");
  const uNonce = fullUnknown.history.profile.ownTab.bindingNonce;
  const unknownReceipts = {};
  const unknownClaims = {};
  for (let i = 0; i < INBOUND_RECEIPT_LIMIT; i++) {
    const bId = `${fullUnknown.history.id}:idle:${i + 1}`;
    const sendIds = i < INBOUND_CLAIM_LIMIT ? [`u-send-${i}`] : [];
    unknownReceipts[bId] = {
      sessionId: fullUnknown.history.id,
      bindingNonce: uNonce,
      boundaryId: bId,
      run: i + 1,
      round: 0,
      kind: "idle",
      sendIds,
      state: "unknown",
    };
    if (sendIds.length) {
      unknownClaims[sendIds[0]] = { hash: globalThis.host.sha256(`u-${i}`), boundaryId: bId };
    }
  }
  fullUnknown.history.run = INBOUND_RECEIPT_LIMIT;
  fullUnknown.history.inbound = { receipts: unknownReceipts, claims: unknownClaims };
  const beforeJson = JSON.stringify(fullUnknown.history.inbound);

  assert.equal(consumeReady(fullUnknown, [{ sendId: "new-send", text: "hi" }]).state, "refused_before_acceptance");
  assert.equal(JSON.stringify(fullUnknown.history.inbound), beforeJson);
  assert.throws(() => runSteps(pauseForResult(fullUnknown, "c1", "r1")), /inbound receipt limit reached/);
  assert.equal(JSON.stringify(fullUnknown.history.inbound), beforeJson);
});

test("persisted 0.2.11 fixture history at exact old caps (1024 claims, 2048 receipts) loads and continues", () => {
  const { files } = installHost();
  const id = "legacy-0211-caps";
  const profile = makeProfile(id);
  const nonce = profile.ownTab.bindingNonce;
  const h = createHistory(id, profile, [{ role: "user", content: "old", sourceId: "old-send-1023", rowSeq: 0 }], 2048);
  const receipts = {};
  const claims = {};
  for (let i = 0; i < INBOUND_RECEIPT_LIMIT; i++) {
    const bId = `${id}:idle:${i + 1}`;
    const hasClaim = i >= INBOUND_RECEIPT_LIMIT - INBOUND_CLAIM_LIMIT;
    const claimIdx = i - (INBOUND_RECEIPT_LIMIT - INBOUND_CLAIM_LIMIT);
    const sendId = hasClaim ? `old-send-${claimIdx}` : `earlier-send-${i}`;
    receipts[bId] = {
      sessionId: id,
      bindingNonce: nonce,
      boundaryId: bId,
      run: i + 1,
      round: 0,
      kind: "idle",
      sendIds: [sendId],
      state: "consumed",
    };
    if (hasClaim) {
      claims[sendId] = { hash: globalThis.host.sha256(`old-${claimIdx}`), boundaryId: bId };
    }
  }
  h.inbound = { receipts, claims };
  files.set(`/instance/rotterdom/session-${id}.t0.jsonl`, encodeHistoryLog(h).text);

  forget(id);
  const loaded = runSteps(loadSession(id));
  assert.ok(loaded, "0.2.11 fixture loaded");
  loaded.adopt();
  assert.equal(Object.keys(loaded.history.inbound.claims).length, INBOUND_CLAIM_LIMIT);
  assert.equal(Object.keys(loaded.history.inbound.receipts).length, INBOUND_RECEIPT_LIMIT);

  const s = { history: loaded.history, done: true, rounds: 0, tokens: 0, deadline: 0 };

  // Pause for tool result at 2048 receipts now evicts oldest settled receipts instead of throwing.
  s.done = false;
  s.rounds = 1;
  runSteps(pauseForResult(s, "tool-after-load", "res-after-load"));
  assert.ok(s.boundary);
  assert.ok(Object.keys(s.history.inbound.receipts).length < INBOUND_RECEIPT_LIMIT);

  // Consuming a new send at the paused boundary succeeds and evicts oldest settled claims.
  const consumed = consumeReady(s, [{ sendId: "post-0211-send-1", text: "keep going" }]);
  assert.equal(consumed.state, "consumed");
  assert.ok(Object.keys(s.history.inbound.claims).length <= INBOUND_CLAIM_LIMIT);
  assert.ok(Object.keys(s.history.inbound.receipts).length <= INBOUND_RECEIPT_LIMIT);

  // Recent 0.2.11 claim (old-send-1023) is still refused after eviction and reload.
  forget(id);
  const reloaded = runSteps(loadSession(id));
  reloaded.adopt();
  const s2 = { history: reloaded.history, done: true, rounds: 0, tokens: 0, deadline: 0 };
  assert.equal(consumeReady(s2, [{ sendId: "old-send-1023", text: "dup" }]).state, "refused_before_acceptance");
  assert.equal(consumeReady(s2, [{ sendId: "post-0211-send-1", text: "dup" }]).state, "refused_before_acceptance");
  assert.equal(consumeReady(s2, [{ sendId: "post-0211-send-2", text: "fresh" }]).state, "consumed");
});
