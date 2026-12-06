import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { installTestHostIo, attachHostIo } = require("../scripts/host-io-fixture.cjs");
installTestHostIo();

import plugin from "./src/plugin.ts";
import { clearCatalogCache } from "./src/catalog.ts";
import {
  CALL_FINGERPRINT_LIMIT,
  CallLedgerLimitError,
  HISTORY_VERSION,
  LEDGER_RECENT_LIMIT,
  callSignature,
  claim,
  complete,
  createHistory,
  digestCallSignature,
  recover,
} from "./src/history.ts";
import {
  buildCompactionSystemPrompt,
  buildTurnContext,
  groupAtomicTurns,
  planLimitedWindow,
  resolveContextSettings,
  resolveContextWindow,
} from "./src/context.ts";
import { validateSpecializationContext } from "./src/specializations.ts";

function sseReply(value) {
  const m = value.choices[0].message;
  const delta = {
    content: m.content,
    ...(m.tool_calls ? { tool_calls: m.tool_calls.map((c, index) => ({ ...c, index })) } : {}),
  };
  return (
    `data: ${JSON.stringify({
      choices: [{ index: 0, delta, finish_reason: m.tool_calls?.length ? "tool_calls" : "stop" }],
    })}\n\n` +
    `data: ${JSON.stringify({ choices: [], usage: value.usage })}\n\n` +
    `data: [DONE]\n\n`
  );
}

function makeReply(content, opts = {}) {
  const calls = opts.calls;
  const promptTokens = opts.promptTokens ?? 100;
  const completionTokens = opts.completionTokens ?? 20;
  const cachedTokens = opts.cachedTokens;
  const usage =
    opts.usage ??
    {
      total_tokens: promptTokens + completionTokens,
      prompt_tokens: promptTokens,
      completion_tokens: completionTokens,
      ...(cachedTokens !== undefined ? { prompt_tokens_details: { cached_tokens: cachedTokens } } : {}),
    };
  return {
    choices: [
      {
        message: { content, ...(calls?.length ? { tool_calls: calls } : {}) },
        finish_reason: calls?.length ? "tool_calls" : "stop",
      },
    ],
    usage,
  };
}

function makeToolCall(id, name, args) {
  return { id, type: "function", function: { name, arguments: JSON.stringify(args) } };
}

function installRuntime(config, opts = {}) {
  clearCatalogCache();
  const files = new Map(opts.files ?? []);
  const streamRequests = [];
  const fetchRequests = [];
  const streamReplies = [...(opts.streamReplies ?? [])];
  const fetchHandler = opts.fetchHandler;
  let clock = 10_000;
  let job = 0;

  const hostObj = {
    manifestJson: () => JSON.stringify({ id: "rotterdom" }),
    settingsJson: () => JSON.stringify(config),
    unixNowMs: () => clock,
    platform: () => "linux",
    secretGet: () => null,
    sha256: (text) => createHash("sha256").update(text).digest("hex"),
    log: () => {},
    projectWriteAllowed: () => true,
    canonicalPath: (p) => (p === "/project" || files.has(p) ? p : null),
    isSymlink: () => false,
    fileExists: (p) => files.has(p),
    readFile: (p) => files.get(p) ?? null,
    readFileHead: (p, n) => (files.has(p) ? files.get(p).slice(0, n) : null),
    writeFileAtomic: (p, s) => {
      files.set(p, s);
      return true;
    },
    makeDirs: () => true,
    lockFile: (p) => `lock:${p}`,
    unlockFile: () => true,
    dataDir: () => "/instance",
    fs: {
      expandHome: () => {
        throw new Error("home alias must not be used");
      },
      readDir: () => [],
    },
    shell: { quoteFor: (s) => `'${s}'` },
    fetch: {
      async: (req, then) => {
        fetchRequests.push(req);
        if (fetchHandler) return then(fetchHandler(req));
        return then({ status: 404, body: "{}" });
      },
      stream: (req) => {
        streamRequests.push(JSON.parse(req.body));
        return { jobId: `stream-${++job}` };
      },
      streamPoll: () => {
        const next = streamReplies.shift();
        if (!next) throw new Error("unexpected extra stream request");
        return { done: true, status: 200, chunks: [sseReply(next)] };
      },
      streamClose: () => {},
    },
    exec: {
      start: () => ({ jobId: "exec-1" }),
      poll: () => ({ done: true, code: 0, stdout: "ok" }),
      close: () => {},
    },
  };

  globalThis.host = attachHostIo(hostObj);
  return {
    files,
    streamRequests,
    fetchRequests,
    streamReplies,
    advance: (ms = 1000) => {
      clock += ms;
    },
  };
}

function drain(sessionId, maxSteps = 20) {
  for (let i = 0; i < maxSteps && !plugin.poll(sessionId).done; i++) {
    plugin.pump(sessionId);
  }
  return plugin.poll(sessionId);
}

const baseProfile = {
  id: "coding",
  name: "Coding",
  endpoint: "local",
  model: "m-declared",
  systemPrompt: "BASE_CUSTOM_PROMPT",
  root: "/project",
  allow: ["read_file", "write_file", "edit_file", "glob", "search"],
  deny: [],
  budgets: { tokens: 100_000, turns: 20, deadlineMs: 60_000 },
};

test("1. contextWindow precedence (profile > catalogue declared > discovered > null) and separation from budgets.tokens", () => {
  const endpoint = {
    id: "local",
    baseUrl: "http://127.0.0.1:1234/v1",
    models: [
      { id: "m-declared", contextWindow: 16_384 },
      "m-discovered",
      { id: "m-explicit-null", contextWindow: null },
    ],
  };

  // Profile override beats catalogue declared and discovered.
  assert.equal(
    resolveContextWindow(
      { ...baseProfile, model: "m-declared", context: { mode: "compact", windowTokens: 8_192 } },
      endpoint,
      65_536,
    ),
    8_192,
  );
  // Catalogue declared beats discovered when profile override is absent.
  assert.equal(resolveContextWindow({ ...baseProfile, model: "m-declared" }, endpoint, 65_536), 16_384);
  // Explicit null in catalogue declaration stays null (never guesses or falls back to discovered).
  assert.equal(resolveContextWindow({ ...baseProfile, model: "m-explicit-null" }, endpoint, 65_536), null);
  // Discovered window applies when model has no declared window.
  assert.equal(resolveContextWindow({ ...baseProfile, model: "m-discovered" }, endpoint, 32_768), 32_768);
  // Unknown stays null — never fabricated.
  assert.equal(resolveContextWindow({ ...baseProfile, model: "m-discovered" }, endpoint, null), null);

  // Per-request contextWindow is strictly separated from cumulative per-run budgets.tokens.
  const settings = resolveContextSettings(
    {
      ...baseProfile,
      model: "m-declared",
      budgets: { tokens: 200_000, turns: 20, deadlineMs: 60_000 },
      context: { mode: "compact", windowTokens: 8_192, reserveOutputTokens: 1_024, compactThreshold: 0.75 },
    },
    endpoint,
  );
  assert.equal(settings.contextWindow, 8_192);
  assert.equal(settings.usableWindow, 7_168);
  assert.equal(settings.compactionThresholdTokens, Math.floor(7_168 * 0.75));
});

test("2. Gauge context-chip TurnContext fields (known compact, limited without threshold, unknown window, setModel update)", () => {
  const config = {
    endpoints: [
      {
        id: "local",
        baseUrl: "http://127.0.0.1:1234/v1",
        discoverModels: false,
        models: [
          { id: "m-known", contextWindow: 10_000 },
          "m-unknown",
        ],
      },
    ],
    profiles: [
      {
        ...baseProfile,
        id: "compact-prof",
        model: "m-known",
        context: { mode: "compact", compactThreshold: 0.8, reserveOutputTokens: 2_000, keepRecentTurns: 2 },
      },
      {
        ...baseProfile,
        id: "limited-prof",
        model: "m-known",
        context: { mode: "limited", reserveOutputTokens: 2_000, keepRecentTurns: 4 },
      },
      {
        ...baseProfile,
        id: "unknown-prof",
        model: "m-unknown",
      },
    ],
    defaultProfile: "compact-prof",
  };

  // Compact mode with known window reports exact threshold and actual prompt_tokens (including cached input).
  installRuntime(config, {
    streamReplies: [makeReply("hi", { promptTokens: 3_500, completionTokens: 40, cachedTokens: 1_200 })],
  });
  plugin.openSession({ tabId: "chip-compact", config: { profile: "compact-prof" } });
  const initialInfo = plugin.sessionInfo("chip-compact");
  assert.deepEqual(initialInfo, {
    model: "m-known",
    context: {
      used_tokens: 0,
      window_tokens: 10_000,
      compaction_threshold_tokens: 6_400, // floor((10000 - 2000) * 0.8)
      cost_usd: null,
      source: "rotterdom",
    },
  });
  plugin.sendMessage("chip-compact", "hello");
  drain("chip-compact");
  assert.deepEqual(plugin.sessionInfo("chip-compact"), {
    model: "m-known",
    context: {
      used_tokens: 3_500,
      window_tokens: 10_000,
      compaction_threshold_tokens: 6_400,
      cost_usd: null,
      source: "rotterdom",
    },
  });
  // Switching to unknown-window model drops compaction_threshold_tokens and reports window_tokens=0 honestly.
  plugin.setModel("chip-compact", "m-unknown");
  const afterSwitch = plugin.sessionInfo("chip-compact");
  assert.equal(afterSwitch.model, "m-unknown");
  assert.deepEqual(afterSwitch.context, {
    used_tokens: 3_500,
    window_tokens: 0,
    cost_usd: null,
    source: "rotterdom",
  });
  assert.equal("compaction_threshold_tokens" in afterSwitch.context, false);
  plugin.closeSession("chip-compact");

  // Limited mode omits compaction_threshold_tokens so Gauge shows remaining until window_tokens.
  installRuntime(config, {
    streamReplies: [makeReply("ok", { promptTokens: 2_100, completionTokens: 25 })],
  });
  plugin.openSession({ tabId: "chip-limited", config: { profile: "limited-prof" } });
  plugin.sendMessage("chip-limited", "hello");
  drain("chip-limited");
  const limitedInfo = plugin.sessionInfo("chip-limited");
  assert.deepEqual(limitedInfo, {
    model: "m-known",
    context: {
      used_tokens: 2_100,
      window_tokens: 10_000,
      cost_usd: null,
      source: "rotterdom",
    },
  });
  assert.equal("compaction_threshold_tokens" in limitedInfo.context, false);
  plugin.closeSession("chip-limited");

  // Unknown window omits context before first reply, then reports window_tokens=0 + occupancy without threshold.
  installRuntime(config, {
    streamReplies: [makeReply("ok", { promptTokens: 900, completionTokens: 15 })],
  });
  plugin.openSession({ tabId: "chip-unknown", config: { profile: "unknown-prof" } });
  assert.equal(plugin.sessionInfo("chip-unknown").context, undefined);
  plugin.sendMessage("chip-unknown", "hello");
  drain("chip-unknown");
  const unknownInfo = plugin.sessionInfo("chip-unknown");
  assert.deepEqual(unknownInfo.context, {
    used_tokens: 900,
    window_tokens: 0,
    cost_usd: null,
    source: "rotterdom",
  });
  assert.equal("compaction_threshold_tokens" in unknownInfo.context, false);
  plugin.closeSession("chip-unknown");
});

test("3 & 4. Compaction triggers at threshold, preserves 4-layer prompt/pinnedState/atomic tool pairs/pending results, drops occupancy, and survives reload without duplicates", () => {
  const config = {
    endpoints: [
      {
        id: "local",
        baseUrl: "http://127.0.0.1:1234/v1",
        discoverModels: false,
        models: [{ id: "m-small", contextWindow: 4_000 }],
      },
    ],
    profiles: [
      {
        ...baseProfile,
        id: "compact-small",
        model: "m-small",
        context: {
          mode: "compact",
          compactThreshold: 0.8,
          reserveOutputTokens: 500,
          keepRecentTurns: 2,
          pinnedState: "PINNED_FACT_42",
          pinInitialUserTurn: true,
        },
      },
    ],
    defaultProfile: "compact-small",
  };
  // Usable window = 3500, threshold = floor(3500 * 0.8) = 2800.
  const summaryRequests = [];
  const env = installRuntime(config, {
    files: [["/project/notes.txt", "file-body-1"]],
    fetchHandler: (req) => {
      const body = JSON.parse(req.body);
      summaryRequests.push(body);
      return {
        status: 200,
        body: JSON.stringify(
          makeReply("SUMMARY_V1: Goal tracked, edited notes.txt, ready for step 3.", {
            promptTokens: 600,
            completionTokens: 40,
          }),
        ),
      };
    },
    streamReplies: [
      // Turn 1: user1 -> assistant1 (below threshold)
      makeReply("ack1", { promptTokens: 500, completionTokens: 20 }),
      // Turn 2: user2 -> assistant calls read_file -> tool result -> assistant2 (reports high occupancy 2750)
      makeReply("", {
        calls: [makeToolCall("call-read-1", "read_file", { path: "notes.txt" })],
        promptTokens: 1_200,
        completionTokens: 25,
      }),
      makeReply("read complete", { promptTokens: 2_780, completionTokens: 25 }),
      // Turn 3: user3 pushes estimatedPromptTokens >= 2800 -> triggers pre-request compaction!
      // Post-compaction response reports actual dropped occupancy (720).
      makeReply("post-compaction answer", { promptTokens: 720, completionTokens: 30 }),
    ],
  });

  plugin.openSession({
    tabId: "compact-sess",
    systemPrompt: "OPAQUE_HOST_LAYER_2",
    customPrompt: "INITIAL_CUSTOM_LAYER_3",
    identity: { tabId: "compact-sess", teamId: "team-ctx", cwd: "/project", role: "worker" },
    config: { profile: "compact-small" },
  });

  plugin.sendMessage("compact-sess", "INITIAL_GOAL_TURN_0");
  drain("compact-sess");
  assert.equal(summaryRequests.length, 0);

  plugin.sendMessage("compact-sess", "read notes please");
  drain("compact-sess");
  assert.equal(summaryRequests.length, 0);
  assert.equal(plugin.sessionInfo("compact-sess").context.used_tokens, 2_780);

  // Update Layer 3 custom prompt between turns to prove fresh composition after compaction.
  plugin.setSessionPrompt("compact-sess", { customPrompt: "UPDATED_CUSTOM_LAYER_3" });

  // Turn 3 crosses 2800 threshold -> triggers tool-less summarization before request!
  plugin.sendMessage("compact-sess", "continue with step 3 " + "x".repeat(120));
  // Right after sendMessage (before post-compaction reply finishes), occupancy already dropped!
  assert.equal(summaryRequests.length, 1);
  assert.equal(summaryRequests[0].stream, false);
  assert.equal(summaryRequests[0].tools, undefined);
  assert.ok(summaryRequests[0].max_tokens <= 500);
  const immediateContext = plugin.sessionInfo("compact-sess").context;
  assert.ok(immediateContext.used_tokens < 2_780, `expected immediate drop, got ${immediateContext.used_tokens}`);
  assert.equal(immediateContext.compaction_threshold_tokens, 2_800);

  // Complete the post-compaction request.
  const polled = drain("compact-sess");
  assert.equal(polled.done, true);

  // Occupancy now equals post-compaction request's actual prompt_tokens (720).
  assert.equal(plugin.sessionInfo("compact-sess").context.used_tokens, 720);

  // Verify wire request sent after compaction:
  const postCompactReq = env.streamRequests.at(-1);
  // Layer 1 identity + Layer 2 untouched host context + updated Layer 3 custom prompt are verbatim in messages[0].
  const sysMsg = postCompactReq.messages[0].content;
  assert.ok(sysMsg.includes("Rotterdom"));
  assert.ok(sysMsg.includes("compact-sess"));
  assert.ok(sysMsg.includes("OPAQUE_HOST_LAYER_2"));
  assert.ok(sysMsg.includes("UPDATED_CUSTOM_LAYER_3"));
  assert.equal(sysMsg.includes("INITIAL_CUSTOM_LAYER_3"), false);
  // Pinned state, pinned initial user turn, and compaction summary appear cleanly in wire turns.
  const wireContents = postCompactReq.messages.slice(1).map((m) => m.content || "");
  assert.ok(wireContents.some((c) => c.includes("PINNED_FACT_42")));
  assert.ok(wireContents.some((c) => c.includes("INITIAL_GOAL_TURN_0")));
  assert.ok(wireContents.some((c) => c.includes("SUMMARY_V1")));
  // Atomic tool call/result pairing stays valid (zero orphan tool results or unmatched tool calls).
  for (let i = 1; i < postCompactReq.messages.length; i++) {
    const m = postCompactReq.messages[i];
    if (m.role === "tool") {
      const prevAssistant = postCompactReq.messages.slice(1, i).reverse().find((x) => x.role === "assistant");
      assert.ok(prevAssistant?.tool_calls?.some((c) => c.id === m.tool_call_id));
    }
  }

  // Verify truthful UI rows emitted for compaction.
  const dividers = polled.messages.filter((m) => m.timelineMarker?.kind === "context_compaction");
  const summaries = polled.messages.filter((m) => m.systemSubtype === "compact_summary");
  assert.equal(dividers.length, 1);
  assert.equal(dividers[0].type, "system");
  assert.equal(dividers[0].systemSubtype, "contextCompaction");
  assert.match(dividers[0].content, /Context compacted \(\d+ turns summarized\)/);
  assert.equal(summaries.length, 1);
  assert.equal(summaries[0].type, "system");
  assert.equal(summaries[0].content, "SUMMARY_V1: Goal tracked, edited notes.txt, ready for step 3.");

  // Persisted History v2 checks.
  const persisted = JSON.parse(env.files.get("/instance/rotterdom/session-compact-sess.json"));
  assert.equal(persisted.version, HISTORY_VERSION);
  assert.equal(persisted.compaction.mode, "compact");
  assert.equal(persisted.compaction.epoch, 1);
  assert.equal(persisted.compaction.summary, "SUMMARY_V1: Goal tracked, edited notes.txt, ready for step 3.");
  assert.ok(persisted.compaction.compactedTurnCount > 0);
  assert.equal(persisted.ledger["call-read-1"].state, "completed");

  // Session close + reopen restores exact rows without duplicate markers or re-compaction.
  plugin.closeSession("compact-sess");
  plugin.openSession({
    tabId: "compact-sess",
    systemPrompt: "OPAQUE_HOST_LAYER_2",
    identity: { tabId: "compact-sess", teamId: "team-ctx", cwd: "/project", role: "worker" },
    config: { profile: "compact-small" },
  });
  assert.equal(summaryRequests.length, 1); // No re-compaction on reload!
  const reloaded = plugin.poll("compact-sess");
  const reloadedDividers = reloaded.messages.filter((m) => m.timelineMarker?.kind === "context_compaction");
  const reloadedSummaries = reloaded.messages.filter((m) => m.systemSubtype === "compact_summary");
  assert.equal(reloadedDividers.length, 1);
  assert.equal(reloadedDividers[0].id, dividers[0].id);
  assert.equal(reloadedSummaries.length, 1);
  assert.equal(reloadedSummaries[0].id, summaries[0].id);
  assert.equal(reloadedSummaries[0].content, summaries[0].content);
  assert.equal(plugin.sessionInfo("compact-sess").context.used_tokens, 720);
  plugin.closeSession("compact-sess");
});

test("5. Compaction failure fails truthfully without corrupting history, losing pending tool results, or replaying tool calls", () => {
  const config = {
    endpoints: [
      {
        id: "local",
        baseUrl: "http://127.0.0.1:1234/v1",
        discoverModels: false,
        models: [{ id: "m-small", contextWindow: 4_000 }],
      },
    ],
    profiles: [
      {
        ...baseProfile,
        id: "compact-fail",
        model: "m-small",
        context: { mode: "compact", compactThreshold: 0.7, reserveOutputTokens: 500, keepRecentTurns: 1 },
      },
    ],
    defaultProfile: "compact-fail",
  };
  // Usable = 3500, threshold = 2450.
  let fileWrites = 0;
  const env = installRuntime(config, {
    fetchHandler: () => ({ status: 503, error: "upstream unavailable", body: "" }),
    streamReplies: [
      makeReply("turn1", { promptTokens: 400, completionTokens: 20 }),
      // Turn 2 emits a write_file tool call with high occupancy (2400).
      // After write_file succeeds, next request crosses 2450 -> compaction triggers and fails with HTTP 503!
      makeReply("", {
        calls: [makeToolCall("call-write-once", "write_file", { path: "out.txt", content: "durable", expected: "" })],
        promptTokens: 2_440,
        completionTokens: 25,
      }),
    ],
  });
  const origWrite = globalThis.host.writeFileAtomic;
  globalThis.host.writeFileAtomic = (p, s) => {
    if (p === "/project/out.txt") fileWrites++;
    return origWrite(p, s);
  };

  plugin.openSession({ tabId: "fail-sess", config: { profile: "compact-fail" } });
  plugin.sendMessage("fail-sess", "first message");
  drain("fail-sess");
  plugin.sendMessage("fail-sess", "write file now");
  const polled = drain("fail-sess");

  assert.equal(polled.done, true);
  assert.equal(fileWrites, 1);
  // Truthful system error row emitted; no fake compaction marker or summary!
  assert.equal(polled.messages.filter((m) => m.timelineMarker?.kind === "context_compaction").length, 0);
  assert.equal(polled.messages.filter((m) => m.systemSubtype === "compact_summary").length, 0);
  const stopRow = polled.messages.at(-1);
  assert.equal(stopRow.type, "system");
  assert.match(stopRow.content, /compaction failed/i);

  // Persisted history stays uncorrupted and preserves the pending tool result and settled call ledger!
  const persisted = JSON.parse(env.files.get("/instance/rotterdom/session-fail-sess.json"));
  assert.equal(persisted.compaction, undefined);
  assert.equal(persisted.ledger["call-write-once"].state, "completed");
  const pendingToolTurn = persisted.turns.find((t) => t.role === "tool" && t.toolCallId === "call-write-once");
  assert.ok(pendingToolTurn, "pending tool result must not be lost on compaction failure");
  assert.ok(JSON.parse(pendingToolTurn.content).written === true);
  plugin.closeSession("fail-sess");
});

test("6. Bounded call ledger folds older calls into compact fingerprints, preserves at-most-once & collision refusal across reload, and refuses at fingerprint cap with zero silent eviction", () => {
  const history = createHistory("bounded-ledger", baseProfile);
  const bounds = { recentLimit: 3, recentMaxBytes: 64 * 1024, fingerprintLimit: 4 };

  // Admit 3 calls into the bounded recent window (ledger=3, fingerprints=0).
  for (let i = 1; i <= 3; i++) {
    const sig = callSignature("write_file", JSON.stringify({ path: `f${i}.txt`, content: `v${i}`, expected: "" }), baseProfile);
    assert.equal(claim(history, `c${i}`, sig, bounds), null);
    // Mark c2 as uncertain (claimed) and c1/c3 as completed.
    if (i !== 2) complete(history, `c${i}`, JSON.stringify({ ok: i }));
  }
  assert.equal(Object.keys(history.ledger).length, 3);
  assert.equal(history.callFingerprints.length, 0);

  // Admit 4 more calls (c4..c7) -> folds c1, c3 (completed first), then c2 (uncertain), then c4 into callFingerprints (4 = cap!).
  for (let i = 4; i <= 7; i++) {
    const sig = callSignature("write_file", JSON.stringify({ path: `f${i}.txt`, content: `v${i}`, expected: "" }), baseProfile);
    assert.equal(claim(history, `c${i}`, sig, bounds), null);
    complete(history, `c${i}`, JSON.stringify({ ok: i }));
  }
  assert.equal(Object.keys(history.ledger).length, 3);
  assert.equal(history.callFingerprints.length, 4);

  // Verify compact fingerprint shape { id, argsDigest, state: "uncertain" | "settled" }.
  const fp1 = history.callFingerprints.find((fp) => fp.id === "c1");
  const fp2 = history.callFingerprints.find((fp) => fp.id === "c2");
  assert.deepEqual(Object.keys(fp1).sort(), ["argsDigest", "id", "state"]);
  assert.equal(fp1.state, "settled");
  assert.equal(fp2.state, "uncertain");
  assert.equal(fp1.argsDigest, digestCallSignature(callSignature("write_file", JSON.stringify({ expected: "", content: "v1", path: "f1.txt" }), baseProfile)));

  // At-most-once refusal on folded settled call (same args, reordered JSON keys) -> refuses replay!
  const sig1Reordered = callSignature("write_file", JSON.stringify({ expected: "", path: "f1.txt", content: "v1" }), baseProfile);
  assert.match(claim(history, "c1", sig1Reordered, bounds), /settled|never replayed/i);

  // Altered-argument collision refusal on folded call -> refuses!
  const sig1Altered = callSignature("write_file", JSON.stringify({ path: "f1.txt", content: "TAMPERED", expected: "" }), baseProfile);
  assert.match(claim(history, "c1", sig1Altered, bounds), /different arguments/i);

  // Cross-ID uncertain effect refusal on folded uncertain call c2!
  const sig2SameArgs = callSignature("write_file", JSON.stringify({ expected: "", content: "v2", path: "f2.txt" }), baseProfile);
  assert.match(claim(history, "brand-new-id-for-c2", sig2SameArgs, bounds), /unconfirmed; never replayed/i);

  // Fingerprint cap reached (4/4): admitting a brand-new call c8 MUST throw CallLedgerLimitError requiring a fresh session, with ZERO silent eviction!
  const snapshotBeforeCap = JSON.stringify({ ledger: history.ledger, callFingerprints: history.callFingerprints });
  const sig8 = callSignature("write_file", JSON.stringify({ path: "f8.txt", content: "v8", expected: "" }), baseProfile);
  assert.throws(() => claim(history, "c8", sig8, bounds), (err) => {
    assert.ok(err instanceof CallLedgerLimitError);
    assert.match(err.message, /fresh session/i);
    return true;
  });
  // Zero silent eviction: ledger and fingerprints are byte-identical before and after cap refusal, and c1 is still protected!
  assert.equal(JSON.stringify({ ledger: history.ledger, callFingerprints: history.callFingerprints }), snapshotBeforeCap);
  assert.equal(history.callFingerprints.length, 4);
  assert.ok(history.callFingerprints.some((fp) => fp.id === "c1"));
  assert.match(claim(history, "c1", sig1Altered, bounds), /different arguments/i);

  // Verify recover() respects folded fingerprints too.
  history.turns.push({
    role: "assistant",
    content: "",
    toolCalls: [
      { id: "c1", name: "write_file", arguments: "{}" },
      { id: "c2", name: "write_file", arguments: "{}" },
    ],
  });
  recover(history);
  assert.match(history.turns.find((t) => t.toolCallId === "c1").content, /already settled/);
  assert.match(history.turns.find((t) => t.toolCallId === "c2").content, /unconfirmed/);

  // Verify production defaults are finite and bounded.
  assert.equal(LEDGER_RECENT_LIMIT, 64);
  assert.equal(CALL_FINGERPRINT_LIMIT, 2048);

  // Verify live session refusal at fingerprint cap stops cleanly without executing the tool or evicting fingerprints.
  const capConfig = {
    endpoints: [{ id: "local", baseUrl: "http://127.0.0.1:1234/v1", discoverModels: false, models: [{ id: "m-cap", contextWindow: 16_000 }] }],
    profiles: [{ ...baseProfile, id: "cap-prof", model: "m-cap" }],
    defaultProfile: "cap-prof",
  };
  let capFileWrites = 0;
  const capEnv = installRuntime(capConfig, {
    streamReplies: [
      makeReply("", { calls: [makeToolCall("overflow-call", "write_file", { path: "nope.txt", content: "x", expected: "" })] }),
    ],
  });
  const capOrigWrite = globalThis.host.writeFileAtomic;
  globalThis.host.writeFileAtomic = (p, s) => {
    if (p === "/project/nope.txt") capFileWrites++;
    return capOrigWrite(p, s);
  };
  plugin.openSession({ tabId: "cap-live", config: { profile: "cap-prof" } });
  plugin.closeSession("cap-live");
  // Seed persisted History v2 at exact LEDGER_RECENT_LIMIT + CALL_FINGERPRINT_LIMIT.
  const capPath = "/instance/rotterdom/session-cap-live.json";
  const seeded = JSON.parse(capEnv.files.get(capPath));
  for (let i = 0; i < LEDGER_RECENT_LIMIT; i++) {
    seeded.ledger[`recent-${i}`] = { signature: `read_file:{"path":"r${i}"}`, state: "completed", result: "{}" };
  }
  seeded.callFingerprints = Array.from({ length: CALL_FINGERPRINT_LIMIT }, (_, i) => ({
    id: `fp-${i}`,
    argsDigest: digestCallSignature(`read_file:{"path":"f${i}"}`),
    state: "settled",
  }));
  capEnv.files.set(capPath, JSON.stringify(seeded));

  plugin.openSession({ tabId: "cap-live", config: { profile: "cap-prof" } });
  plugin.sendMessage("cap-live", "try writing");
  const capPolled = drain("cap-live");
  assert.equal(capPolled.done, true);
  assert.equal(capFileWrites, 0);
  assert.match(capPolled.messages.at(-1).content, /fresh session/i);
  const afterCap = JSON.parse(capEnv.files.get(capPath));
  assert.equal(afterCap.callFingerprints.length, CALL_FINGERPRINT_LIMIT);
  assert.equal(afterCap.callFingerprints[0].id, "fp-0"); // Oldest fingerprint NOT evicted!
  plugin.closeSession("cap-live");
});

test("7. mode=limited executes multi-turn + tools with ZERO summarization calls, pins Layer 1 + pinnedState + pending tool results, emits context_epoch_boundary, and fails closed on unknown window or indivisible overflow", () => {
  // 7a. Unknown window in limited mode fails closed immediately.
  const unknownLimitedConfig = {
    endpoints: [{ id: "local", baseUrl: "http://127.0.0.1:1234/v1", discoverModels: false, models: ["m-unknown"] }],
    profiles: [{ ...baseProfile, id: "lim-unknown", model: "m-unknown", context: { mode: "limited" } }],
    defaultProfile: "lim-unknown",
  };
  installRuntime(unknownLimitedConfig);
  assert.throws(
    () => plugin.openSession({ tabId: "lim-bad", config: { profile: "lim-unknown" } }),
    /limited context mode requires a known contextWindow/i,
  );

  // 7b. Multi-turn + tool-using exchange within a small window: ZERO summarization requests, Layer 1 pinned, non-summary boundary row, atomic tool pairs preserved!
  const limitedConfig = {
    endpoints: [
      {
        id: "local",
        baseUrl: "http://127.0.0.1:1234/v1",
        discoverModels: false,
        models: [{ id: "m-tight", contextWindow: 1_800 }],
      },
    ],
    profiles: [
      {
        ...baseProfile,
        id: "lim-tight",
        model: "m-tight",
        allow: ["read_file", "write_file"],
        context: {
          mode: "limited",
          reserveOutputTokens: 300,
          keepRecentTurns: 4,
          pinnedState: "PINNED_LIMITED_STATE_99",
          pinInitialUserTurn: true,
        },
      },
    ],
    defaultProfile: "lim-tight",
  };
  // Usable window = 1500 tokens.
  const env = installRuntime(limitedConfig, {
    files: [["/project/a.txt", "alpha-content"]],
    fetchHandler: () => {
      throw new Error("limited mode must NEVER issue a summarization HTTP request");
    },
    streamReplies: [
      makeReply("r1 " + "a".repeat(360), { promptTokens: 700, completionTokens: 120 }),
      makeReply("", {
        calls: [makeToolCall("lim-read-1", "read_file", { path: "a.txt" })],
        promptTokens: 900,
        completionTokens: 40,
      }),
      makeReply("r2 " + "b".repeat(360), { promptTokens: 1_050, completionTokens: 120 }),
      makeReply("r3 " + "c".repeat(360), { promptTokens: 1_100, completionTokens: 120 }),
      makeReply("r4 final", { promptTokens: 950, completionTokens: 30 }),
    ],
  });

  plugin.openSession({
    tabId: "lim-sess",
    systemPrompt: "OPAQUE_HOST_LIMITED",
    identity: { tabId: "lim-sess", teamId: "team-lim", cwd: "/project", role: "worker" },
    config: { profile: "lim-tight" },
  });

  plugin.sendMessage("lim-sess", "INITIAL_LIMITED_PROMPT_0");
  drain("lim-sess");
  plugin.sendMessage("lim-sess", "second turn " + "d".repeat(300));
  drain("lim-sess");
  plugin.sendMessage("lim-sess", "third turn " + "e".repeat(300));
  drain("lim-sess");
  plugin.sendMessage("lim-sess", "fourth turn " + "f".repeat(300));
  const polled = drain("lim-sess");

  assert.equal(polled.done, true);
  // ZERO summarization fetches!
  assert.equal(env.fetchRequests.length, 0);

  // Layer 1 harness identity + Layer 2 host context + pinnedState + initial user turn stay pinned in EVERY request!
  for (const req of env.streamRequests) {
    const sys = req.messages[0].content;
    assert.ok(sys.includes("Rotterdom"), "Layer 1 harness identity must stay pinned");
    assert.ok(sys.includes("lim-sess"), "Layer 1 tab identity must stay pinned");
    assert.ok(sys.includes("team-lim"), "Layer 1 team identity must stay pinned");
    assert.ok(sys.includes("OPAQUE_HOST_LIMITED"), "Layer 2 host context must stay intact");
    const wire = req.messages.slice(1).map((m) => m.content || "");
    assert.ok(wire.some((c) => c.includes("PINNED_LIMITED_STATE_99")));
    assert.ok(wire.some((c) => c.includes("INITIAL_LIMITED_PROMPT_0")));
  }

  // Emits truthful non-summary context_epoch_boundary row and NEVER compact_summary or context_compaction!
  const boundaryRows = polled.messages.filter((m) => m.systemSubtype === "context_epoch_boundary");
  assert.ok(boundaryRows.length >= 1, "expected at least one limited-context eviction notice");
  assert.match(boundaryRows[0].content, /evicted without summarization/i);
  assert.equal(polled.messages.filter((m) => m.systemSubtype === "compact_summary").length, 0);
  assert.equal(polled.messages.filter((m) => m.timelineMarker?.kind === "context_compaction").length, 0);

  // Evicted call lim-read-1 still retained in ledger/fingerprints across reload!
  const saved = JSON.parse(env.files.get("/instance/rotterdom/session-lim-sess.json"));
  assert.equal(saved.compaction.mode, "limited");
  assert.equal(saved.compaction.summary, undefined);
  assert.ok(saved.compaction.evictedTurnCount > 0);
  assert.equal(saved.ledger["lim-read-1"].state, "completed");

  // Reload preserves boundary row cleanly without duplication.
  plugin.closeSession("lim-sess");
  plugin.openSession({
    tabId: "lim-sess",
    systemPrompt: "OPAQUE_HOST_LIMITED",
    identity: { tabId: "lim-sess", teamId: "team-lim", cwd: "/project", role: "worker" },
    config: { profile: "lim-tight" },
  });
  const reloadedBoundaries = plugin.poll("lim-sess").messages.filter((m) => m.systemSubtype === "context_epoch_boundary");
  assert.equal(reloadedBoundaries.length, boundaryRows.length);
  assert.equal(reloadedBoundaries[0].id, boundaryRows[0].id);

  // 7c. Indivisible overflow in limited mode fails closed (never truncates or drops pending tool result).
  const hugeTurn = "Z".repeat(6_000);
  plugin.sendMessage("lim-sess", hugeTurn);
  const overflowPolled = drain("lim-sess");
  assert.equal(overflowPolled.done, true);
  assert.equal(overflowPolled.messages.at(-1).type, "system");
  assert.match(overflowPolled.messages.at(-1).content, /context window exceeded/i);
  assert.equal(env.fetchRequests.length, 0); // Still zero summarization calls!
  plugin.closeSession("lim-sess");

  // Pure unit proof: pending tool call/result group exceeding window fails closed in planLimitedWindow.
  const groups = groupAtomicTurns([
    { role: "user", content: "start" },
    { role: "assistant", content: "", toolCalls: [{ id: "big-tool", name: "read_file", arguments: '{"path":"huge"}' }] },
    { role: "tool", toolCallId: "big-tool", content: "X".repeat(3_000) },
  ]);
  assert.equal(groups.length, 2); // Atomic tool call + result stayed together!
  const tinyResolved = resolveContextSettings(
    { ...baseProfile, context: { mode: "limited", windowTokens: 800, reserveOutputTokens: 200 } },
    { id: "local", baseUrl: "http://127.0.0.1:1234/v1", models: ["m-tight"] },
  );
  assert.throws(() => planLimitedWindow(groups, tinyResolved, 200), /context window exceeded/i);
});

test("8. History v2 cleanly rejects legacy v1 persisted files with no migration shim, and bundled limited profile exists", () => {
  const config = {
    endpoints: [{ id: "local", baseUrl: "http://127.0.0.1:1234/v1", discoverModels: false, models: [{ id: "m1", contextWindow: 8_192 }] }],
    root: "/project",
    model: "m1",
  };
  const v1History = {
    version: 1,
    id: "legacy-v1",
    profile: { ...baseProfile, model: "m1" },
    turns: [{ role: "user", content: "old" }],
    ledger: {},
    run: 1,
  };
  const env = installRuntime(config, {
    files: [["/instance/rotterdom/session-legacy-v1.json", JSON.stringify(v1History)]],
  });

  // Legacy v1 rejected cleanly on load (zero migration shim!).
  assert.throws(
    () => plugin.openSession({ tabId: "legacy-v1", config: { profile: "coding" } }),
    /unsupported persisted history version: 1/i,
  );
  // Original file untouched (not silently migrated).
  assert.equal(JSON.parse(env.files.get("/instance/rotterdom/session-legacy-v1.json")).version, 1);

  // Bundled presets include the predefined bakeable "limited" profile.
  const presets = plugin.listPresets();
  assert.ok(presets.some((p) => p.id === "limited"));
  plugin.openSession({ tabId: "bundled-limited", config: { profile: "limited" } });
  const limInfo = plugin.sessionInfo("bundled-limited");
  assert.equal(limInfo.context.window_tokens, 8_192);
  assert.equal("compaction_threshold_tokens" in limInfo.context, false);
  plugin.closeSession("bundled-limited");
});

test("9. Arbitrary turns.length > 1000 brick wall is removed for long sessions", () => {
  const config = {
    endpoints: [{ id: "local", baseUrl: "http://127.0.0.1:1234/v1", discoverModels: false, models: [{ id: "m-long", contextWindow: 64_000 }] }],
    profiles: [{ ...baseProfile, id: "long-prof", model: "m-long" }],
    defaultProfile: "long-prof",
  };
  const env = installRuntime(config, {
    streamReplies: [makeReply("still works", { promptTokens: 2_000, completionTokens: 20 })],
  });
  plugin.openSession({ tabId: "long-sess", config: { profile: "long-prof" } });
  plugin.closeSession("long-sess");

  const path = "/instance/rotterdom/session-long-sess.json";
  const persisted = JSON.parse(env.files.get(path));
  persisted.turns = Array.from({ length: 1_005 }, (_, i) => ({
    role: i % 2 === 0 ? "user" : "assistant",
    content: "ok",
    sourceId: `t-${i}`,
    rowSeq: i,
  }));
  persisted.nextRow = 1_005;
  env.files.set(path, JSON.stringify(persisted));

  plugin.openSession({ tabId: "long-sess", config: { profile: "long-prof" } });
  // Must NOT throw "history limit reached; open a new session" at 1005 turns!
  plugin.sendMessage("long-sess", "turn 1006");
  const polled = drain("long-sess");
  assert.equal(polled.done, true);
  assert.equal(polled.messages.at(-1).content, "still works");
  plugin.closeSession("long-sess");
});

test("10. compactInstructions (default vs custom, <= 4 KiB cap, strictly tool-less) and History v2 restore of specialized full_custom session", () => {
  // 10a. Validation enforces non-empty, NUL-free, <= 4096 bytes and default prompt omits domain section when absent.
  for (const bad of ["", "   \n\t ", "has\0nul", "x".repeat(4097)]) {
    assert.throws(
      () => validateSpecializationContext({ mode: "compact", compactInstructions: bad }),
      /compactInstructions/,
    );
  }
  const defaultPrompt = buildCompactionSystemPrompt(undefined);
  assert.equal(defaultPrompt.includes("Domain-specific compaction instructions"), false);
  const customPromptText = buildCompactionSystemPrompt("Preserve BPM, bar ranges, clip IDs, and project handle.");
  assert.ok(customPromptText.includes(defaultPrompt));
  assert.ok(customPromptText.includes("Preserve BPM, bar ranges, clip IDs, and project handle."));

  const config = {
    endpoints: [
      {
        id: "local",
        baseUrl: "http://127.0.0.1:1234/v1",
        discoverModels: false,
        models: [{ id: "m-studio", contextWindow: 4_000 }],
      },
    ],
    profiles: [
      {
        ...baseProfile,
        id: "coding",
        model: "m-studio",
        allow: ["read_file", "write_file", "shell"],
      },
    ],
    defaultProfile: "coding",
  };

  // 10b. Default compaction when compactInstructions is omitted uses default compaction system prompt.
  const defaultSummaryReqs = [];
  installRuntime(config, {
    fetchHandler: (req) => {
      defaultSummaryReqs.push(JSON.parse(req.body));
      return { status: 200, body: JSON.stringify(makeReply("DEFAULT_SUMMARY", { promptTokens: 400, completionTokens: 20 })) };
    },
    streamReplies: [
      makeReply("turn1", { promptTokens: 800, completionTokens: 20 }),
      makeReply("turn2", { promptTokens: 1_600, completionTokens: 20 }),
      makeReply("turn3", { promptTokens: 2_850, completionTokens: 20 }),
      makeReply("turn4", { promptTokens: 500, completionTokens: 20 }),
    ],
  });
  plugin.openSession({
    tabId: "default-compact-prompt",
    config: { profile: "coding" },
  });
  plugin.sendMessage("default-compact-prompt", "first");
  drain("default-compact-prompt");
  plugin.sendMessage("default-compact-prompt", "second");
  drain("default-compact-prompt");
  plugin.sendMessage("default-compact-prompt", "third");
  drain("default-compact-prompt");
  plugin.sendMessage("default-compact-prompt", "fourth " + "y".repeat(120));
  drain("default-compact-prompt");
  assert.equal(defaultSummaryReqs.length, 1);
  assert.equal(defaultSummaryReqs[0].tools, undefined);
  assert.equal(defaultSummaryReqs[0].messages[0].content, defaultPrompt);
  plugin.closeSession("default-compact-prompt");

  // 10c. Specialized full_custom session with custom compactInstructions + pinnedState:
  // compaction passes custom instructions tool-lessly AND reload preserves full_custom + specialization + compactInstructions + compaction state.
  const studioInstructions = "Preserve BPM=124, bar ranges, clip IDs (clip_a, clip_b), section map, and project handle.";
  const studioSummaryReqs = [];
  const env = installRuntime(config, {
    fetchHandler: (req) => {
      const body = JSON.parse(req.body);
      studioSummaryReqs.push(body);
      return {
        status: 200,
        body: JSON.stringify(
          makeReply(`STUDIO_SUMMARY_${studioSummaryReqs.length}: BPM=124 clip_a bars 1-8`, {
            promptTokens: 450,
            completionTokens: 25,
          }),
        ),
      };
    },
    streamReplies: [
      makeReply("a1", { promptTokens: 2_850, completionTokens: 20 }),
      makeReply("a2", { promptTokens: 2_860, completionTokens: 20 }),
      makeReply("a3-after-reload", { promptTokens: 600, completionTokens: 20 }),
    ],
  });

  const studioSpec = {
    id: "audio-studio",
    harness: "rotterdom",
    source: "team",
    revision: 2,
    displayName: "Audio Studio",
    summary: "DAW arrangement specialist",
    basePrompt: "OPAQUE_STUDIO_BASE",
    promptMode: "full_custom",
    context: {
      mode: "compact",
      windowTokens: 4_000,
      compactThreshold: 0.8,
      reserveOutputTokens: 500,
      keepRecentTurns: 1,
      pinnedState: "PROJECT_HANDLE=daw_proj_7",
      compactInstructions: studioInstructions,
    },
    tools: { policy: "exclusive", allow: ["read_file"] },
  };

  plugin.openSession({
    tabId: "studio-sess",
    customPrompt: "FULL_CUSTOM_STUDIO_PROMPT_V1",
    promptMode: "full_custom",
    specialization: studioSpec,
    identity: { tabId: "studio-sess", teamId: "team-audio", cwd: "/project", role: "worker" },
    config: { profile: "coding" },
  });

  plugin.sendMessage("studio-sess", "set tempo to 124 bpm");
  drain("studio-sess");
  // Turn 2 crosses threshold (2800) -> triggers compaction #1 with custom studioInstructions!
  plugin.sendMessage("studio-sess", "add clip_a bars 1-8 " + "q".repeat(120));
  drain("studio-sess");

  assert.equal(studioSummaryReqs.length, 1);
  assert.equal(studioSummaryReqs[0].tools, undefined);
  assert.ok(studioSummaryReqs[0].messages[0].content.includes(studioInstructions));
  // Exclusive tool policy never broadened by compactInstructions.
  assert.deepEqual(env.streamRequests[0].tools.map((t) => t.function.name), ["read_file"]);
  assert.equal(env.streamRequests[0].messages[0].content, "FULL_CUSTOM_STUDIO_PROMPT_V1");

  // Verify History v2 persists promptMode, customPrompt, basePrompt, specializationId, pinnedState, compactInstructions, and compaction state.
  const persisted = JSON.parse(env.files.get("/instance/rotterdom/session-studio-sess.json"));
  assert.equal(persisted.version, HISTORY_VERSION);
  assert.equal(persisted.profile.promptMode, "full_custom");
  assert.equal(persisted.profile.customPrompt, "FULL_CUSTOM_STUDIO_PROMPT_V1");
  assert.equal(persisted.profile.basePrompt, "OPAQUE_STUDIO_BASE");
  assert.equal(persisted.profile.specializationId, "audio-studio");
  assert.equal(persisted.profile.context.compactInstructions, studioInstructions);
  assert.equal(persisted.profile.context.pinnedState, "PROJECT_HANDLE=daw_proj_7");
  assert.equal(persisted.compaction.epoch, 1);

  // Close and reopen WITHOUT re-passing specialization, customPrompt, or promptMode:
  // History v2 restore MUST preserve full_custom prompt, exclusive tools, pinnedState, compactInstructions, and compaction state!
  plugin.closeSession("studio-sess");
  plugin.openSession({
    tabId: "studio-sess",
    config: { profile: "coding" },
  });

  // Send another message after reload (turn 2 reported 2860 occupancy -> crosses 2800 threshold -> triggers compaction #2!).
  plugin.sendMessage("studio-sess", "bounce stems " + "w".repeat(120));
  const afterReload = drain("studio-sess");
  assert.equal(afterReload.done, true);

  // Compaction #2 after reload STILL received the restored custom compactInstructions and stayed tool-less!
  assert.equal(studioSummaryReqs.length, 2);
  assert.equal(studioSummaryReqs[1].tools, undefined);
  assert.ok(studioSummaryReqs[1].messages[0].content.includes(studioInstructions));
  assert.ok(studioSummaryReqs[1].messages[1].content.includes("STUDIO_SUMMARY_1"));

  // Post-reload model request preserved full_custom prompt, exclusive tool allowlist, pinnedState, and updated summary!
  const reloadedReq = env.streamRequests.at(-1);
  assert.equal(reloadedReq.messages[0].content, "FULL_CUSTOM_STUDIO_PROMPT_V1");
  assert.deepEqual(reloadedReq.tools.map((t) => t.function.name), ["read_file"]);
  const reloadedWire = reloadedReq.messages.slice(1).map((m) => m.content || "");
  assert.ok(reloadedWire.some((c) => c.includes("PROJECT_HANDLE=daw_proj_7")));
  assert.ok(reloadedWire.some((c) => c.includes("STUDIO_SUMMARY_2")));
  plugin.closeSession("studio-sess");
});

test("11. History v2 restore never widens authority, drops unverified pluginVerbs, validates persisted context, and respects fresh specialization", () => {
  const baseCfg = {
    endpoints: [
      {
        id: "local",
        baseUrl: "http://127.0.0.1:1234/v1",
        discoverModels: false,
        models: [{ id: "m-sec", contextWindow: 16_000 }],
      },
    ],
    profiles: [
      {
        ...baseProfile,
        id: "coding",
        model: "m-sec",
        allow: ["read_file", "write_file", "shell"],
        deny: [],
      },
    ],
    defaultProfile: "coding",
  };

  // Open specialized session with exclusive allow (read_file, write_file, plugin:ext:run).
  const env = installRuntime(baseCfg, {
    streamReplies: [makeReply("ok1"), makeReply("ok2")],
  });
  const spec = {
    id: "sec-spec",
    harness: "rotterdom",
    source: "plugin:ext",
    revision: 1,
    basePrompt: "OLD_SPEC_BASE",
    promptMode: "full_custom",
    context: { mode: "compact", windowTokens: 16_000, compactInstructions: "OLD_COMPACT_INSTR" },
    tools: { policy: "exclusive", allow: ["read_file", "write_file", "plugin:ext:run"] },
    pluginVerbs: [{ plugin: "ext", verb: "run", usage: "run", readOnly: true }],
  };
  plugin.openSession({
    tabId: "sec-sess",
    bindingNonce: "nonce-sec",
    customPrompt: "OLD_FULL_CUSTOM",
    promptMode: "full_custom",
    specialization: spec,
    config: { profile: "coding" },
  });
  plugin.sendMessage("sec-sess", "turn 1");
  drain("sec-sess");
  assert.deepEqual(
    env.streamRequests[0].tools.map((t) => t.function.name),
    ["read_file", "write_file", "plugin:ext:run"],
  );
  plugin.closeSession("sec-sess");

  // Reopen with narrowed current profile: write_file removed from allow, read_file denied, readOnly=true, and pluginVerbs NOT re-supplied by host!
  const narrowedCfg = {
    ...baseCfg,
    profiles: [
      {
        ...baseProfile,
        id: "coding",
        model: "m-sec",
        allow: ["read_file", "glob"],
        deny: ["read_file"],
        readOnly: true,
      },
    ],
  };
  const narrowedEnv = installRuntime(narrowedCfg, {
    files: env.files,
    streamReplies: [makeReply("narrowed")],
  });
  plugin.openSession({ tabId: "sec-sess", bindingNonce: "nonce-sec", config: { profile: "coding" } });
  plugin.sendMessage("sec-sess", "turn 2");
  drain("sec-sess");

  // Must NEVER resurrect write_file, glob (exclusive stays exclusive!), denied read_file, or unverified plugin:ext:run!
  assert.equal(narrowedEnv.streamRequests[0].tools, undefined);
  const persistedNarrow = JSON.parse(narrowedEnv.files.get("/instance/rotterdom/session-sec-sess.json"));
  assert.equal(persistedNarrow.profile.toolPolicy, "exclusive");
  assert.equal(persistedNarrow.profile.readOnly, true);
  assert.deepEqual(persistedNarrow.profile.allow, ["read_file"]); // intersected with current allow; plugin:ext:run dropped!
  assert.ok(persistedNarrow.profile.deny.includes("read_file"));
  assert.equal(persistedNarrow.profile.pluginVerbs, undefined);
  plugin.closeSession("sec-sess");

  // Reopening with a fresh ctx.specialization must NOT be clobbered by old.profile's promptMode/customPrompt/context!
  const freshEnv = installRuntime(baseCfg, {
    files: env.files,
    streamReplies: [makeReply("fresh-spec-reply")],
  });
  const freshSpec = {
    id: "fresh-spec",
    harness: "rotterdom",
    source: "team",
    revision: 2,
    basePrompt: "FRESH_SPEC_BASE",
    promptMode: "normal",
    context: { mode: "limited", windowTokens: 8_000, pinnedState: "FRESH_PIN" },
    tools: { policy: "exclusive", allow: ["read_file"] },
  };
  plugin.openSession({
    tabId: "sec-sess",
    bindingNonce: "nonce-sec",
    specialization: freshSpec,
    config: { profile: "coding" },
  });
  plugin.sendMessage("sec-sess", "turn 3");
  drain("sec-sess");
  const freshReq = freshEnv.streamRequests[0];
  assert.ok(freshReq.messages[0].content.includes("FRESH_SPEC_BASE"));
  assert.equal(freshReq.messages[0].content.includes("OLD_FULL_CUSTOM"), false);
  assert.ok(freshReq.messages.slice(1).some((m) => (m.content || "").includes("FRESH_PIN")));
  assert.equal(plugin.sessionInfo("sec-sess").context.window_tokens, 8_000);
  assert.equal("compaction_threshold_tokens" in plugin.sessionInfo("sec-sess").context, false);
  plugin.closeSession("sec-sess");

  // Non-specialized session reopen respects explicit current profile.context instead of overwriting with old.profile.context.
  const explicitCtxCfg = {
    ...baseCfg,
    profiles: [
      { ...baseProfile, id: "coding", model: "m-sec", context: { mode: "compact", windowTokens: 12_000 } },
    ],
  };
  const explicitEnv = installRuntime(explicitCtxCfg, { streamReplies: [makeReply("ok")] });
  plugin.openSession({ tabId: "plain-ctx", config: { profile: "coding" } });
  plugin.closeSession("plain-ctx");
  const updatedCtxCfg = {
    ...baseCfg,
    profiles: [
      { ...baseProfile, id: "coding", model: "m-sec", context: { mode: "compact", windowTokens: 6_000 } },
    ],
  };
  installRuntime(updatedCtxCfg, { files: explicitEnv.files });
  plugin.openSession({ tabId: "plain-ctx", config: { profile: "coding" } });
  assert.equal(plugin.sessionInfo("plain-ctx").context.window_tokens, 6_000);
  plugin.closeSession("plain-ctx");

  // Tampered/invalid persisted old.profile.context on disk fails closed on load.
  const tamperedPath = "/instance/rotterdom/session-plain-ctx.json";
  const tampered = JSON.parse(explicitEnv.files.get(tamperedPath));
  tampered.profile.context = { mode: "compact", compactInstructions: "bad\0nul" };
  explicitEnv.files.set(tamperedPath, JSON.stringify(tampered));
  installRuntime(baseCfg, { files: explicitEnv.files });
  assert.throws(
    () => plugin.openSession({ tabId: "plain-ctx", config: { profile: "coding" } }),
    /compactInstructions/,
  );
});

test("12. Multi-step consecutive tool runs compact in compact mode and evict in limited mode while pinning only the active tail tool group", () => {
  const files = [
    ["/project/f1.txt", "A".repeat(400)],
    ["/project/f2.txt", "B".repeat(400)],
    ["/project/f3.txt", "C".repeat(400)],
    ["/project/f4.txt", "D".repeat(400)],
  ];

  // 12a. mode=compact during a 4-step consecutive tool chain compacts earlier completed tool groups!
  const compactCfg = {
    endpoints: [{ id: "local", baseUrl: "http://127.0.0.1:1234/v1", discoverModels: false, models: [{ id: "m-tool", contextWindow: 3_000 }] }],
    profiles: [
      {
        ...baseProfile,
        id: "tool-compact",
        model: "m-tool",
        allow: ["read_file"],
        context: { mode: "compact", compactThreshold: 0.75, reserveOutputTokens: 500, keepRecentTurns: 1 },
      },
    ],
    defaultProfile: "tool-compact",
  };
  // Usable = 2500, threshold = floor(2500 * 0.75) = 1875.
  const summaryReqs = [];
  const compactEnv = installRuntime(compactCfg, {
    files,
    fetchHandler: (req) => {
      summaryReqs.push(JSON.parse(req.body));
      return { status: 200, body: JSON.stringify(makeReply("TOOL_CHAIN_SUMMARY: read f1..f2", { promptTokens: 400, completionTokens: 25 })) };
    },
    streamReplies: [
      makeReply("", { calls: [makeToolCall("t1", "read_file", { path: "f1.txt" })], promptTokens: 700, completionTokens: 20 }),
      makeReply("", { calls: [makeToolCall("t2", "read_file", { path: "f2.txt" })], promptTokens: 1_200, completionTokens: 20 }),
      makeReply("", { calls: [makeToolCall("t3", "read_file", { path: "f3.txt" })], promptTokens: 1_850, completionTokens: 20 }),
      makeReply("all tool steps done", { promptTokens: 750, completionTokens: 20 }),
    ],
  });
  plugin.openSession({ tabId: "tool-compact-sess", config: { profile: "tool-compact" } });
  plugin.sendMessage("tool-compact-sess", "read files sequentially");
  const compactPolled = drain("tool-compact-sess", 30);
  assert.equal(compactPolled.done, true);
  assert.equal(compactPolled.messages.at(-1).content, "all tool steps done");
  assert.equal(summaryReqs.length, 1);
  // Active pending tail tool result (t3) stayed verbatim in post-compaction request while earlier t1/t2 were compacted!
  const finalCompactReq = compactEnv.streamRequests.at(-1);
  assert.ok(finalCompactReq.messages.some((m) => m.role === "tool" && m.tool_call_id === "t3"));
  assert.equal(finalCompactReq.messages.some((m) => m.role === "tool" && m.tool_call_id === "t1"), false);
  plugin.closeSession("tool-compact-sess");

  // 12b. mode=limited during a 4-step consecutive tool chain evicts earlier tool groups with zero summarization calls!
  const limitedCfg = {
    endpoints: [{ id: "local", baseUrl: "http://127.0.0.1:1234/v1", discoverModels: false, models: [{ id: "m-lim-tool", contextWindow: 1_600 }] }],
    profiles: [
      {
        ...baseProfile,
        id: "tool-limited",
        model: "m-lim-tool",
        allow: ["read_file"],
        context: { mode: "limited", reserveOutputTokens: 300, keepRecentTurns: 2 },
      },
    ],
    defaultProfile: "tool-limited",
  };
  const limEnv = installRuntime(limitedCfg, {
    files,
    fetchHandler: () => {
      throw new Error("limited mode must never issue summarization calls");
    },
    streamReplies: [
      makeReply("", { calls: [makeToolCall("lt1", "read_file", { path: "f1.txt" })], promptTokens: 500, completionTokens: 20 }),
      makeReply("", { calls: [makeToolCall("lt2", "read_file", { path: "f2.txt" })], promptTokens: 750, completionTokens: 20 }),
      makeReply("", { calls: [makeToolCall("lt3", "read_file", { path: "f3.txt" })], promptTokens: 900, completionTokens: 20 }),
      makeReply("limited tool chain done", { promptTokens: 700, completionTokens: 20 }),
    ],
  });
  plugin.openSession({ tabId: "tool-lim-sess", config: { profile: "tool-limited" } });
  plugin.sendMessage("tool-lim-sess", "read files in limited mode");
  const limPolled = drain("tool-lim-sess", 30);
  assert.equal(limPolled.done, true);
  assert.equal(limPolled.messages.at(-1).content, "limited tool chain done");
  assert.equal(limEnv.fetchRequests.length, 0);
  assert.ok(limPolled.messages.some((m) => m.systemSubtype === "context_epoch_boundary"));
  const finalLimReq = limEnv.streamRequests.at(-1);
  assert.ok(finalLimReq.messages.some((m) => m.role === "tool" && m.tool_call_id === "lt3"));
  assert.equal(finalLimReq.messages.some((m) => m.role === "tool" && m.tool_call_id === "lt1"), false);
  plugin.closeSession("tool-lim-sess");
});

test("13. Bundled profiles scale reserveOutputTokens on 2K/4K models, recover() preserves rowSeq order after markers, window_tokens clamps <= 10M, and post-compaction overflow fails closed", () => {
  // 13a. Bundled coding and limited profiles open cleanly on 2048-token and 4096-token models.
  for (const ctxWin of [2_048, 4_096]) {
    const smallCfg = {
      endpoints: [{ id: "local", baseUrl: "http://127.0.0.1:1234/v1", discoverModels: false, models: [{ id: "m-small", contextWindow: ctxWin }] }],
      root: "/project",
      model: "m-small",
    };
    installRuntime(smallCfg);
    plugin.openSession({ tabId: `coding-${ctxWin}`, config: { profile: "coding" } });
    assert.equal(plugin.sessionInfo(`coding-${ctxWin}`).context.window_tokens, ctxWin);
    assert.ok(plugin.sessionInfo(`coding-${ctxWin}`).context.compaction_threshold_tokens > 0);
    plugin.closeSession(`coding-${ctxWin}`);

    plugin.openSession({ tabId: `limited-${ctxWin}`, config: { profile: "limited" } });
    assert.equal(plugin.sessionInfo(`limited-${ctxWin}`).context.window_tokens, ctxWin);
    assert.equal("compaction_threshold_tokens" in plugin.sessionInfo(`limited-${ctxWin}`).context, false);
    plugin.closeSession(`limited-${ctxWin}`);
  }

  // 13b. recover() assigns monotonic rowSeq after compaction markers and owning assistant/tool_call rows.
  const recCfg = {
    endpoints: [{ id: "local", baseUrl: "http://127.0.0.1:1234/v1", discoverModels: false, models: [{ id: "m-rec", contextWindow: 16_000 }] }],
    profiles: [{ ...baseProfile, id: "coding", model: "m-rec" }],
    defaultProfile: "coding",
  };
  const recEnv = installRuntime(recCfg);
  plugin.openSession({ tabId: "rec-order", config: { profile: "coding" } });
  plugin.closeSession("rec-order");
  const recPath = "/instance/rotterdom/session-rec-order.json";
  const recHist = JSON.parse(recEnv.files.get(recPath));
  recHist.events = [
    { id: "row_rec-order_5", type: "system", content: "Context compacted (2 turns summarized)", systemSubtype: "contextCompaction", timelineMarker: { kind: "context_compaction" }, seq: 5 },
  ];
  recHist.turns = [
    { role: "assistant", content: "calling tool", sourceId: "row_rec-order_8", rowSeq: 8, toolCalls: [{ id: "c-lost", name: "write_file", arguments: '{"path":"x"}', sourceId: "row_rec-order_9" }] },
  ];
  recHist.ledger = { "c-lost": { signature: 'write_file:{"path":"x"}', state: "claimed" } };
  recHist.nextRow = 10;
  recEnv.files.set(recPath, JSON.stringify(recHist));

  plugin.openSession({ tabId: "rec-order", config: { profile: "coding" } });
  const recRows = plugin.poll("rec-order").messages;
  const markerIdx = recRows.findIndex((r) => r.timelineMarker?.kind === "context_compaction");
  const callIdx = recRows.findIndex((r) => r.type === "tool_call" && r.toolId === "c-lost");
  const resultIdx = recRows.findIndex((r) => r.type === "tool_result" && r.toolId === "c-lost");
  assert.ok(markerIdx >= 0 && callIdx > markerIdx && resultIdx > callIdx, `expected marker < call < recovered result, got ${markerIdx}, ${callIdx}, ${resultIdx}`);
  plugin.closeSession("rec-order");

  // 13c. Oversized contextWindow (> 10_000_000) clamps to 10_000_000 for TurnContext::valid().
  const hugeEndpoint = { id: "local", baseUrl: "http://127.0.0.1:1234/v1", models: [{ id: "m-huge", contextWindow: 25_000_000 }] };
  assert.equal(resolveContextWindow({ ...baseProfile, model: "m-huge" }, hugeEndpoint), 10_000_000);
  const hugeResolved = resolveContextSettings({ ...baseProfile, model: "m-huge" }, hugeEndpoint);
  const hugeTurnCtx = buildTurnContext({ usedTokens: 500, windowTokens: 25_000_000, compactionThresholdTokens: 9_000_000, mode: "compact", updatedAt: 1, atTurnCount: 0, compactionEpoch: 0, measured: true }, hugeResolved);
  assert.equal(hugeTurnCtx.window_tokens, 10_000_000);
  assert.ok(hugeTurnCtx.compaction_threshold_tokens <= 10_000_000);

  // 13d. Post-compaction prompt that STILL exceeds usableWindow fails closed with ContextWindowError.
  const overflowCompactCfg = {
    endpoints: [{ id: "local", baseUrl: "http://127.0.0.1:1234/v1", discoverModels: false, models: [{ id: "m-tiny", contextWindow: 1_500 }] }],
    profiles: [
      {
        ...baseProfile,
        id: "tiny-compact",
        model: "m-tiny",
        allow: ["read_file"],
        context: { mode: "compact", compactThreshold: 0.5, reserveOutputTokens: 300, keepRecentTurns: 1 },
      },
    ],
    defaultProfile: "tiny-compact",
  };
  // Usable = 1200, threshold = 600. Summary returns 4500 chars (~1500 tokens), exceeding usableWindow=1200!
  const ovEnv = installRuntime(overflowCompactCfg, {
    fetchHandler: () => ({
      status: 200,
      body: JSON.stringify(makeReply("S".repeat(4_500), { promptTokens: 300, completionTokens: 200 })),
    }),
    streamReplies: [
      makeReply("turn1", { promptTokens: 650, completionTokens: 20 }),
    ],
  });
  plugin.openSession({ tabId: "post-compact-overflow", config: { profile: "tiny-compact" } });
  plugin.sendMessage("post-compact-overflow", "first");
  drain("post-compact-overflow");
  plugin.sendMessage("post-compact-overflow", "second " + "k".repeat(120));
  const ovPolled = drain("post-compact-overflow");
  assert.equal(ovPolled.done, true);
  assert.equal(ovPolled.messages.at(-1).type, "system");
  assert.match(ovPolled.messages.at(-1).content, /context window exceeded after compaction/i);
  assert.equal(ovEnv.streamRequests.length, 1); // Did NOT send oversized post-compaction request!
  plugin.closeSession("post-compact-overflow");
});
