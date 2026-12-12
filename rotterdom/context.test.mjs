import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { installTestHostIo, attachHostIo } = require("../scripts/host-io-fixture.cjs");
installTestHostIo();

import plugin from "./src/plugin.ts";
import { CATALOG_CACHE_TTL_MS, cachedDiscoveredContextWindow, clearCatalogCache } from "./src/catalog.ts";
import {
  CALL_FINGERPRINT_LIMIT,
  CallLedgerLimitError,
  HISTORY_VERSION,
  LEDGER_RECENT_LIMIT,
  callSignature,
  claim,
  complete,
  createHistory,
  decodeHistoryLog,
  HISTORY_CONTEXT_LOAD_BYTES,
  HISTORY_FIRST_PAGE_ROWS,
  decodeTranscript,
  digestCallSignature,
  encodeHistoryLog,
  forget,
  loadSession,
  readTranscriptPage,
  recover,
  save,
} from "./src/history.ts";
import {
  DEFAULT_MAX_OUTPUT_TOKENS,
  ELIDED_TOOL_MARKER_PREFIX,
  MAX_COMPACTION_INPUT_TOKENS,
  buildCompactionSystemPrompt,
  buildTurnContext,
  buildWireTurns,
  computeCompactionInputBudget,
  estimateRequestPromptTokens,
  estimateTextTokens,
  formatTurnsForSummaryBounded,
  extractiveSummary,
  groupAtomicTurns,
  planLimitedWindow,
  resolveContextSettings,
  resolveContextWindow,
  resolveMaxOutputTokens,
  summarizeWithFallback,
} from "./src/context.ts";
import { truncateMiddle } from "./src/meter.ts";
import { extractContextWindow, parseEndpointPropsVision, propsUrlForEndpoint } from "./src/providers/types.ts";
import { contextOverflowRejection, formatContextOverflowReason } from "./src/textCut.ts";
import {
  MAX_CONSECUTIVE_TRUNCATIONS,
  TRANSIENT_RETRY_DELAYS_MS,
  modelServerFailureText,
  transientModelFailure,
} from "./src/loop.ts";
import { validateSpecializationContext } from "./src/specializations.ts";
import { WINDOWS_HIDDEN_START_PROCESS } from "./src/runtime.ts";

function historySegments(env, id) {
  const base = `/instance/rotterdom/session-${id}`;
  const raws = [];
  for (let n = 0; ; n++) {
    const raw = env.files.get(`${base}.t${n}.jsonl`);
    if (raw === undefined) break;
    raws.push(raw);
  }
  return raws;
}

/** The persisted model context and state, without the transcript ordinals the log stamps on turns and events. */
function readHistory(env, id) {
  const h = decodeHistoryLog(id, historySegments(env, id));
  if (!h) return h;
  h.turns = h.turns.map(({ tx, ...turn }) => turn);
  if (h.events) h.events = h.events.map(({ tx, ...event }) => event);
  return h;
}

/** Every turn the stored transcript holds (compaction never removes one). */
function readTranscript(env, id) {
  return decodeTranscript(id, historySegments(env, id)).map(({ tx, ...turn }) => turn);
}

function writeHistory(env, history) {
  env.files.set(`/instance/rotterdom/session-${history.id}.t0.jsonl`, encodeHistoryLog(history).text);
}

function sseReply(value) {
  const m = value.choices[0].message;
  const finishReason = value.choices[0].finish_reason ?? (m.tool_calls?.length ? "tool_calls" : "stop");
  const delta = {
    content: m.content,
    ...(m.reasoning_content !== undefined ? { reasoning_content: m.reasoning_content } : {}),
    ...(m.tool_calls ? { tool_calls: m.tool_calls.map((c, index) => ({ ...c, index })) } : {}),
  };
  return (
    `data: ${JSON.stringify({
      choices: [{ index: 0, delta, finish_reason: finishReason }],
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
        message: {
          content,
          ...(opts.reasoning !== undefined ? { reasoning_content: opts.reasoning } : {}),
          ...(calls?.length ? { tool_calls: calls } : {}),
        },
        finish_reason: opts.finishReason ?? (calls?.length ? "tool_calls" : "stop"),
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
    readFileTail: (p, n) => (files.has(p) ? files.get(p).slice(-n) : null),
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
        // `{ poll }` scripts a raw host poll answer (a transport error, an HTTP status) instead of a reply.
        if (next.poll) return next.poll;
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
  const persisted = readHistory(env, "compact-sess");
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

test("5. Compaction failure falls back to deterministic trimming with a warning row, preserves pending tool results and call ledger without replaying tool calls, and continues the turn", () => {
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
      // Turn 2 emits a write_file tool call with high occupancy (2440).
      // After write_file succeeds, next request crosses 2450 -> compaction triggers and fails with HTTP 503 ->
      // fallback deterministic trimming runs, emits a warning row, preserves call-write-once, and continues!
      makeReply("", {
        calls: [makeToolCall("call-write-once", "write_file", { path: "out.txt", content: "durable", expected: "" })],
        promptTokens: 2_440,
        completionTokens: 25,
      }),
      makeReply("completed after fallback trim", { promptTokens: 700, completionTokens: 20 }),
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
  // Visible warning row emitted; no fake compaction marker or summary and no terminal turn_stop_reason!
  assert.equal(polled.messages.filter((m) => m.timelineMarker?.kind === "context_compaction").length, 0);
  assert.equal(polled.messages.filter((m) => m.systemSubtype === "compact_summary").length, 0);
  assert.equal(polled.messages.filter((m) => m.systemSubtype === "turn_stop_reason").length, 0);
  const warnings = polled.messages.filter((m) => m.type === "system" && m.systemSubtype === "warning");
  assert.equal(warnings.length, 1);
  assert.match(warnings[0].content, /compaction failed/i);
  assert.equal(polled.messages.at(-1).content, "completed after fallback trim");

  // Pending tool result stayed intact on the wire request sent after fallback trimming!
  const continuedReq = env.streamRequests.at(-1);
  const wireTool = continuedReq.messages.find((m) => m.role === "tool" && m.tool_call_id === "call-write-once");
  assert.ok(wireTool, "pending tool result must stay on the wire after fallback trim");
  assert.equal(JSON.parse(wireTool.content.split("\n")[0]).written, true);

  // Persisted history stays uncorrupted; the turns trimming dropped are folded into an extractive summary (never a
  // model-fabricated one), and the pending tool result & settled ledger are preserved!
  const persisted = readHistory(env, "fail-sess");
  assert.match(persisted.compaction.summary, /^Extractive summary of \d+ earlier turns/);
  assert.match(persisted.compaction.summary, /first message/);
  assert.equal(persisted.ledger["call-write-once"].state, "completed");
  const pendingToolTurn = persisted.turns.find((t) => t.role === "tool" && t.toolCallId === "call-write-once");
  assert.ok(pendingToolTurn, "pending tool result must not be lost on compaction failure");
  assert.ok(JSON.parse(pendingToolTurn.content).written === true);
  assert.deepEqual(plugin.closeSession("fail-sess"), { sessionId: "fail-sess", processExited: true });
});

test("6. Bounded call ledger folds older calls into compact fingerprints, preserves at-most-once & collision refusal across reload, evicts the oldest settled fingerprints at the cap and refuses only when unconfirmed effects alone exceed it", () => {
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

  // Fingerprint cap reached (4/4): a brand-new call c8 is admitted by evicting the OLDEST settled fingerprint (c1);
  // the uncertain c2 stays tracked, so its effect still refuses to replay under any id.
  assert.deepEqual(history.callFingerprints.map((fp) => fp.id), ["c1", "c2", "c3", "c4"]);
  const sig8 = callSignature("write_file", JSON.stringify({ path: "f8.txt", content: "v8", expected: "" }), baseProfile);
  assert.equal(claim(history, "c8", sig8, bounds), null);
  complete(history, "c8", JSON.stringify({ ok: 8 }));
  assert.deepEqual(history.callFingerprints.map((fp) => fp.id), ["c2", "c3", "c4", "c5"]);
  assert.match(claim(history, "brand-new-id-for-c2", sig2SameArgs, bounds), /unconfirmed; never replayed/i);
  assert.match(claim(history, "c2", sig2SameArgs, bounds), /unconfirmed; never replayed/i);
  // A still-tracked settled id keeps refusing a reuse.
  const sig3 = callSignature("write_file", JSON.stringify({ path: "f3.txt", content: "v3", expected: "" }), baseProfile);
  assert.match(claim(history, "c3", sig3, bounds), /already settled; never replayed/i);
  // Settled fingerprints go oldest first, skipping uncertain ones: c3, then c4 (c2 is kept).
  for (const i of [9, 10]) {
    const sig = callSignature("write_file", JSON.stringify({ path: `f${i}.txt`, content: `v${i}`, expected: "" }), baseProfile);
    assert.equal(claim(history, `c${i}`, sig, bounds), null);
    complete(history, `c${i}`, JSON.stringify({ ok: i }));
  }
  assert.deepEqual(history.callFingerprints.map((fp) => fp.id), ["c2", "c5", "c6", "c7"]);
  assert.equal(history.callFingerprints.find((fp) => fp.id === "c2").state, "uncertain");
  assert.match(claim(history, "c5", "write_file:altered", bounds), /different arguments/i);

  // Verify recover() respects folded fingerprints too: an evicted id (c1) is answered as unconfirmed, never run.
  history.turns.push({
    role: "assistant",
    content: "",
    toolCalls: [
      { id: "c1", name: "write_file", arguments: "{}" },
      { id: "c2", name: "write_file", arguments: "{}" },
      { id: "c5", name: "write_file", arguments: "{}" },
    ],
  });
  recover(history);
  assert.match(history.turns.find((t) => t.toolCallId === "c1").content, /unconfirmed; never replayed/);
  assert.match(history.turns.find((t) => t.toolCallId === "c2").content, /unconfirmed/);
  assert.match(history.turns.find((t) => t.toolCallId === "c5").content, /already settled/);

  // Uncertain fingerprints are never evicted: when they alone would exceed the cap, the call is refused and nothing changes.
  const stuck = createHistory("uncertain-cap", baseProfile);
  for (let i = 1; i <= 7; i++) {
    assert.equal(claim(stuck, `u${i}`, `write_file:{"path":"u${i}"}`, bounds), null);
    complete(stuck, `u${i}`, "{}", true);
  }
  assert.deepEqual(stuck.callFingerprints.map((fp) => fp.state), ["uncertain", "uncertain", "uncertain", "uncertain"]);
  const stuckBefore = JSON.stringify({ ledger: stuck.ledger, callFingerprints: stuck.callFingerprints });
  assert.throws(() => claim(stuck, "u8", `write_file:{"path":"u8"}`, bounds), (err) => {
    assert.ok(err instanceof CallLedgerLimitError);
    assert.match(err.message, /5 tool effects with an unconfirmed outcome exceed the cap of 4; open a fresh session/);
    return true;
  });
  assert.equal(JSON.stringify({ ledger: stuck.ledger, callFingerprints: stuck.callFingerprints }), stuckBefore);

  // Verify production defaults are finite and bounded.
  assert.equal(LEDGER_RECENT_LIMIT, 64);
  assert.equal(CALL_FINGERPRINT_LIMIT, 2048);

  // A live session at the production cap: settled fingerprints make room (oldest first, an eighth of the cap at
  // once) and the tool runs; the eviction survives a reload. With unconfirmed effects filling the cap it refuses.
  const capConfig = {
    endpoints: [{ id: "local", baseUrl: "http://127.0.0.1:1234/v1", discoverModels: false, models: [{ id: "m-cap", contextWindow: 16_000 }] }],
    profiles: [{ ...baseProfile, id: "cap-prof", model: "m-cap" }],
    defaultProfile: "cap-prof",
  };
  for (const recentState of ["completed", "claimed"]) {
    const tab = `cap-${recentState}`;
    let capFileWrites = 0;
    const capEnv = installRuntime(capConfig, {
      streamReplies: [
        makeReply("", { calls: [makeToolCall(`overflow-${recentState}`, "write_file", { path: "nope.txt", content: "x", expected: "" })] }),
        makeReply("written"),
      ],
    });
    const capOrigWrite = globalThis.host.writeFileAtomic;
    globalThis.host.writeFileAtomic = (p, s) => {
      if (p === "/project/nope.txt") capFileWrites++;
      return capOrigWrite(p, s);
    };
    plugin.openSession({ tabId: tab, config: { profile: "cap-prof" } });
    plugin.closeSession(tab);
    // Seed the persisted history at exactly LEDGER_RECENT_LIMIT + CALL_FINGERPRINT_LIMIT.
    const seeded = readHistory(capEnv, tab);
    for (let i = 0; i < LEDGER_RECENT_LIMIT; i++) {
      seeded.ledger[`recent-${i}`] = { signature: `read_file:{"path":"r${i}"}`, state: recentState, result: "{}" };
    }
    seeded.callFingerprints = Array.from({ length: CALL_FINGERPRINT_LIMIT }, (_, i) => ({
      id: `fp-${i}`,
      argsDigest: digestCallSignature(`read_file:{"path":"f${i}"}`),
      state: recentState === "completed" ? "settled" : "uncertain",
    }));
    writeHistory(capEnv, seeded);

    plugin.openSession({ tabId: tab, config: { profile: "cap-prof" } });
    plugin.sendMessage(tab, "try writing");
    const capPolled = drain(tab);
    assert.equal(capPolled.done, true);
    const afterCap = readHistory(capEnv, tab);
    if (recentState === "completed") {
      assert.equal(capFileWrites, 1);
      assert.equal(capPolled.messages.at(-1).content, "written");
      const evicted = 1 + CALL_FINGERPRINT_LIMIT / 8;
      assert.equal(afterCap.callFingerprints.length, CALL_FINGERPRINT_LIMIT + 1 - evicted);
      assert.equal(afterCap.callFingerprints[0].id, `fp-${evicted}`);
      assert.equal(afterCap.callFingerprints.at(-1).id, "recent-0");
    } else {
      assert.equal(capFileWrites, 0);
      assert.match(capPolled.messages.at(-1).content, /unconfirmed outcome exceed the cap of 2048; open a fresh session/);
      assert.equal(afterCap.callFingerprints.length, CALL_FINGERPRINT_LIMIT);
      assert.equal(afterCap.callFingerprints[0].id, "fp-0");
    }
    plugin.closeSession(tab);
  }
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
  const saved = readHistory(env, "lim-sess");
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

test("8. History log cleanly rejects an older persisted version with no migration shim, and bundled limited profile exists", () => {
  const config = {
    endpoints: [{ id: "local", baseUrl: "http://127.0.0.1:1234/v1", discoverModels: false, models: [{ id: "m1", contextWindow: 8_192 }] }],
    root: "/project",
    model: "m1",
  };
  const v1Log = [
    { t: "header", v: 1, id: "legacy-v1", gen: "old", seg: 0 },
    { t: "profile", profile: { ...baseProfile, model: "m1" } },
    { t: "turn", turn: { role: "user", content: "old" } },
  ].map((record) => `${JSON.stringify(record)}\n`).join("");
  const env = installRuntime(config, {
    files: [["/instance/rotterdom/session-legacy-v1.jsonl", v1Log]],
  });

  // Older log version rejected cleanly on load (zero migration shim!).
  assert.throws(
    () => plugin.openSession({ tabId: "legacy-v1", config: { profile: "coding" } }),
    /unsupported persisted history version: 1/i,
  );
  // Original file untouched (not silently migrated).
  assert.equal(env.files.get("/instance/rotterdom/session-legacy-v1.jsonl"), v1Log);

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

  const persisted = readHistory(env, "long-sess");
  persisted.turns = Array.from({ length: 1_005 }, (_, i) => ({
    role: i % 2 === 0 ? "user" : "assistant",
    content: "ok",
    sourceId: `t-${i}`,
    rowSeq: i,
  }));
  persisted.nextRow = 1_005;
  writeHistory(env, persisted);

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
  const persisted = readHistory(env, "studio-sess");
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

  // A reload re-estimates occupancy (the measured 2860 described a past request): a message whose own estimate
  // crosses the 2800 threshold triggers compaction #2.
  plugin.sendMessage("studio-sess", "bounce stems " + "w".repeat(8_500));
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
  const persistedNarrow = readHistory(narrowedEnv, "sec-sess");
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
  const tampered = readHistory(explicitEnv, "plain-ctx");
  tampered.profile.context = { mode: "compact", compactInstructions: "bad\0nul" };
  writeHistory(explicitEnv, tampered);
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
  const recHist = readHistory(recEnv, "rec-order");
  recHist.events = [
    { id: "row_rec-order_5", type: "system", content: "Context compacted (2 turns summarized)", systemSubtype: "contextCompaction", timelineMarker: { kind: "context_compaction" }, seq: 5 },
  ];
  recHist.turns = [
    { role: "assistant", content: "calling tool", sourceId: "row_rec-order_8", rowSeq: 8, toolCalls: [{ id: "c-lost", name: "write_file", arguments: '{"path":"x"}', sourceId: "row_rec-order_9" }] },
  ];
  recHist.ledger = { "c-lost": { signature: 'write_file:{"path":"x"}', state: "claimed" } };
  recHist.nextRow = 10;
  writeHistory(recEnv, recHist);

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

test("14. Output budget derives max_tokens from model maxOutputTokens or 32768 default (never 4096), bounded by remaining context and run budget", () => {
  const config = {
    endpoints: [
      {
        id: "local",
        baseUrl: "http://127.0.0.1:1234/v1",
        discoverModels: false,
        models: [
          { id: "m-512k", contextWindow: 524_288 },
          { id: "m-configured", contextWindow: 524_288, maxOutputTokens: 65_536 },
          { id: "m-custom-small", contextWindow: 65_536, maxOutputTokens: 16_384 },
          { id: "m-tight-8k", contextWindow: 8_192 },
          "m-unknown-window",
        ],
      },
    ],
    profiles: [
      { ...baseProfile, id: "p-512k", model: "m-512k" },
      { ...baseProfile, id: "p-configured", model: "m-configured" },
      { ...baseProfile, id: "p-custom-small", model: "m-custom-small" },
      { ...baseProfile, id: "p-tight-8k", model: "m-tight-8k" },
      { ...baseProfile, id: "p-unknown", model: "m-unknown-window" },
    ],
    defaultProfile: "p-512k",
  };

  assert.equal(DEFAULT_MAX_OUTPUT_TOKENS, 32_768);
  assert.equal(resolveMaxOutputTokens({ ...baseProfile, model: "m-512k" }, config.endpoints[0]), 32_768);
  assert.equal(resolveMaxOutputTokens({ ...baseProfile, model: "m-configured" }, config.endpoints[0]), 65_536);
  assert.equal(resolveMaxOutputTokens({ ...baseProfile, model: "m-custom-small" }, config.endpoints[0]), 16_384);

  // Invalid maxOutputTokens fails closed in config validation.
  for (const badVal of [0, -100, 12.5, "32768"]) {
    installRuntime({
      endpoints: [{ id: "local", baseUrl: "http://127.0.0.1:1234/v1", models: [{ id: "bad", maxOutputTokens: badVal }] }],
      profiles: [{ ...baseProfile, id: "p", model: "bad" }],
    });
    assert.throws(() => plugin.openSession({ tabId: "bad-max", config: { profile: "p" } }), /invalid maxOutputTokens/);
  }

  // 14a. Default 512K model gets 32768 (not 4096).
  const env512 = installRuntime(config, { streamReplies: [makeReply("ok")] });
  plugin.openSession({ tabId: "out-512k", config: { profile: "p-512k" } });
  plugin.sendMessage("out-512k", "write a big file");
  drain("out-512k");
  assert.equal(env512.streamRequests[0].max_tokens, 32_768);
  plugin.closeSession("out-512k");

  // 14b. Model-declared maxOutputTokens=65536 is sent verbatim.
  const envCfg = installRuntime(config, { streamReplies: [makeReply("ok")] });
  plugin.openSession({ tabId: "out-cfg", config: { profile: "p-configured" } });
  plugin.sendMessage("out-cfg", "hello");
  drain("out-cfg");
  assert.equal(envCfg.streamRequests[0].max_tokens, 65_536);
  plugin.closeSession("out-cfg");

  // 14c. Model-declared maxOutputTokens=16384 overrides the 32768 default.
  const envSmall = installRuntime(config, { streamReplies: [makeReply("ok")] });
  plugin.openSession({ tabId: "out-small", config: { profile: "p-custom-small" } });
  plugin.sendMessage("out-small", "hello");
  drain("out-small");
  assert.equal(envSmall.streamRequests[0].max_tokens, 16_384);
  plugin.closeSession("out-small");

  // 14d. Small 8K context window bounds max_tokens by remaining context (still > 4096 when prompt is small, never > 8192).
  const env8k = installRuntime(config, { streamReplies: [makeReply("ok")] });
  plugin.openSession({ tabId: "out-8k", config: { profile: "p-tight-8k" } });
  plugin.sendMessage("out-8k", "hi");
  drain("out-8k");
  assert.ok(env8k.streamRequests[0].max_tokens > 4096 && env8k.streamRequests[0].max_tokens < 8_192, `got ${env8k.streamRequests[0].max_tokens}`);
  plugin.closeSession("out-8k");

  // 14e. Unknown contextWindow uses 32768 default (not 4096).
  const envUnknown = installRuntime(config, { streamReplies: [makeReply("ok")] });
  plugin.openSession({ tabId: "out-unk", config: { profile: "p-unknown" } });
  plugin.sendMessage("out-unk", "hi");
  drain("out-unk");
  assert.equal(envUnknown.streamRequests[0].max_tokens, 32_768);
  plugin.closeSession("out-unk");
});

test("15. Truncated tool call (finish=length) never executes partial call, records synthetic tool error + warning row, continues loop, never replays prior executed calls, and reloads cleanly", () => {
  const config = {
    endpoints: [
      {
        id: "local",
        baseUrl: "http://127.0.0.1:1234/v1",
        discoverModels: false,
        models: [{ id: "m-big", contextWindow: 524_288, maxOutputTokens: 32_768 }],
      },
    ],
    profiles: [{ ...baseProfile, id: "coding", model: "m-big" }],
    defaultProfile: "coding",
  };

  let priorWrites = 0;
  let bigFileWrites = 0;
  const env = installRuntime(config, {
    streamReplies: [
      // Round 1: normal executed tool call (must NEVER be replayed after round 2 truncates).
      makeReply("", {
        calls: [makeToolCall("call-prior", "write_file", { path: "prior.txt", content: "first", expected: "" })],
        promptTokens: 500,
        completionTokens: 40,
      }),
      // Round 2: truncated write_file tool call (broken JSON, finish_reason="length").
      makeReply("", {
        calls: [{ id: "call-cut-1", type: "function", function: { name: "write_file", arguments: '{"path":"big.txt","expected":"","content":"line1\\nline2' } }],
        finishReason: "length",
        promptTokens: 600,
        completionTokens: 32_768,
      }),
      // Round 3: model splits work into a smaller valid write_file call.
      makeReply("", {
        calls: [makeToolCall("call-split-1", "write_file", { path: "big.txt", content: "skeleton", expected: "" })],
        promptTokens: 800,
        completionTokens: 60,
      }),
      // Round 4: final answer.
      makeReply("Created both files safely.", { promptTokens: 900, completionTokens: 25 }),
    ],
  });
  const origWrite = globalThis.host.writeFileAtomic;
  globalThis.host.writeFileAtomic = (p, s) => {
    if (p === "/project/prior.txt") priorWrites++;
    if (p === "/project/big.txt") bigFileWrites++;
    return origWrite(p, s);
  };

  plugin.openSession({ tabId: "trunc-tool", config: { profile: "coding" } });
  plugin.sendMessage("trunc-tool", "create prior.txt and big.txt");

  // Pump 1 completes round 1 stream and executes call-prior; pump 2 starts round 2 request.
  plugin.pump("trunc-tool");
  assert.equal(priorWrites, 1);
  assert.equal(bigFileWrites, 0);
  plugin.pump("trunc-tool");
  assert.equal(env.streamRequests.length, 2);

  // Pump 3 receives truncated round 2 stream -> recovers, emits warning + synthetic error, and starts round 3!
  plugin.pump("trunc-tool");
  const midPoll = plugin.poll("trunc-tool");
  assert.equal(midPoll.done, false, "turn must NOT end on truncated tool call");
  assert.equal(bigFileWrites, 0, "truncated partial write_file must NOT execute");
  assert.equal(priorWrites, 1, "prior executed call must NOT replay");

  // Transcript shows recoverable warning row (not turn_stop_reason) + failed tool_result.
  const warnings = midPoll.messages.filter((m) => m.type === "system" && m.systemSubtype === "warning");
  assert.equal(warnings.length, 1);
  assert.match(warnings[0].content, /output token limit \(32768 tokens\)/);
  assert.equal(midPoll.messages.filter((m) => m.systemSubtype === "turn_stop_reason").length, 0);

  // Round 3 request carries valid paired assistant tool_calls + synthetic tool error telling the model to split.
  assert.equal(env.streamRequests.length, 3);
  const retryMsgs = env.streamRequests[2].messages;
  const syntheticAssistant = retryMsgs.find((m) => m.role === "assistant" && m.tool_calls?.some((c) => c.id === "call-cut-1"));
  assert.ok(syntheticAssistant, "expected paired assistant turn for truncated tool call");
  assert.equal(syntheticAssistant.tool_calls[0].function.arguments, "{}");
  const syntheticTool = retryMsgs.find((m) => m.role === "tool" && m.tool_call_id === "call-cut-1");
  assert.ok(syntheticTool, "expected synthetic tool error turn for truncated call");
  assert.match(
    syntheticTool.content,
    /your tool call was cut off at the output limit \(32768 tokens\); nothing was executed; split the content into smaller calls/,
  );

  // Finish the turn cleanly.
  const finalPoll = drain("trunc-tool");
  assert.equal(finalPoll.done, true);
  assert.equal(priorWrites, 1);
  assert.equal(bigFileWrites, 1);
  assert.equal(env.files.get("/project/big.txt"), "skeleton");
  assert.equal(finalPoll.messages.at(-1).content, "Created both files safely.");
  assert.equal(finalPoll.messages.filter((m) => m.systemSubtype === "turn_stop_reason").length, 0);

  // Close & reopen reloads transcript cleanly (no JSON.parse crash on truncated call, warning preserved once).
  plugin.closeSession("trunc-tool");
  plugin.openSession({ tabId: "trunc-tool", config: { profile: "coding" } });
  const reloaded = plugin.poll("trunc-tool");
  assert.equal(reloaded.messages.filter((m) => m.systemSubtype === "warning").length, 1);
  assert.equal(reloaded.messages.at(-1).content, "Created both files safely.");
  plugin.closeSession("trunc-tool");
});

test("16. Truncated plain text continues automatically with 'continue exactly where you stopped' without fake user bubble on reload", () => {
  const config = {
    endpoints: [
      { id: "local", baseUrl: "http://127.0.0.1:1234/v1", discoverModels: false, models: [{ id: "m-text", contextWindow: 131_072, maxOutputTokens: 16_384 }] },
    ],
    profiles: [{ ...baseProfile, id: "coding", model: "m-text" }],
    defaultProfile: "coding",
  };
  const env = installRuntime(config, {
    streamReplies: [
      makeReply("Part one of long answer...", { finishReason: "length", promptTokens: 200, completionTokens: 16_384 }),
      makeReply(" and part two finished.", { finishReason: "stop", promptTokens: 16_600, completionTokens: 120 }),
    ],
  });

  plugin.openSession({ tabId: "trunc-text", config: { profile: "coding" } });
  plugin.sendMessage("trunc-text", "write a long explanation");
  plugin.pump("trunc-text"); // receives truncated plain text -> continues automatically
  const mid = plugin.poll("trunc-text");
  assert.equal(mid.done, false, "turn must NOT end on truncated plain text");
  assert.equal(mid.messages.filter((m) => m.systemSubtype === "warning").length, 1);
  assert.equal(env.streamRequests.length, 2);
  assert.equal(env.streamRequests[1].messages.at(-1).role, "user");
  assert.equal(env.streamRequests[1].messages.at(-1).content, "continue exactly where you stopped");

  const donePoll = drain("trunc-text");
  assert.equal(donePoll.done, true);
  assert.equal(donePoll.messages.filter((m) => m.type === "user").length, 1, "synthetic continuation must not appear as user row");
  assert.equal(donePoll.messages.filter((m) => m.systemSubtype === "turn_stop_reason").length, 0);

  // Reload also hides synthetic continuation user turn while preserving warning and both assistant parts.
  plugin.closeSession("trunc-text");
  plugin.openSession({ tabId: "trunc-text", config: { profile: "coding" } });
  const reloaded = plugin.poll("trunc-text");
  assert.equal(reloaded.messages.filter((m) => m.type === "user").length, 1);
  assert.equal(reloaded.messages.filter((m) => m.systemSubtype === "warning").length, 1);
  assert.equal(reloaded.messages.filter((m) => m.type === "assistant").length, 2);
  plugin.closeSession("trunc-text");
});

test("17. Bounded truncation retry cap stops cleanly after 3 consecutive recoveries and resets after a normal round", () => {
  assert.equal(MAX_CONSECUTIVE_TRUNCATIONS, 3);
  const config = {
    endpoints: [
      { id: "local", baseUrl: "http://127.0.0.1:1234/v1", discoverModels: false, models: [{ id: "m-cap", contextWindow: 131_072, maxOutputTokens: 16_384 }] },
    ],
    profiles: [{ ...baseProfile, id: "coding", model: "m-cap" }],
    defaultProfile: "coding",
  };

  // 17a. 4 consecutive truncated tool calls -> 3 recoveries + terminal error on 4th; zero files written.
  const truncatedReply = (idx) =>
    makeReply("", {
      calls: [{ id: `cut-${idx}`, type: "function", function: { name: "write_file", arguments: '{"path":"never.txt","content":"cut' } }],
      finishReason: "length",
      promptTokens: 300 + idx * 50,
      completionTokens: 16_384,
    });
  const envCap = installRuntime(config, {
    streamReplies: [truncatedReply(1), truncatedReply(2), truncatedReply(3), truncatedReply(4)],
  });
  plugin.openSession({ tabId: "trunc-cap", config: { profile: "coding" } });
  plugin.sendMessage("trunc-cap", "write huge file");
  const polled = drain("trunc-cap", 20);
  assert.equal(polled.done, true);
  assert.equal(envCap.streamRequests.length, 4, "1 initial + 3 bounded retries");
  assert.equal(envCap.files.has("/project/never.txt"), false, "no partial call may ever execute");
  assert.equal(polled.messages.filter((m) => m.systemSubtype === "warning").length, 3);
  const stopRow = polled.messages.at(-1);
  assert.equal(stopRow.type, "system");
  assert.equal(stopRow.systemSubtype, "turn_stop_reason");
  assert.match(stopRow.content, /output token limit \(16384 tokens\) 4 consecutive times/);
  assert.equal(polled.messages.some((m) => m.type === "tool_call" && m.toolStatus === "running"), false);
  plugin.closeSession("trunc-cap");

  // 17b. Consecutive counter resets after a successful non-length completion.
  const envReset = installRuntime(config, {
    streamReplies: [
      truncatedReply(1),
      truncatedReply(2),
      makeReply("", { calls: [makeToolCall("ok-1", "write_file", { path: "step1.txt", content: "a", expected: "" })], promptTokens: 400, completionTokens: 50 }),
      truncatedReply(3),
      truncatedReply(4),
      makeReply("all done after reset", { promptTokens: 500, completionTokens: 20 }),
    ],
  });
  plugin.openSession({ tabId: "trunc-reset", config: { profile: "coding" } });
  plugin.sendMessage("trunc-reset", "do two steps");
  const resetPolled = drain("trunc-reset", 30);
  assert.equal(resetPolled.done, true);
  assert.equal(envReset.files.get("/project/step1.txt"), "a");
  assert.equal(resetPolled.messages.filter((m) => m.systemSubtype === "warning").length, 4);
  assert.equal(resetPolled.messages.filter((m) => m.systemSubtype === "turn_stop_reason").length, 0);
  assert.equal(resetPolled.messages.at(-1).content, "all done after reset");
  plugin.closeSession("trunc-reset");
});

test("18. Non-streaming runAgentTask recovers from truncated tool call and keeps turn/decision/compaction limits authoritative", () => {
  const config = {
    endpoints: [
      {
        id: "local",
        baseUrl: "http://127.0.0.1:1234/v1",
        discoverModels: false,
        models: [{ id: "m-agent", contextWindow: 524_288, maxOutputTokens: 32_768 }],
      },
    ],
    profiles: [{ ...baseProfile, id: "coding", model: "m-agent", budgets: { tokens: 100_000, turns: 10, deadlineMs: 60_000 } }],
    defaultProfile: "coding",
  };
  const taskRequests = [];
  const taskReplies = [
    makeReply("", {
      calls: [{ id: "ag-cut-1", type: "function", function: { name: "write_file", arguments: '{"path":"a.txt","content":"cut' } }],
      finishReason: "length",
      promptTokens: 100,
      completionTokens: 32_768,
    }),
    makeReply("", {
      calls: [makeToolCall("ag-ok-1", "write_file", { path: "a.txt", content: "ok", expected: "" })],
      promptTokens: 200,
      completionTokens: 40,
    }),
    makeReply('{"done":true}', { promptTokens: 250, completionTokens: 15 }),
  ];
  const env = installRuntime(config);
  globalThis.host.fetchStart = (opts) => {
    taskRequests.push(JSON.parse(JSON.parse(opts).body));
    return JSON.stringify({ jobId: `job-${taskRequests.length}` });
  };
  globalThis.host.awaitJob = (_job, then) => {
    const next = taskReplies.shift();
    return then({ status: 200, body: JSON.stringify(next) });
  };
  const res = plugin.runAgentTask({
    runId: "agent-trunc-recover",
    tabId: "owner",
    workspaceId: "ws",
    profile: "coding",
    task: "write a.txt",
    input: "",
    timeoutMs: 30_000,
    maxTokens: 100_000,
    maxTurns: 10,
  });
  assert.equal(res.status, "done");
  assert.deepEqual(res.output, { done: true });
  assert.equal(env.files.get("/project/a.txt"), "ok");
  assert.equal(taskRequests.length, 3);
  assert.equal(taskRequests[0].max_tokens, 32_768);
  const retryTool = taskRequests[1].messages.find((m) => m.role === "tool" && m.tool_call_id === "ag-cut-1");
  assert.ok(retryTool);
  assert.match(retryTool.content, /your tool call was cut off at the output limit \(32768 tokens\); nothing was executed/);

  // Turn budget stays authoritative even before MAX_CONSECUTIVE_TRUNCATIONS.
  const budgetReplies = [
    makeReply("", {
      calls: [{ id: "ag-cap-1", type: "function", function: { name: "write_file", arguments: '{"path":"b.txt","content":"cut' } }],
      finishReason: "length",
      promptTokens: 100,
      completionTokens: 32_768,
    }),
  ];
  globalThis.host.awaitJob = (_job, then) => then({ status: 200, body: JSON.stringify(budgetReplies.shift()) });
  const capped = plugin.runAgentTask({
    runId: "agent-trunc-turn-budget",
    tabId: "owner",
    workspaceId: "ws",
    profile: "coding",
    task: "write b.txt",
    input: "",
    timeoutMs: 30_000,
    maxTokens: 100_000,
    maxTurns: 1,
  });
  assert.equal(capped.status, "failed");
  assert.match(capped.error, /turn budget exhausted/);
  assert.equal(env.files.has("/project/b.txt"), false);

  // Decision path keeps its 4096 cap even when profile/model has a huge output budget.
  const decisionBodies = [];
  installRuntime(config, {
    fetchHandler: (req) => {
      decisionBodies.push(JSON.parse(req.body));
      return {
        status: 200,
        body: JSON.stringify({
          choices: [{ message: { content: JSON.stringify({ type: "noul", p: 0.75 }) }, finish_reason: "stop" }],
          usage: { prompt_tokens: 10, completion_tokens: 5 },
        }),
      };
    },
  });
  const dec = plugin.decide({ state: { ok: true }, instructions: "check", question: { type: "noul", criteria: null } }, 1000);
  assert.deepEqual(dec, { type: "noul", p: 0.75 });
  assert.equal(decisionBodies[0].max_tokens, 4096);
});

test("19. Long multi-tool turn whose tool results cross 80% compacts proactively at the next tool boundary inside the running turn (including default coding keepRecentTurns=4)", () => {
  // Reproduces the Scribe failure pattern: bundled coding profile (keepRecentTurns=4, threshold=0.8) on a 262K model
  // (where reserveOutputTokens scales to 32768, usableWindow=229376, threshold=183500) running tool after tool
  // inside a single turn until appended tool results cross 80% before the next model request.
  const files = [
    ["/project/part1.txt", "P1\n" + "a".repeat(24_000)],
    ["/project/part2.txt", "P2\n" + "b".repeat(24_000)],
    ["/project/part3.txt", "P3\n" + "c".repeat(24_000)],
  ];
  const config = {
    endpoints: [
      {
        id: "local",
        baseUrl: "http://127.0.0.1:18084/v1",
        discoverModels: false,
        models: [{ id: "qwen4-35b-a3b", contextWindow: 262_144 }],
      },
    ],
    root: "/project",
    model: "qwen4-35b-a3b",
  };
  const summaryReqs = [];
  const env = installRuntime(config, {
    files,
    fetchHandler: (req) => {
      const body = JSON.parse(req.body);
      summaryReqs.push(body);
      return {
        status: 200,
        body: JSON.stringify(makeReply("MID_TURN_SUMMARY: read part1 and part2", { promptTokens: 4_000, completionTokens: 60 })),
      };
    },
    streamReplies: [
      // Round 1: well below threshold -> reads part1.txt
      makeReply("inspecting part1", {
        calls: [makeToolCall("mt-1", "read_file", { path: "part1.txt" })],
        promptTokens: 60_000,
        completionTokens: 40,
      }),
      // Round 2: still below threshold (183,500) -> reads part2.txt
      makeReply("inspecting part2", {
        calls: [makeToolCall("mt-2", "read_file", { path: "part2.txt" })],
        promptTokens: 120_000,
        completionTokens: 40,
      }),
      // Round 3: server reports 178,000 prompt tokens (still < 183,500), emits read_file(part3.txt).
      // Appended tool result (~8,000 tokens) pushes estimated occupancy to ~186,000 >= 183,500!
      // MUST compact proactively RIGHT HERE at the tool boundary BEFORE sending Round 4!
      makeReply("inspecting part3", {
        calls: [makeToolCall("mt-3", "read_file", { path: "part3.txt" })],
        promptTokens: 178_000,
        completionTokens: 40,
      }),
      // Round 4: post-compaction final answer inside the SAME turn!
      makeReply("all three parts analyzed", { promptTokens: 18_000, completionTokens: 50 }),
    ],
  });

  plugin.openSession({ tabId: "proactive-mid-turn", config: { profile: "coding" } });
  const initialCtx = plugin.sessionInfo("proactive-mid-turn").context;
  assert.equal(initialCtx.window_tokens, 262_144);
  // Reserve output scales to 32768 -> usable = 229376 -> threshold = floor(229376 * 0.8) = 183500.
  assert.equal(initialCtx.compaction_threshold_tokens, Math.floor((262_144 - 32_768) * 0.8));

  plugin.sendMessage("proactive-mid-turn", "audit all three large parts in one turn");
  const polled = drain("proactive-mid-turn", 40);

  assert.equal(polled.done, true);
  assert.equal(polled.messages.at(-1).content, "all three parts analyzed");
  // Compaction fired proactively inside the single turn before Round 4!
  assert.equal(summaryReqs.length, 1);
  assert.equal(env.streamRequests.length, 4);

  // Round 4 request carries the compaction summary + active pending tool result mt-3 while earlier mt-1 was compacted!
  const round4 = env.streamRequests[3];
  assert.ok(round4.messages.some((m) => (m.content || "").includes("MID_TURN_SUMMARY")));
  assert.ok(round4.messages.some((m) => m.role === "tool" && m.tool_call_id === "mt-3"));
  assert.equal(round4.messages.some((m) => m.role === "tool" && m.tool_call_id === "mt-1"), false);
  // Every request obeys prompt + max_tokens <= window.
  for (const req of env.streamRequests) {
    assert.ok(req.max_tokens <= 32_768);
  }
  assert.deepEqual(plugin.closeSession("proactive-mid-turn"), { sessionId: "proactive-mid-turn", processExited: true });
});

test("20. Oversized history compacts with a strictly bounded request that always fits inside contextWindow", () => {
  // 20a. Direct unit proof of computeCompactionInputBudget + formatTurnsForSummaryBounded on massive tool outputs and many turns.
  const sysPrompt = buildCompactionSystemPrompt(undefined);
  const smallBudget = computeCompactionInputBudget(4_000, sysPrompt, 500);
  const largeBudget = computeCompactionInputBudget(262_144, sysPrompt, 1_024);
  assert.ok(smallBudget + estimateTextTokens(sysPrompt) + 500 < 4_000);
  assert.ok(largeBudget <= MAX_COMPACTION_INPUT_TOKENS);
  assert.ok(largeBudget + estimateTextTokens(sysPrompt) + 1_024 < 262_144);

  const hugeTurns = [];
  for (let i = 0; i < 40; i++) {
    hugeTurns.push({
      role: "assistant",
      content: `step ${i} analysis ` + "x".repeat(400),
      toolCalls: [{ id: `big-${i}`, name: "read_file", arguments: JSON.stringify({ path: `file-${i}.ts`, extra: "z".repeat(1500) }) }],
    });
    hugeTurns.push({
      role: "tool",
      toolCallId: `big-${i}`,
      content: `HEAD_${i}_` + "payload-data-".repeat(2000) + `_TAIL_${i}`,
    });
  }
  const hugeGroups = groupAtomicTurns(hugeTurns);
  const boundedSmall = formatTurnsForSummaryBounded("PRIOR_SUMMARY_KEY_FACT", hugeGroups, smallBudget);
  const boundedLarge = formatTurnsForSummaryBounded("PRIOR_SUMMARY_KEY_FACT", hugeGroups, largeBudget);
  assert.ok(estimateTextTokens(boundedSmall) <= smallBudget, `small compaction input ${estimateTextTokens(boundedSmall)} exceeded ${smallBudget}`);
  assert.ok(estimateTextTokens(boundedLarge) <= largeBudget, `large compaction input ${estimateTextTokens(boundedLarge)} exceeded ${largeBudget}`);
  assert.ok(boundedSmall.includes("PRIOR_SUMMARY_KEY_FACT"));
  assert.ok(boundedLarge.includes("PRIOR_SUMMARY_KEY_FACT"));
  // Head/tail excerption preserves head/tail markers instead of raw 26KB dumps.
  assert.ok(boundedLarge.includes("HEAD_0_") && boundedLarge.includes("_TAIL_0"));
  assert.ok(boundedLarge.includes("omitted"));

  // 20b. End-to-end session with a persisted history FAR larger than contextWindow (4,000 tokens):
  // compaction request MUST be strictly smaller than the 4,000-token window and succeed cleanly!
  const config = {
    endpoints: [
      {
        id: "local",
        baseUrl: "http://127.0.0.1:1234/v1",
        discoverModels: false,
        models: [{ id: "m-4k", contextWindow: 4_000 }],
      },
    ],
    profiles: [
      {
        ...baseProfile,
        id: "compact-4k",
        model: "m-4k",
        context: { mode: "compact", compactThreshold: 0.8, reserveOutputTokens: 500, keepRecentTurns: 1 },
      },
    ],
    defaultProfile: "compact-4k",
  };
  const compactionRequests = [];
  const env = installRuntime(config, {
    fetchHandler: (req) => {
      const body = JSON.parse(req.body);
      compactionRequests.push(body);
      return {
        status: 200,
        body: JSON.stringify(makeReply("BOUNDED_SUMMARY: condensed oversized history safely.", { promptTokens: 1_500, completionTokens: 40 })),
      };
    },
    streamReplies: [makeReply("recovered from oversized history", { promptTokens: 900, completionTokens: 20 })],
  });

  plugin.openSession({ tabId: "oversized-sess", config: { profile: "compact-4k" } });
  plugin.closeSession("oversized-sess");

  // Seed persisted history with > 40,000 tokens (>10x the 4,000-token window!) of old tool outputs.
  const seeded = readHistory(env, "oversized-sess");
  seeded.turns = [{ role: "user", content: "initial oversized task", sourceId: "u0", rowSeq: 0 }];
  let seq = 1;
  for (let i = 0; i < 6; i++) {
    seeded.turns.push({
      role: "assistant",
      content: `reading chunk ${i}`,
      toolCalls: [{ id: `ov-${i}`, name: "read_file", arguments: JSON.stringify({ path: `chunk-${i}.log` }) }],
      sourceId: `a-${i}`,
      rowSeq: seq++,
    });
    seeded.turns.push({
      role: "tool",
      toolCallId: `ov-${i}`,
      content: `START_CHUNK_${i}\n` + "L".repeat(20_000) + `\nEND_CHUNK_${i}`,
      sourceId: `t-${i}`,
      rowSeq: seq++,
    });
  }
  seeded.nextRow = seq;
  writeHistory(env, seeded);

  plugin.openSession({ tabId: "oversized-sess", config: { profile: "compact-4k" } });
  plugin.sendMessage("oversized-sess", "continue cleanly");
  const polled = drain("oversized-sess");

  assert.equal(polled.done, true);
  assert.equal(polled.messages.at(-1).content, "recovered from oversized history");
  assert.equal(compactionRequests.length, 1);

  const compReq = compactionRequests[0];
  const compSysTokens = estimateTextTokens(compReq.messages[0].content);
  const compUserTokens = estimateTextTokens(compReq.messages[1].content);
  assert.ok(
    compSysTokens + compUserTokens + compReq.max_tokens < 4_000,
    `compaction request (${compSysTokens} + ${compUserTokens} + ${compReq.max_tokens}) must fit inside 4000-token window`,
  );
  assert.ok(env.streamRequests[0].messages.some((m) => (m.content || "").includes("BOUNDED_SUMMARY")));
  assert.deepEqual(plugin.closeSession("oversized-sess"), { sessionId: "oversized-sess", processExited: true });
});

test("21. Compaction failure on a multi-tool turn elides old tool outputs with marker, preserves system prompt + summary + recent turns, emits warning row, and continues (plus reload safety)", () => {
  const files = [
    ["/project/a.txt", "ALPHA_BODY_" + "A".repeat(4_500)],
    ["/project/b.txt", "BETA_BODY_" + "B".repeat(4_500)],
    ["/project/c.txt", "GAMMA_RECENT_VERBATIM"],
  ];
  const config = {
    endpoints: [
      {
        id: "local",
        baseUrl: "http://127.0.0.1:18084/v1",
        discoverModels: false,
        models: [{ id: "m-fallback", contextWindow: 8_000 }],
      },
    ],
    profiles: [
      {
        ...baseProfile,
        id: "fallback-prof",
        model: "m-fallback",
        allow: ["read_file"],
        context: { mode: "compact", compactThreshold: 0.75, reserveOutputTokens: 1_000, keepRecentTurns: 2 },
      },
    ],
    defaultProfile: "fallback-prof",
  };
  // Usable = 7000, threshold = floor(7000 * 0.75) = 5250.
  let compactionCalls = 0;
  const env = installRuntime(config, {
    files,
    fetchHandler: () => {
      compactionCalls++;
      return {
        status: 0,
        error: "request failed: error sending request for url (http://127.0.0.1:18084/v1/chat/completions)",
        body: "",
      };
    },
    streamReplies: [
      // Round 1: read a.txt (~1500 tokens)
      makeReply("reading a", {
        calls: [makeToolCall("fb-1", "read_file", { path: "a.txt" })],
        promptTokens: 2_000,
        completionTokens: 25,
      }),
      // Round 2: read b.txt (~1500 tokens); measured promptTokens=3,600
      makeReply("reading b", {
        calls: [makeToolCall("fb-2", "read_file", { path: "b.txt" })],
        promptTokens: 3_600,
        completionTokens: 25,
      }),
      // Round 3: measured promptTokens=5,220 -> calls read_file(c.txt). Appended turn + tool result push > 5250 ->
      // compaction fires, fails with transport error -> fallback trims old tool outputs (fb-1, fb-2), emits warning, continues!
      makeReply("reading c", {
        calls: [makeToolCall("fb-3", "read_file", { path: "c.txt" })],
        promptTokens: 5_220,
        completionTokens: 25,
      }),
      // Round 4: turn continues smoothly and finishes!
      makeReply("finished after eliding old tool outputs", { promptTokens: 1_400, completionTokens: 25 }),
    ],
  });

  plugin.openSession({
    tabId: "fallback-elide",
    systemPrompt: "HOST_SYSTEM_MUST_STAY",
    config: { profile: "fallback-prof" },
  });
  // Seed a prior compaction summary to verify fallback trimming preserves it verbatim.
  plugin.closeSession("fallback-elide");
  const pre = readHistory(env, "fallback-elide");
  pre.compaction = { mode: "compact", epoch: 1, summary: "EXISTING_SUMMARY_PRESERVED", compactedTurnCount: 2, compactedAt: 9_000 };
  writeHistory(env, pre);

  plugin.openSession({
    tabId: "fallback-elide",
    systemPrompt: "HOST_SYSTEM_MUST_STAY",
    config: { profile: "fallback-prof" },
  });
  plugin.sendMessage("fallback-elide", "read a, b, c and finish");
  const polled = drain("fallback-elide", 40);

  assert.equal(polled.done, true);
  assert.equal(compactionCalls, 1);
  assert.equal(polled.messages.at(-1).content, "finished after eliding old tool outputs");
  assert.equal(polled.messages.filter((m) => m.systemSubtype === "turn_stop_reason").length, 0);
  const warnings = polled.messages.filter((m) => m.type === "system" && m.systemSubtype === "warning");
  assert.equal(warnings.length, 1);
  assert.match(warnings[0].content, /compaction failed/i);
  assert.match(warnings[0].content, /elided/i);

  // Verify wire request after fallback trimming:
  const postFallbackReq = env.streamRequests.at(-1);
  // 1. System prompt kept intact.
  assert.ok(postFallbackReq.messages[0].content.includes("HOST_SYSTEM_MUST_STAY"));
  // 2. Prior summary preserved!
  assert.ok(postFallbackReq.messages.some((m) => (m.content || "").includes("EXISTING_SUMMARY_PRESERVED")));
  // 3. Old tool outputs elided with marker (bulky payloads gone)!
  const fb1Wire = postFallbackReq.messages.find((m) => m.role === "tool" && m.tool_call_id === "fb-1");
  const fb2Wire = postFallbackReq.messages.find((m) => m.role === "tool" && m.tool_call_id === "fb-2");
  assert.ok(fb1Wire && fb1Wire.content.startsWith(ELIDED_TOOL_MARKER_PREFIX), `expected elided fb-1, got ${fb1Wire?.content}`);
  assert.ok(fb2Wire && fb2Wire.content.startsWith(ELIDED_TOOL_MARKER_PREFIX), `expected elided fb-2, got ${fb2Wire?.content}`);
  assert.equal(fb1Wire.content.includes("ALPHA_BODY_"), false);
  // 4. Recent pending tool result kept verbatim!
  const fb3Wire = postFallbackReq.messages.find((m) => m.role === "tool" && m.tool_call_id === "fb-3");
  assert.ok(fb3Wire && fb3Wire.content.includes("GAMMA_RECENT_VERBATIM"));

  // Reload preserves elided turns, summary, and single warning row without error.
  assert.deepEqual(plugin.closeSession("fallback-elide"), { sessionId: "fallback-elide", processExited: true });
  plugin.openSession({
    tabId: "fallback-elide",
    systemPrompt: "HOST_SYSTEM_MUST_STAY",
    config: { profile: "fallback-prof" },
  });
  const reloaded = plugin.poll("fallback-elide");
  assert.equal(reloaded.messages.filter((m) => m.systemSubtype === "warning").length, 1);
  assert.equal(readHistory(env, "fallback-elide").compaction.summary, "EXISTING_SUMMARY_PRESERVED");
  assert.deepEqual(plugin.closeSession("fallback-elide"), { sessionId: "fallback-elide", processExited: true });
});

test("22. Occupancy estimate includes turns appended since last measurement, and output reserve stays consistent with compaction threshold (prompt + reserve <= window)", () => {
  const endpoint = {
    id: "local",
    baseUrl: "http://127.0.0.1:1234/v1",
    models: [
      { id: "m-2k", contextWindow: 2_048 },
      { id: "m-8k", contextWindow: 8_192 },
      { id: "m-32k", contextWindow: 32_768 },
      { id: "m-64k", contextWindow: 65_536, maxOutputTokens: 16_384 },
      { id: "m-262k", contextWindow: 262_144 },
      { id: "m-512k", contextWindow: 524_288, maxOutputTokens: 65_536 },
    ],
  };

  // Output reserve scales consistently with model maxOutputTokens (capped at 25% of contextWindow)
  // so compactionThresholdTokens + reserveOutputTokens <= usableWindow + reserveOutputTokens === contextWindow ALWAYS.
  const expectations = [
    ["m-2k", 512],
    ["m-8k", 2_048],
    ["m-32k", 8_192],
    ["m-64k", 16_384],
    ["m-262k", 32_768],
    ["m-512k", 65_536],
  ];
  for (const [model, expectedReserve] of expectations) {
    const resolved = resolveContextSettings({ ...baseProfile, model }, endpoint);
    assert.equal(resolved.reserveOutputTokens, expectedReserve, `wrong default reserve for ${model}`);
    assert.equal(resolved.usableWindow + resolved.reserveOutputTokens, resolved.contextWindow);
    assert.ok(resolved.compactionThresholdTokens + resolved.reserveOutputTokens <= resolved.contextWindow);
  }

  // Occupancy estimate adds turns appended since last measured completion (assistant + tool results + meter).
  const hist = createHistory("occ-est", { ...baseProfile, model: "m-262k" }, [
    { role: "user", content: "initial request" },
  ]);
  hist.occupancy = {
    usedTokens: 150_000,
    windowTokens: 262_144,
    compactionThresholdTokens: 183_500,
    mode: "compact",
    updatedAt: 1_000,
    atTurnCount: 1,
    compactionEpoch: 0,
    measured: true,
    systemPromptTokens: 500,
  };
  const resolved262 = resolveContextSettings(hist.profile, endpoint);
  const beforeAppend = estimateRequestPromptTokens("sys", buildWireTurns(hist.turns, resolved262), [], hist);
  assert.equal(beforeAppend.estimatedPromptTokens, 150_000);
  assert.equal(beforeAppend.deltaTokens, 0);

  // Append assistant tool call + two large tool results (~20,000 tokens) since the last measurement.
  hist.turns.push({
    role: "assistant",
    content: "calling tools",
    toolCalls: [
      { id: "c1", name: "read_file", arguments: '{"path":"a.ts"}' },
      { id: "c2", name: "read_file", arguments: '{"path":"b.ts"}' },
    ],
  });
  hist.turns.push({ role: "tool", toolCallId: "c1", content: "X".repeat(30_000) });
  hist.turns.push({ role: "tool", toolCallId: "c2", content: "Y".repeat(30_000), meter: "[rotterdom] turn 1" });

  const afterAppend = estimateRequestPromptTokens("sys", buildWireTurns(hist.turns, resolved262), [], hist);
  assert.ok(afterAppend.deltaTokens >= 20_000, `expected >= 20000 delta tokens, got ${afterAppend.deltaTokens}`);
  assert.equal(afterAppend.estimatedPromptTokens, 150_000 + afterAppend.deltaTokens);
  assert.ok(afterAppend.estimatedPromptTokens + resolved262.reserveOutputTokens <= resolved262.contextWindow);
});

test("23. closeSession returns ChatBackendCloseReceipt for idle and active sessions", () => {
  const config = {
    endpoints: [{ id: "local", baseUrl: "http://127.0.0.1:1234/v1", discoverModels: false, models: [{ id: "m1", contextWindow: 16_000 }] }],
    profiles: [{ ...baseProfile, id: "coding", model: "m1" }],
    defaultProfile: "coding",
  };
  installRuntime(config, {
    streamReplies: [makeReply("ok")],
  });

  // Idle session close
  plugin.openSession({ tabId: "close-idle", config: { profile: "coding" } });
  const idleReceipt = plugin.closeSession("close-idle");
  assert.deepEqual(idleReceipt, { sessionId: "close-idle", processExited: true });
  assert.deepEqual(Object.keys(idleReceipt).sort(), ["processExited", "sessionId"]);

  // Active/in-flight session close
  plugin.openSession({ tabId: "close-busy", config: { profile: "coding" } });
  plugin.sendMessage("close-busy", "in-flight request");
  const busyReceipt = plugin.closeSession("close-busy");
  assert.deepEqual(busyReceipt, { sessionId: "close-busy", processExited: true });
});

test("24. Manual compaction (compactSession and /compact) works at any occupancy (low, 100%, over-window) with bounded request and trimming fallback", () => {
  const config = {
    endpoints: [
      {
        id: "local",
        baseUrl: "http://127.0.0.1:18084/v1",
        discoverModels: false,
        models: [{ id: "m-4k", contextWindow: 4_000 }],
      },
    ],
    profiles: [
      {
        ...baseProfile,
        id: "manual-compact",
        model: "m-4k",
        context: { mode: "compact", compactThreshold: 0.8, reserveOutputTokens: 500, keepRecentTurns: 1 },
      },
    ],
    defaultProfile: "manual-compact",
  };

  // 24a. Manual compact at LOW occupancy (well below 80% threshold) succeeds via compactSession().
  const lowSummaryReqs = [];
  const lowEnv = installRuntime(config, {
    fetchHandler: (req) => {
      lowSummaryReqs.push(JSON.parse(req.body));
      return {
        status: 200,
        body: JSON.stringify(makeReply("LOW_OCC_MANUAL_SUMMARY", { promptTokens: 200, completionTokens: 25 })),
      };
    },
    streamReplies: [
      makeReply("reply 1", { promptTokens: 400, completionTokens: 20 }),
      makeReply("reply 2", { promptTokens: 600, completionTokens: 20 }),
      makeReply("after manual compact", { promptTokens: 350, completionTokens: 20 }),
    ],
  });
  plugin.openSession({ tabId: "manual-low", config: { profile: "manual-compact" } });
  plugin.sendMessage("manual-low", "msg 1");
  drain("manual-low");
  plugin.sendMessage("manual-low", "msg 2");
  drain("manual-low");
  assert.equal(lowSummaryReqs.length, 0);
  const lowRes = plugin.compactSession("manual-low", "keep decisions");
  assert.deepEqual(Object.keys(lowRes).sort(), ["compacted", "sessionId", "summaryTokens"]);
  assert.equal(lowRes.sessionId, "manual-low");
  assert.equal(lowRes.compacted, true);
  assert.ok(Number.isInteger(lowRes.summaryTokens) && lowRes.summaryTokens >= 0);
  assert.equal(lowSummaryReqs.length, 1);
  assert.ok(lowSummaryReqs[0].messages[0].content.includes("keep decisions"));
  const lowAfterCompact = plugin.poll("manual-low");
  assert.ok(lowAfterCompact.messages.some((m) => m.timelineMarker?.kind === "context_compaction"));
  assert.equal(lowAfterCompact.messages.filter((m) => m.systemSubtype === "warning").length, 0);
  plugin.sendMessage("manual-low", "msg 3");
  const lowPolled = drain("manual-low");
  assert.equal(lowPolled.messages.at(-1).content, "after manual compact");
  assert.ok(lowEnv.streamRequests.at(-1).messages.some((m) => (m.content || "").includes("LOW_OCC_MANUAL_SUMMARY")));
  plugin.closeSession("manual-low");

  // 24b. Over-window stuck session at 100%+ (Scribe 2051670a recovery):
  // both manual compactSession (with bounded summarization) AND /compact (with trimming fallback on 503) succeed!
  const stuckSummaryReqs = [];
  const stuckEnv = installRuntime(config, {
    fetchHandler: (req) => {
      stuckSummaryReqs.push(JSON.parse(req.body));
      return {
        status: 200,
        body: JSON.stringify(makeReply("RECOVERED_OVER_WINDOW_SUMMARY", { promptTokens: 1_200, completionTokens: 40 })),
      };
    },
    streamReplies: [makeReply("session unstuck and answering", { promptTokens: 800, completionTokens: 25 })],
  });

  const seedOverWindowHistory = (env, tabId) => {
    plugin.openSession({ tabId, config: { profile: "manual-compact" } });
    plugin.closeSession(tabId);
    const seeded = readHistory(env, tabId);
    seeded.turns = [{ role: "user", content: "audit everything", sourceId: "u0", rowSeq: 0 }];
    let seq = 1;
    for (let i = 0; i < 6; i++) {
      seeded.turns.push({
        role: "assistant",
        content: `tool round ${i}`,
        toolCalls: [{ id: `stuck-${i}`, name: "read_file", arguments: JSON.stringify({ path: `f${i}.ts` }) }],
        sourceId: `a-${i}`,
        rowSeq: seq++,
      });
      seeded.turns.push({
        role: "tool",
        toolCallId: `stuck-${i}`,
        content: `FILE_${i}_HEAD_` + "D".repeat(18_000) + `_TAIL_${i}`,
        sourceId: `t-${i}`,
        rowSeq: seq++,
      });
    }
    seeded.nextRow = seq;
    seeded.occupancy = {
      usedTokens: 4_000, // 100% full!
      windowTokens: 4_000,
      compactionThresholdTokens: 2_800,
      mode: "compact",
      updatedAt: 9_000,
      atTurnCount: seeded.turns.length,
      compactionEpoch: 0,
      measured: true,
    };
    writeHistory(env, seeded);
  };

  seedOverWindowHistory(stuckEnv, "scribe-stuck");
  plugin.openSession({ tabId: "scribe-stuck", config: { profile: "manual-compact" } });
  assert.equal(plugin.sessionInfo("scribe-stuck").context.used_tokens, 4_000);

  const recovered = plugin.compactSession("scribe-stuck");
  assert.deepEqual(Object.keys(recovered).sort(), ["compacted", "sessionId", "summaryTokens"]);
  assert.equal(recovered.sessionId, "scribe-stuck");
  assert.equal(recovered.compacted, true);
  assert.ok(Number.isInteger(recovered.summaryTokens) && recovered.summaryTokens >= 0 && recovered.summaryTokens <= 3_500);
  assert.equal(stuckSummaryReqs.length, 1);
  const stuckPolled = plugin.poll("scribe-stuck");
  assert.ok(stuckPolled.messages.some((m) => m.timelineMarker?.kind === "context_compaction"));
  assert.ok(stuckPolled.messages.some((m) => m.systemSubtype === "compact_summary" && m.content.includes("RECOVERED_OVER_WINDOW_SUMMARY")));
  assert.equal(stuckPolled.messages.filter((m) => m.systemSubtype === "warning" && /compaction failed/i.test(m.content)).length, 0);
  // Compaction request strictly fit inside the 4,000-token window!
  const cReq = stuckSummaryReqs[0];
  assert.ok(estimateTextTokens(cReq.messages[0].content) + estimateTextTokens(cReq.messages[1].content) + cReq.max_tokens < 4_000);
  // Occupancy dropped below usableWindow (3500)!
  assert.ok(plugin.sessionInfo("scribe-stuck").context.used_tokens <= 3_500);
  // Session is now unstuck and accepts the next turn cleanly!
  plugin.sendMessage("scribe-stuck", "now continue");
  const afterStuck = drain("scribe-stuck");
  assert.equal(afterStuck.done, true);
  assert.equal(afterStuck.messages.at(-1).content, "session unstuck and answering");
  plugin.closeSession("scribe-stuck");

  // 24c. Over-window stuck session when compaction endpoint fails: `/compact` falls back to deterministic trimming and unstucks the session!
  const failEnv = installRuntime(config, {
    fetchHandler: () => ({ status: 0, error: "connection refused", body: "" }),
    streamReplies: [makeReply("continued after /compact fallback", { promptTokens: 900, completionTokens: 20 })],
  });
  seedOverWindowHistory(failEnv, "scribe-stuck-fail");
  plugin.openSession({ tabId: "scribe-stuck-fail", config: { profile: "manual-compact" } });
  plugin.sendMessage("scribe-stuck-fail", "/compact");
  const afterSlashCompact = plugin.poll("scribe-stuck-fail");
  assert.equal(afterSlashCompact.done, true);
  assert.equal(failEnv.streamRequests.length, 0, "/compact must not be sent as a normal user prompt");
  assert.ok(afterSlashCompact.messages.some((m) => m.systemSubtype === "warning" && /compaction failed/i.test(m.content)));
  assert.ok(plugin.sessionInfo("scribe-stuck-fail").context.used_tokens <= 3_500);
  plugin.sendMessage("scribe-stuck-fail", "continue now");
  const continuedAfterFail = drain("scribe-stuck-fail");
  assert.equal(continuedAfterFail.messages.at(-1).content, "continued after /compact fallback");
  plugin.closeSession("scribe-stuck-fail");

  // 24d. Busy-session compactSession() returns strict receipt with compacted=false and executes at the next tool boundary!
  const busySummaryReqs = [];
  const busyEnv = installRuntime(config, {
    files: [["/project/note.txt", "hello note"]],
    fetchHandler: (req) => {
      busySummaryReqs.push(JSON.parse(req.body));
      return {
        status: 200,
        body: JSON.stringify(makeReply("QUEUED_BUSY_SUMMARY", { promptTokens: 220, completionTokens: 20 })),
      };
    },
    streamReplies: [
      makeReply("first answer", { promptTokens: 400, completionTokens: 20 }),
      makeReply("calling tool", {
        calls: [makeToolCall("bc-1", "read_file", { path: "note.txt" })],
        promptTokens: 600,
        completionTokens: 20,
      }),
      makeReply("done after queued compact", { promptTokens: 350, completionTokens: 20 }),
    ],
  });
  plugin.openSession({ tabId: "busy-compact", config: { profile: "manual-compact" } });
  plugin.sendMessage("busy-compact", "turn one");
  drain("busy-compact");
  plugin.sendMessage("busy-compact", "turn two with tool");
  // Session is now mid-turn (stream in flight). Request manual compact while busy:
  const queuedReceipt = plugin.compactSession("busy-compact", "focus on note.txt");
  assert.equal(queuedReceipt.sessionId, "busy-compact");
  assert.equal(queuedReceipt.compacted, false);
  assert.ok(Object.keys(queuedReceipt).every((k) => ["sessionId", "compacted", "summaryTokens"].includes(k)));
  assert.equal(busySummaryReqs.length, 0);
  const busyFinal = drain("busy-compact", 20);
  assert.equal(busyFinal.done, true);
  assert.equal(busyFinal.messages.at(-1).content, "done after queued compact");
  assert.equal(busySummaryReqs.length, 1);
  assert.ok(busySummaryReqs[0].messages[0].content.includes("focus on note.txt"));
  assert.ok(busyEnv.streamRequests.at(-1).messages.some((m) => (m.content || "").includes("QUEUED_BUSY_SUMMARY")));
  plugin.closeSession("busy-compact");
});

test("25. Vision & image attachments: OpenAI content-part encoding, /props discovery, vision=false file fallback + notice row, history by reference, and compaction dropping old images", () => {
  const SAMPLE_PNG_B64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aK1cAAAAASUVORK5CYII=";

  // 25a. /props URL + modalities.vision parser unit checks.
  assert.equal(propsUrlForEndpoint("http://127.0.0.1:18084/v1"), "http://127.0.0.1:18084/props");
  assert.equal(propsUrlForEndpoint("http://127.0.0.1:18084"), "http://127.0.0.1:18084/props");
  assert.equal(parseEndpointPropsVision(JSON.stringify({ modalities: { vision: true } })), true);
  assert.equal(parseEndpointPropsVision(JSON.stringify({ modalities: { vision: false } })), false);
  assert.equal(parseEndpointPropsVision("{}"), null);

  // 25b. Vision discovered live from GET /props { modalities: { vision: true } }:
  // encodes OpenAI [{type:"text"}, {type:"image_url", image_url:{url:"data:image/png;base64,..."}}],
  // stores ONLY reference (path/sha256) in persisted history (zero inline base64!),
  // and compaction reduces old image turns down to "[image: <path>]" text!
  const visionConfig = {
    endpoints: [
      {
        id: "blackstar",
        baseUrl: "http://127.0.0.1:18084/v1",
        discoverModels: false,
        models: [
          { id: "qwen4-35b-a3b", contextWindow: 8_000 },
          { id: "text-only-declared", contextWindow: 8_000, vision: false },
          { id: "vision-declared", contextWindow: 8_000, vision: true },
        ],
      },
    ],
    profiles: [
      {
        ...baseProfile,
        id: "vision-prof",
        endpoint: "blackstar",
        model: "qwen4-35b-a3b",
        context: { mode: "compact", compactThreshold: 0.75, reserveOutputTokens: 1_000, keepRecentTurns: 2, pinInitialUserTurn: true },
      },
      {
        ...baseProfile,
        id: "novision-prof",
        endpoint: "blackstar",
        model: "text-only-declared",
      },
    ],
    defaultProfile: "vision-prof",
  };

  let propsProbes = 0;
  const compactionReqs = [];
  const env = installRuntime(visionConfig, {
    fetchHandler: (req) => {
      if (req.url === "http://127.0.0.1:18084/props") {
        propsProbes++;
        return { status: 200, body: JSON.stringify({ modalities: { vision: true } }) };
      }
      if (req.url.endsWith("/chat/completions")) {
        compactionReqs.push(JSON.parse(req.body));
        return {
          status: 200,
          body: JSON.stringify(makeReply("VISION_COMPACT_SUMMARY: image was red.", { promptTokens: 250, completionTokens: 20 })),
        };
      }
      return { status: 404, body: "{}" };
    },
    streamReplies: [
      makeReply("Red", { promptTokens: 1_400, completionTokens: 10 }),
      makeReply("Still remember it was red.", { promptTokens: 5_500, completionTokens: 15 }),
      makeReply("Post-compaction reply.", { promptTokens: 700, completionTokens: 15 }),
    ],
  });

  plugin.openSession({
    tabId: "vis-sess",
    identity: { tabId: "vis-sess", cwd: "/project", role: "worker" },
    config: { profile: "vision-prof" },
  });
  plugin.sendMessage("vis-sess", "What color is this?", [
    { id: "att-1", mimeType: "image/png", data: SAMPLE_PNG_B64 },
  ]);
  const firstPoll = drain("vis-sess");
  assert.equal(firstPoll.done, true);
  assert.equal(firstPoll.messages.at(-1).content, "Red");
  assert.equal(propsProbes, 1, "expected /props probe once to discover modalities.vision=true");

  // Verify exact OpenAI multimodal content-part encoding!
  const firstReq = env.streamRequests[0];
  const userMsg = firstReq.messages[1];
  assert.equal(userMsg.role, "user");
  assert.ok(Array.isArray(userMsg.content), "expected OpenAI content parts array");
  assert.deepEqual(userMsg.content, [
    { type: "text", text: "What color is this?" },
    { type: "image_url", image_url: { url: `data:image/png;base64,${SAMPLE_PNG_B64}` } },
  ]);

  // Verify persisted history stores image BY REFERENCE (path + sha256) and ZERO inline base64!
  const rawHistoryLog = env.files.get("/instance/rotterdom/session-vis-sess.t0.jsonl");
  assert.equal(rawHistoryLog.includes(SAMPLE_PNG_B64), false, "persisted JSONL history must never store inline base64");
  const persisted = readHistory(env, "vis-sess");
  assert.equal(persisted.turns[0].attachments.length, 1);
  assert.equal(persisted.turns[0].attachments[0].mimeType, "image/png");
  assert.ok(persisted.turns[0].attachments[0].path, "expected persisted file path reference");
  assert.ok(persisted.turns[0].attachments[0].sha256, "expected persisted sha256 reference");
  assert.equal("data" in persisted.turns[0].attachments[0], false);
  const savedImagePath = persisted.turns[0].attachments[0].path;

  // Send follow-up turn (pushes occupancy past threshold 5250), then another turn that triggers compaction:
  // pinnedInitial (turn 0 with image!) MUST have its old image part dropped down to "[image: <path>]" text!
  plugin.sendMessage("vis-sess", "follow up question");
  drain("vis-sess");
  plugin.sendMessage("vis-sess", "after compaction question");
  drain("vis-sess");

  assert.equal(compactionReqs.length, 1);
  // Compaction request never contains inline base64!
  assert.equal(JSON.stringify(compactionReqs[0]).includes(SAMPLE_PNG_B64), false);

  // Post-compaction wire request has NO image_url parts for the old pinned initial turn — reduced to "[image: <path>]" text!
  const postCompactReq = env.streamRequests.at(-1);
  const pinnedWire = postCompactReq.messages[1];
  assert.equal(typeof pinnedWire.content, "string", "compacted old image turn must drop to plain text");
  assert.ok(pinnedWire.content.includes(`[image: ${savedImagePath}]`), `expected [image: ${savedImagePath}], got ${pinnedWire.content}`);
  assert.equal(JSON.stringify(postCompactReq).includes("image_url"), false);
  plugin.closeSession("vis-sess");

  // 25c. vision=false model: never fails the turn, saves image as a file in working area,
  // puts its path in the turn text, emits ONE notice row ("this model cannot see images; saved as <path>"),
  // and sends plain text (zero image_url parts) to the endpoint!
  const noVisEnv = installRuntime(visionConfig, {
    fetchHandler: () => {
      throw new Error("explicit vision: false must not probe /props");
    },
    streamReplies: [makeReply("I see the saved path in your message.", { promptTokens: 400, completionTokens: 20 })],
  });
  plugin.openSession({
    tabId: "novis-sess",
    identity: { tabId: "novis-sess", cwd: "/project", role: "worker" },
    config: { profile: "novision-prof" },
  });
  plugin.sendMessage("novis-sess", "describe this", [
    { id: "att-nv", mimeType: "image/png", data: SAMPLE_PNG_B64 },
  ]);
  const nvPoll = drain("novis-sess");

  assert.equal(nvPoll.done, true);
  assert.equal(nvPoll.messages.at(-1).content, "I see the saved path in your message.");
  // Exactly ONE notice row stating "this model cannot see images; saved as <path>"!
  const noticeRows = nvPoll.messages.filter((m) => m.type === "system" && m.systemSubtype === "warning");
  assert.equal(noticeRows.length, 1);
  const noticeMatch = /^this model cannot see images; saved as (.+)$/.exec(noticeRows[0].content);
  assert.ok(noticeMatch, `unexpected notice text: ${noticeRows[0].content}`);
  const fallbackSavedPath = noticeMatch[1];
  // File was actually stored in the session's working area!
  assert.ok(noVisEnv.files.has(fallbackSavedPath), `expected saved image file at ${fallbackSavedPath}`);
  // Turn text sent to the model contains the saved path and ZERO image_url parts!
  const nvReq = noVisEnv.streamRequests[0];
  assert.equal(typeof nvReq.messages[1].content, "string");
  assert.ok(nvReq.messages[1].content.includes(fallbackSavedPath));
  assert.equal(JSON.stringify(nvReq).includes("image_url"), false);
  // Persisted history has zero inline base64!
  assert.equal(noVisEnv.files.get("/instance/rotterdom/session-novis-sess.t0.jsonl").includes(SAMPLE_PNG_B64), false);
  plugin.closeSession("novis-sess");
});

test("26. consumeInboundBoundary attachments contract: vision=true, vision=false pad inbox preservation, replay idempotency, refusal on invalid fields, and path-only oversized image degradation", () => {
  const SAMPLE_PNG_B64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aK1cAAAAASUVORK5CYII=";
  const config = {
    endpoints: [
      {
        id: "blackstar",
        baseUrl: "http://127.0.0.1:18084/v1",
        discoverModels: false,
        models: [
          { id: "vis-model", contextWindow: 16_000, vision: true },
          { id: "novis-model", contextWindow: 16_000, vision: false },
        ],
      },
    ],
    profiles: [
      { ...baseProfile, id: "vis", endpoint: "blackstar", model: "vis-model" },
      { ...baseProfile, id: "novis", endpoint: "blackstar", model: "novis-model" },
    ],
    defaultProfile: "vis",
  };

  // 26a. vision=true via consumeInboundBoundary: emits OpenAI image_url, keeps staged path, supports empty text, enforces replay idempotency & strict key refusal.
  const stagedVisPath = "/instance/runtime/agent-pads/ib-vis/inbox/image-u1-shot.png";
  const visEnv = installRuntime(config, {
    files: [[stagedVisPath, "RAW_BINARY_PNG_BYTES"]],
    streamReplies: [
      makeReply("It is a 1x1 transparent PNG.", { promptTokens: 1_200, completionTokens: 20 }),
      makeReply("Got image-only send.", { promptTokens: 1_300, completionTokens: 15 }),
    ],
  });
  plugin.openSession({
    tabId: "ib-vis",
    bindingNonce: "nonce-ib-vis",
    identity: { tabId: "ib-vis", cwd: "/project", role: "worker" },
    config: { profile: "vis" },
  });

  const ready1 = plugin.inboundBoundary("ib-vis");
  const { state: _s1, sessionId: _sid1, ...id1 } = ready1;
  const claim1 = {
    sendId: "send-vis-1",
    text: "What is in this screenshot?",
    attachments: [
      {
        id: `attachment:${stagedVisPath}`,
        mimeType: "image/png",
        path: stagedVisPath,
        data: SAMPLE_PNG_B64,
      },
    ],
  };

  // Unknown attachment field is refused before acceptance.
  const badField = plugin.consumeInboundBoundary("ib-vis", {
    ...id1,
    claims: [{ sendId: "send-bad", text: "hi", attachments: [{ id: "a", mimeType: "image/png", extra: true }] }],
  });
  assert.equal(badField.state, "refused_before_acceptance");

  // >16 attachments is refused before acceptance.
  const tooMany = plugin.consumeInboundBoundary("ib-vis", {
    ...id1,
    claims: [
      {
        sendId: "send-many",
        text: "too many",
        attachments: Array.from({ length: 17 }, (_, i) => ({ id: `a-${i}`, mimeType: "image/png", path: `/p/${i}.png` })),
      },
    ],
  });
  assert.equal(tooMany.state, "refused_before_acceptance");

  // Valid claim consumes cleanly.
  const r1 = plugin.consumeInboundBoundary("ib-vis", { ...id1, claims: [claim1] });
  assert.equal(r1.state, "consumed");
  assert.deepEqual(r1.sendIds, ["send-vis-1"]);

  // Exact replay returns the same consumed receipt without duplicating rows or turns.
  const r1Replay = plugin.consumeInboundBoundary("ib-vis", { ...id1, claims: [claim1] });
  assert.equal(r1Replay.state, "consumed");
  assert.deepEqual(r1Replay.sendIds, ["send-vis-1"]);

  // Mutated attachment payload on the same boundaryId is refused!
  const r1Mutated = plugin.consumeInboundBoundary("ib-vis", {
    ...id1,
    claims: [{ ...claim1, attachments: [{ ...claim1.attachments[0], data: "AAAA" }] }],
  });
  assert.equal(r1Mutated.state, "refused_before_acceptance");

  const p1 = drain("ib-vis");
  assert.equal(p1.done, true);
  assert.equal(p1.messages.at(-1).content, "It is a 1x1 transparent PNG.");
  assert.equal(p1.messages.filter((m) => m.id === "send-vis-1").length, 1);
  // Staged file was NOT overwritten!
  assert.equal(visEnv.files.get(stagedVisPath), "RAW_BINARY_PNG_BYTES");
  // Wire request carries exact OpenAI multimodal content parts!
  assert.deepEqual(visEnv.streamRequests[0].messages[1].content, [
    { type: "text", text: "What is in this screenshot?" },
    { type: "image_url", image_url: { url: `data:image/png;base64,${SAMPLE_PNG_B64}` } },
  ]);
  // Persisted history stores reference only (zero inline base64).
  assert.equal(visEnv.files.get("/instance/rotterdom/session-ib-vis.t0.jsonl").includes(SAMPLE_PNG_B64), false);

  // Empty text with image attachment is accepted on next idle boundary!
  const ready2 = plugin.inboundBoundary("ib-vis");
  const { state: _s2, sessionId: _sid2, ...id2 } = ready2;
  const r2 = plugin.consumeInboundBoundary("ib-vis", {
    ...id2,
    claims: [{ sendId: "send-vis-2", text: "", attachments: [{ id: "att-only", mimeType: "image/png", path: stagedVisPath, data: SAMPLE_PNG_B64 }] }],
  });
  assert.equal(r2.state, "consumed");
  const p2 = drain("ib-vis");
  assert.equal(p2.done, true);
  assert.equal(p2.messages.at(-1).content, "Got image-only send.");
  assert.deepEqual(visEnv.streamRequests[1].messages.at(-1).content, [
    { type: "image_url", image_url: { url: `data:image/png;base64,${SAMPLE_PNG_B64}` } },
  ]);
  plugin.closeSession("ib-vis");

  // 26b. vision=false via consumeInboundBoundary: preserves host-staged pad inbox path losslessly,
  // does not duplicate path already in <domios type="attachment" ... />, emits ONE notice row, and continues.
  const stagedNoVisPath = "/instance/runtime/agent-pads/ib-novis/inbox/image-u2-diagram.png";
  const noVisEnv = installRuntime(config, {
    files: [[stagedNoVisPath, "ORIGINAL_STAGED_PNG_BYTES"]],
    streamReplies: [makeReply("I see the staged path in your message.", { promptTokens: 450, completionTokens: 20 })],
  });
  plugin.openSession({
    tabId: "ib-novis",
    bindingNonce: "nonce-ib-novis",
    identity: { tabId: "ib-novis", cwd: "/project", role: "worker" },
    config: { profile: "novis" },
  });
  const readyNv = plugin.inboundBoundary("ib-novis");
  const { state: _snv, sessionId: _sidnv, ...idNv } = readyNv;
  const hostTagText = `Check this\n<domios type="attachment" kind="image" path="${stagedNoVisPath}" />`;
  const rNv = plugin.consumeInboundBoundary("ib-novis", {
    ...idNv,
    claims: [
      {
        sendId: "send-nv-1",
        text: hostTagText,
        attachments: [
          {
            id: `attachment:${stagedNoVisPath}`,
            mimeType: "image/png",
            path: stagedNoVisPath,
            data: SAMPLE_PNG_B64,
          },
        ],
      },
    ],
  });
  assert.equal(rNv.state, "consumed");
  const pNv = drain("ib-novis");
  assert.equal(pNv.done, true);
  assert.equal(pNv.messages.at(-1).content, "I see the staged path in your message.");
  // Host-staged file preserved untouched!
  assert.equal(noVisEnv.files.get(stagedNoVisPath), "ORIGINAL_STAGED_PNG_BYTES");
  // Exactly ONE notice row referencing the staged path!
  const nvNotices = pNv.messages.filter((m) => m.type === "system" && m.systemSubtype === "warning");
  assert.equal(nvNotices.length, 1);
  assert.equal(nvNotices[0].content, `this model cannot see images; saved as ${stagedNoVisPath}`);
  // Wire message is plain string with the staged path (no duplicate [image: ...] placeholder and zero image_url parts)!
  assert.equal(noVisEnv.streamRequests[0].messages[1].content, hostTagText);
  assert.equal(JSON.stringify(noVisEnv.streamRequests[0]).includes("image_url"), false);
  // Reload preserves the single notice row without duplication.
  plugin.closeSession("ib-novis");
  plugin.openSession({
    tabId: "ib-novis",
    bindingNonce: "nonce-ib-novis",
    identity: { tabId: "ib-novis", cwd: "/project", role: "worker" },
    config: { profile: "novis" },
  });
  assert.equal(plugin.poll("ib-novis").messages.filter((m) => m.systemSubtype === "warning").length, 1);
  plugin.closeSession("ib-novis");

  // 26c. Over-4MiB image on vision=true arriving with path ONLY (no base64 data) + non-image file attachment:
  // degrades gracefully to plain string wire content with [image: <path>] and [file: <path>], never fails!
  const hugeImgPath = "/instance/runtime/agent-pads/ib-big/inbox/image-u3-huge.png";
  const textFilePath = "/instance/runtime/agent-pads/ib-big/inbox/file-u4-notes.txt";
  const bigEnv = installRuntime(config, {
    files: [
      [hugeImgPath, "\x89PNG\r\n\x1a\nbinary"],
      [textFilePath, "some notes"],
    ],
    streamReplies: [makeReply("Handled oversized image path and file path.", { promptTokens: 400, completionTokens: 20 })],
  });
  plugin.openSession({
    tabId: "ib-big",
    bindingNonce: "nonce-ib-big",
    identity: { tabId: "ib-big", cwd: "/project", role: "worker" },
    config: { profile: "vis" },
  });
  const readyBig = plugin.inboundBoundary("ib-big");
  const { state: _sb, sessionId: _sidb, ...idBig } = readyBig;
  const rBig = plugin.consumeInboundBoundary("ib-big", {
    ...idBig,
    claims: [
      {
        sendId: "send-big-1",
        text: "inspect both",
        attachments: [
          { id: `attachment:${hugeImgPath}`, mimeType: "image/png", path: hugeImgPath },
          { id: `attachment:${textFilePath}`, mimeType: "text/plain", path: textFilePath },
        ],
      },
    ],
  });
  assert.equal(rBig.state, "consumed");
  const pBig = drain("ib-big");
  assert.equal(pBig.done, true);
  assert.equal(pBig.messages.at(-1).content, "Handled oversized image path and file path.");
  const bigWire = bigEnv.streamRequests[0].messages[1].content;
  assert.equal(typeof bigWire, "string", "when no image_url resolves, degrade cleanly to plain string content");
  assert.ok(bigWire.includes(`[image: ${hugeImgPath}]`));
  assert.ok(bigWire.includes(`[file: ${textFilePath}]`));
  assert.equal(JSON.stringify(bigEnv.streamRequests[0]).includes("image_url"), false);
  plugin.closeSession("ib-big");
});

const storageCfg = {
  endpoints: [{ id: "local", baseUrl: "http://127.0.0.1:1234/v1", discoverModels: false, models: [{ id: "m-declared", contextWindow: 16_000 }] }],
  profiles: [baseProfile],
  defaultProfile: "coding",
};
const runIo = (steps) => globalThis.host.io.run(steps);

/** Gives the runtime host the 1.24.1 log primitives over its file map and counts every log read and append. */
function withLogPrimitives(env) {
  const fs = globalThis.host.io.fs;
  const stats = { appends: [], ranges: [], heads: [], tails: [] };
  const head = fs.readFileHead;
  const tail = fs.readFileTail;
  fs.readFileHead = function* (p, n) {
    stats.heads.push({ path: p, n });
    return yield* head(p, n);
  };
  fs.readFileTail = function* (p, n) {
    stats.tails.push({ path: p, n });
    return yield* tail(p, n);
  };
  fs.appendFile = function* (p, text) {
    stats.appends.push({ path: p, bytes: Buffer.byteLength(text) });
    env.files.set(p, (env.files.get(p) ?? "") + text);
    return true;
  };
  fs.fileSize = function* (p) {
    return env.files.has(p) ? Buffer.byteLength(env.files.get(p)) : null;
  };
  fs.readFileRange = function* (p, offset, maxBytes) {
    stats.ranges.push({ path: p, offset, maxBytes });
    if (!env.files.has(p)) return null;
    const buf = Buffer.from(env.files.get(p), "utf8");
    const size = buf.length;
    let start = Math.min(offset, size);
    while (start < size && (buf[start] & 0xc0) === 0x80) start++;
    let end = Math.min(size, start + maxBytes);
    if (end < size) while (end > start && (buf[end] & 0xc0) === 0x80) end--;
    return { text: buf.subarray(start, end).toString("utf8"), offset: start, bytes: end - start, size, eof: end >= size };
  };
  return stats;
}

test("27. Append-only transcript: compaction never removes a stored turn; resume loads summary + tail as the model context and the first page from the log tail; older pages reach turn 0", () => {
  const env = installRuntime(storageCfg);
  const stats = withLogPrimitives(env);
  const id = "transcript-long";
  const base = `/instance/rotterdom/session-${id}`;
  const TURNS = 2350;
  const text = (i) => `turn ${i} ${"t".repeat(1500)}`;
  const h = createHistory(id, baseProfile);
  let epoch = 0;
  for (let i = 0; i < TURNS; i++) {
    h.turns.push({ role: i % 2 ? "assistant" : "user", content: text(i), rowSeq: i });
    h.nextRow = i + 1;
    if (i % 200 === 199) {
      // Compaction replaces the model context with a summary and the recent tail; the transcript keeps everything.
      epoch++;
      h.compaction = { mode: "compact", epoch, summary: `summary ${epoch}`, compactedTurnCount: i - 5 };
      h.turns = h.turns.slice(-6);
    }
    runIo(save(h));
  }
  const segs = historySegments(env, id);
  assert.ok(segs.length >= 10, `${segs.length} segments`);
  assert.equal(stats.appends.length, TURNS - segs.length, "every save but the first of each segment appends its delta");
  const transcript = decodeTranscript(id, segs);
  assert.equal(transcript.length, TURNS);
  transcript.forEach((turn, i) => assert.ok(turn.content === text(i), `stored turn ${i}`));

  // Resume: the model context is the latest summary plus the turns after it; the first page is the newest rows,
  // read from the newest segments only (older segments see a 4 KiB header probe at most).
  forget(id);
  stats.ranges.length = 0;
  stats.heads.length = 0;
  stats.tails.length = 0;
  const loaded = runIo(loadSession(id));
  loaded.adopt();
  assert.equal(loaded.history.compaction.summary, `summary ${epoch}`);
  assert.deepEqual(
    loaded.history.turns.map((turn) => turn.content),
    Array.from({ length: TURNS - 2194 }, (_, k) => text(2194 + k)),
  );
  assert.equal(loaded.records.length, HISTORY_FIRST_PAGE_ROWS);
  assert.equal(loaded.records.at(-1).turn.content, text(TURNS - 1));
  const readSegments = new Set(stats.ranges.map((r) => r.path).filter((p) => p.endsWith(".jsonl")));
  assert.ok(readSegments.size <= 3, `read ${readSegments.size} of ${segs.length} segments`);
  assert.equal(readSegments.has(`${base}.t0.jsonl`), false);
  assert.ok(stats.heads.every((r) => r.n <= 4096), "older segments: header probes only");
  assert.equal(stats.tails.length, 0);

  // Older pages come from the log on demand, back to the first turn, without gaps or repeats.
  const all = loaded.records.map((r) => r.turn.content);
  let cursor = loaded.records[0].turn.tx;
  for (let pages = 0; cursor !== null && pages < 100; pages++) {
    const page = runIo(readTranscriptPage(id, cursor, 200));
    assert.ok(page.records.length > 0 && page.records.length <= 200);
    all.unshift(...page.records.map((r) => r.turn.content));
    cursor = page.cursor;
  }
  assert.equal(cursor, null);
  assert.equal(all.length, TURNS);
  all.forEach((content, i) => assert.ok(content === text(i), `paged turn ${i}`));

  // The session continues on the same log: sealed segments stay byte-identical, the tail only grows.
  loaded.history.turns.push({ role: "user", content: "after resume", rowSeq: TURNS });
  loaded.history.nextRow = TURNS + 1;
  runIo(save(loaded.history));
  const after = historySegments(env, id);
  segs.slice(0, -1).forEach((raw, n) => assert.ok(after[n] === raw, `segment ${n} rewritten`));
  assert.ok(after[segs.length - 1].startsWith(segs.at(-1)) || after.length > segs.length);
  assert.equal(decodeTranscript(id, after).length, TURNS + 1);
  forget(id);

  // Without compaction, a context larger than the load budget resumes with the newest turns that fit, visibly;
  // the transcript keeps every turn (more than 5 MiB here).
  const bid = "context-budget";
  const big = (i) => `big ${i} ${"b".repeat(64 * 1024)}`;
  const hb = createHistory(bid, baseProfile);
  for (let i = 0; i < 90; i++) {
    hb.turns.push({ role: i % 2 ? "assistant" : "user", content: big(i), rowSeq: i });
    hb.nextRow = i + 1;
    runIo(save(hb));
  }
  const bsegs = historySegments(env, bid);
  assert.ok(bsegs.reduce((n, raw) => n + Buffer.byteLength(raw), 0) > 5 * 1024 * 1024);
  forget(bid);
  const lb = runIo(loadSession(bid));
  const ctxBytes = lb.history.turns.reduce((n, turn) => n + Buffer.byteLength(JSON.stringify(turn)), 0);
  assert.ok(ctxBytes <= HISTORY_CONTEXT_LOAD_BYTES, `${ctxBytes} context bytes`);
  assert.ok(ctxBytes > HISTORY_CONTEXT_LOAD_BYTES - 2 * 70 * 1024, `${ctxBytes} context bytes`);
  assert.equal(lb.history.turns.at(-1).content, big(89));
  assert.ok(lb.history.events.some((e) => e.systemSubtype === "warning" && /load budget/.test(e.content)));
  assert.equal(lb.history.occupancy?.measured ?? false, false);
  runIo(save(lb.history));
  forget(bid);
  const again = runIo(loadSession(bid));
  assert.equal(again.history.turns.length, lb.history.turns.length);
  const btranscript = decodeTranscript(bid, historySegments(env, bid));
  assert.equal(btranscript.length, 90);
  btranscript.forEach((turn, i) => assert.ok(turn.content === big(i), `stored turn ${i}`));
  forget(bid);
});

test("28. Log reads skip a corrupt middle line with a warning, migrate an oversized legacy v3 log without rewriting it, and degrade a legacy log past the 1.24.0 read window to head + tail", () => {
  const env = installRuntime(storageCfg);
  const logs = [];
  globalThis.host.log = (level, message) => logs.push({ level, message });
  withLogPrimitives(env);
  const id = "corrupt-mid";
  const base = `/instance/rotterdom/session-${id}`;
  const text = (i) => `c${i} ${"c".repeat(2000)}`;
  const h = createHistory(id, baseProfile);
  for (let i = 0; i < 400; i++) {
    h.turns.push({ role: i % 2 ? "assistant" : "user", content: text(i), rowSeq: i });
    h.nextRow = i + 1;
    runIo(save(h));
  }
  forget(id);
  const segs = historySegments(env, id);
  assert.ok(segs.length >= 3);
  const mid = Math.floor(segs.length / 2);
  const lines = segs[mid].split("\n");
  let victim = Math.floor(lines.length / 2);
  while (!lines[victim].startsWith('{"t":"turn"')) victim++;
  const lost = JSON.parse(lines[victim]).turn.content;
  lines.splice(victim, 1, "not json at all", '{"t":"turn","tx":12,"turn":{"role":"us');
  env.files.set(`${base}.t${mid}.jsonl`, lines.join("\n"));
  const loaded = runIo(loadSession(id));
  assert.equal(loaded.history.turns.length, 399);
  assert.equal(loaded.history.turns.some((turn) => turn.content === lost), false);
  assert.deepEqual(
    loaded.history.turns.map((turn) => turn.content),
    Array.from({ length: 400 }, (_, i) => text(i)).filter((c) => c !== lost),
  );
  assert.ok(logs.filter((l) => l.level === "warn" && /corrupt line/.test(l.message)).length >= 2, "corrupt lines are logged");
  assert.equal(decodeTranscript(id, historySegments(env, id)).length, 399);
  // The session continues past the damage.
  loaded.history.turns.push({ role: "user", content: "still here", rowSeq: 400 });
  loaded.history.nextRow = 401;
  runIo(save(loaded.history));
  forget(id);
  assert.equal(runIo(loadSession(id)).history.turns.at(-1).content, "still here");
  forget(id);

  // A legacy v3 single-file log of 3 MiB (beyond the old 1 MiB ceiling) loads whole through ranged reads; a stale
  // legacy segment of another generation is ignored; the next save starts a v4 log and leaves the legacy file as is.
  const legacyLog = (lid, count, size) => {
    const turns = Array.from({ length: count }, (_, i) => ({ role: i % 2 ? "assistant" : "user", content: `legacy ${i} ${"l".repeat(size)}`, rowSeq: i }));
    const text = [
      { t: "header", v: 3, id: lid, gen: "old", seg: 0 },
      { t: "profile", profile: baseProfile },
      { t: "state", run: 0, nextRow: count },
      ...turns.map((turn) => ({ t: "turn", turn })),
    ]
      .map((r) => `${JSON.stringify(r)}\n`)
      .join("");
    return { turns, text };
  };
  const lid = "legacy-big";
  const lbase = `/instance/rotterdom/session-${lid}`;
  const legacy = legacyLog(lid, 1200, 2500);
  env.files.set(`${lbase}.jsonl`, legacy.text);
  env.files.set(`${lbase}.1.jsonl`, `${JSON.stringify({ t: "header", v: 3, id: lid, gen: "stale", seg: 1 })}\n${JSON.stringify({ t: "turn", turn: { role: "user", content: "stale" } })}\n`);
  const fromLegacy = runIo(loadSession(lid));
  assert.equal(fromLegacy.history.turns.length, 1200);
  assert.equal(fromLegacy.history.turns.some((turn) => turn.content === "stale"), false);
  runIo(save(fromLegacy.history));
  assert.equal(env.files.get(`${lbase}.jsonl`), legacy.text);
  const migrated = decodeTranscript(lid, historySegments(env, lid));
  assert.deepEqual(migrated.map((turn) => turn.content), legacy.turns.map((turn) => turn.content));
  assert.ok(historySegments(env, lid).length > 1, "a large migration spans several segments");
  forget(lid);
  assert.equal(runIo(loadSession(lid)).history.turns.length, 1200);
  forget(lid);

  // On a 1.24.0 host (no ranged reads) a legacy log past the 4 MiB tail window loads its head and tail with a
  // warning instead of failing; the unread middle is skipped, never invented.
  const oldEnv = installRuntime(storageCfg);
  const oldLogs = [];
  globalThis.host.log = (level, message) => oldLogs.push({ level, message });
  const wid = "legacy-window";
  const wide = legacyLog(wid, 2200, 2500);
  oldEnv.files.set(`/instance/rotterdom/session-${wid}.jsonl`, wide.text);
  const partial = runIo(loadSession(wid));
  const contents = new Set(partial.history.turns.map((turn) => turn.content));
  assert.ok(partial.history.turns.length > 1500 && partial.history.turns.length < 2200, `${partial.history.turns.length} turns`);
  assert.ok(contents.has(wide.turns[0].content) && contents.has(wide.turns.at(-1).content));
  assert.ok(partial.history.turns.every((turn) => wide.turns.some((w) => w.content === turn.content)));
  assert.ok(oldLogs.some((l) => /read window/.test(l.message)));
  forget(wid);
});

test("29. A load never moves the save base; a save without a live cursor continues the log on disk; every load re-estimates occupancy", () => {
  const env = installRuntime(storageCfg);
  const id = "adopt-log";
  const h = createHistory(id, baseProfile);
  h.turns.push({ role: "user", content: "one", rowSeq: 0 });
  h.nextRow = 1;
  h.occupancy = {
    usedTokens: 900,
    windowTokens: 16_000,
    compactionThresholdTokens: 10_000,
    mode: "compact",
    updatedAt: 1,
    atTurnCount: 1,
    compactionEpoch: 0,
    measured: true,
  };
  runIo(save(h));
  const gen = JSON.parse(historySegments(env, id)[0].split("\n")[0]).gen;

  // Reading the session (as peek and task lookups do) leaves the open history's save base alone.
  const peeked = runIo(loadSession(id));
  assert.equal(peeked.history.occupancy.measured, false, "a measured occupancy described a past request");
  h.turns.push({ role: "assistant", content: "a", rowSeq: 1 });
  h.nextRow = 2;
  runIo(save(h));

  // A save after close (no live cursor) adopts the log on disk and appends: never a new generation over it.
  forget(id);
  h.turns.push({ role: "user", content: "two", rowSeq: 2 });
  h.nextRow = 3;
  runIo(save(h));
  const segs = historySegments(env, id);
  assert.equal(JSON.parse(segs[0].split("\n")[0]).gen, gen);
  assert.deepEqual(decodeTranscript(id, segs).map((turn) => turn.content), ["one", "a", "two"]);

  forget(id);
  const reloaded = runIo(loadSession(id));
  assert.equal(reloaded.history.occupancy.measured, false);
  assert.deepEqual(reloaded.history.turns.map((turn) => turn.content), ["one", "a", "two"]);
  forget(id);
});

test("30. An unreadable segment does not hide later ones, and a rotation never overwrites a segment of the log", () => {
  const env = installRuntime(storageCfg);
  withLogPrimitives(env);
  const id = "holes";
  const base = `/instance/rotterdom/session-${id}`;
  const h = createHistory(id, baseProfile);
  const TURNS = 400;
  for (let i = 0; i < TURNS; i++) {
    h.turns.push({ role: i % 2 ? "assistant" : "user", content: `turn ${i} ${"h".repeat(3000)}`, rowSeq: i });
    h.nextRow = i + 1;
    runIo(save(h));
  }
  forget(id);
  const segs = historySegments(env, id);
  const last = segs.length - 1;
  assert.ok(last >= 4, `${segs.length} segments`);
  const gen = JSON.parse(segs[0].split("\n")[0]).gen;
  // Segment 2's header becomes unreadable; the search must still find the true end of the log.
  const hole = `${base}.t2.jsonl`;
  env.files.set(hole, `{}\n${segs[2].slice(segs[2].indexOf("\n") + 1)}`);
  const holed = env.files.get(hole);
  const loaded = runIo(loadSession(id));
  assert.equal(loaded.history.turns.at(-1).content, `turn ${TURNS - 1} ${"h".repeat(3000)}`);
  assert.equal(loaded.records.at(-1).turn.content, `turn ${TURNS - 1} ${"h".repeat(3000)}`);

  // A torn tail makes the next save rotate; a segment already at the next index is never overwritten.
  env.files.set(`${base}.t${last}.jsonl`, `${segs[last]}{"t":"tur`);
  const tornLoad = runIo(loadSession(id));
  tornLoad.adopt();
  const planted = `${JSON.stringify({ t: "header", v: 4, id, gen, seg: last + 1, tx: TURNS })}\n`;
  env.files.set(`${base}.t${last + 1}.jsonl`, planted);
  tornLoad.history.turns.push({ role: "user", content: "after guard", rowSeq: TURNS });
  tornLoad.history.nextRow = TURNS + 1;
  assert.throws(() => runIo(save(tornLoad.history)), /history log changed on disk/);
  assert.equal(env.files.get(`${base}.t${last + 1}.jsonl`), planted);
  // The next save re-reads the log (finding the planted segment) and continues after it.
  runIo(save(tornLoad.history));
  assert.equal(env.files.get(`${base}.t${last + 1}.jsonl`), planted);
  assert.match(env.files.get(`${base}.t${last + 2}.jsonl`), /after guard/);
  assert.equal(env.files.get(hole), holed, "an unreadable segment is left as it is");
  forget(id);
  assert.equal(runIo(loadSession(id)).history.turns.at(-1).content, "after guard");
  forget(id);
});

test("31. An unusable summary is paid for: its tokens and usage count, and the retry gets only the budgets left", () => {
  const endpoint = storageCfg.endpoints[0];
  const reasoningOnly = {
    choices: [{ message: { content: "", reasoning_content: "Let me think..." }, finish_reason: "length" }],
    usage: { prompt_tokens: 300, completion_tokens: 1024, total_tokens: 1324 },
  };
  const empty = { choices: [{ message: { content: "" }, finish_reason: "stop" }], usage: { prompt_tokens: 120, completion_tokens: 0, total_tokens: 120 } };
  const answers = [];
  const sent = [];
  let env;
  env = installRuntime(storageCfg, {
    fetchHandler: (req) => {
      sent.push({ body: JSON.parse(req.body), timeoutMs: req.timeoutMs });
      env.advance(20_000);
      return { status: 200, body: JSON.stringify(answers.shift()) };
    },
  });
  const groups = groupAtomicTurns([
    { role: "user", content: "goal: parse notes.txt into records" },
    { role: "assistant", content: "Parsed notes.txt; the records live in out.json." },
  ]);
  const args = (maxTokens) => [endpoint, baseProfile, null, undefined, groups, maxTokens, 30_000, 16_000, undefined];

  // The retry is sized from what the first answer left: 1500 - 1324 tokens, and the deadline less the 20 s spent.
  answers.push(reasoningOnly, makeReply("RETRY SUMMARY", { promptTokens: 150, completionTokens: 40 }));
  const retried = runIo(summarizeWithFallback(args(1024), { tokens: 1500, deadline: 10_000 + 45_000 }));
  assert.equal(retried.summary, "RETRY SUMMARY");
  assert.equal(retried.failure, undefined);
  assert.equal(retried.usage.length, 2, "both answers are accounted");
  assert.ok(retried.tokens > 1324, `tokens ${retried.tokens} include the unusable answer`);
  assert.equal(sent[0].body.max_tokens, 1024);
  assert.equal(sent[1].body.max_tokens, 1500 - 1324);
  assert.ok(sent[1].timeoutMs <= 25_000, `retry timeout ${sent[1].timeoutMs}`);

  // Nothing left after the first answer: no retry, an extractive summary, and the spent tokens still count.
  sent.length = 0;
  answers.push(reasoningOnly);
  const spent = runIo(summarizeWithFallback(args(1024), { tokens: 1000, deadline: null }));
  assert.equal(sent.length, 1, "no retry without budget");
  assert.match(spent.summary, /^Extractive summary of 2 earlier turns/);
  assert.match(spent.failure, /no tokens left for a retry/);
  assert.equal(spent.usage.length, 1);
  assert.ok(spent.tokens >= 1324);

  // Both answers unusable: the extractive summary keeps to the request's output limit.
  sent.length = 0;
  answers.push(empty, empty);
  const extracted = runIo(summarizeWithFallback(args(40), { tokens: null, deadline: null }));
  assert.equal(sent.length, 2);
  assert.equal(extracted.usage.length, 2);
  assert.ok(estimateTextTokens(extracted.summary) <= 40, `${estimateTextTokens(extracted.summary)} tokens`);
});

test("32. An extractive summary keeps an earlier model summary whole and fits the new facts into its budget", () => {
  const prior = `Goals: ship the parser.\n${"Decision: keep the streaming reader; it handles 2 GB inputs. ".repeat(90)}\nOpen: wire the CLI.`;
  assert.ok(prior.length > 4000, "longer than the old 4000-character cap");
  const turns = [];
  for (let i = 0; i < 30; i++) {
    turns.push({ role: "user", content: `request ${i}: ${"detail ".repeat(60)}` });
    turns.push({
      role: "assistant",
      content: "",
      toolCalls: [{ id: `c${i}`, name: "edit_file", arguments: JSON.stringify({ path: `src/file${i}.ts`, content: "x" }) }],
    });
    turns.push({ role: "tool", toolCallId: `c${i}`, content: "ok" });
    turns.push({ role: "assistant", content: `finding ${i}: ${"because ".repeat(60)}` });
  }
  const groups = groupAtomicTurns(turns);
  const budget = estimateTextTokens(prior) + 300;
  const summary = extractiveSummary(prior, groups, budget);
  assert.ok(summary.includes(prior), "the earlier summary is never cut in the middle");
  assert.ok(estimateTextTokens(summary) <= budget, `${estimateTextTokens(summary)} > ${budget}`);
  assert.match(summary, /Goals and requests:/);
  const bare = extractiveSummary(undefined, groups, 120);
  assert.ok(estimateTextTokens(bare) <= 120, `${estimateTextTokens(bare)} > 120`);
  assert.match(bare, /^Extractive summary of 120 earlier turns/);
});

test("33. A save waiting for another save of the session gives up by time, not after a fixed number of steps", () => {
  const env = installRuntime(storageCfg);
  withLogPrimitives(env);
  const id = "wait-by-time";
  const h = createHistory(id, baseProfile, [{ role: "user", content: "one", rowSeq: 0 }]);
  h.nextRow = 1;
  runIo(save(h));
  const fs = globalThis.host.io.fs;
  const append = fs.appendFile;
  const exists = fs.fileExists;
  // A save of the session runs while another one writes; each host step of its wait takes `stepMs` of host time.
  // The wait lasts 60 s of host time however many steps that is (the fixture's host recurses per step, so a step
  // count past the old 4096 is not reachable here: the proof is that the count follows the clock).
  const waitSteps = (stepMs, seq) => {
    let waits = 0;
    let armed = true;
    let nested = null;
    fs.fileExists = function* (p) {
      waits++;
      env.advance(stepMs);
      return yield* exists(p);
    };
    fs.appendFile = function* (p, text) {
      if (armed) {
        armed = false;
        waits = 0;
        try {
          runIo(save({ ...h, turns: [...h.turns, { role: "user", content: "nested", rowSeq: 99 }], nextRow: 100 }));
        } catch (error) {
          nested = error;
        }
      }
      return yield* append(p, text);
    };
    try {
      h.turns.push({ role: "user", content: `turn ${seq}`, rowSeq: seq });
      h.nextRow = seq + 1;
      runIo(save(h));
    } finally {
      fs.appendFile = append;
      fs.fileExists = exists;
    }
    assert.match(String(nested?.message), /history persistence busy/);
    return waits;
  };
  const slow = waitSteps(25, 1);
  assert.ok(Math.abs(slow - 60_000 / 25) <= 3, `25 ms steps: gave up after ${slow} steps`);
  const slower = waitSteps(1_000, 2);
  assert.ok(Math.abs(slower - 60) <= 3, `1 s steps: gave up after ${slower} steps`);
  forget(id);
  assert.deepEqual(runIo(loadSession(id)).history.turns.map((t) => t.content), ["one", "turn 1", "turn 2"]);
  forget(id);
});

test("34. A compaction excerpt never splits a surrogate pair (Columbus: its tail began on the low half of 🏆), and no byte count throws", () => {
  const lone = (text) => /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(text);
  // Columbus's cut: the excerpt left out 700 chars and its kept tail began on U+DFC6, the second half of U+1F3C6;
  // its byte count (encodeURIComponent) threw "invalid character" and every turn stopped before its request.
  const head = "stroika town verb (level bar, xp legend, next tiers, recent events), server-side level-up\n".padEnd(300, ".");
  const tail = "\uDFC6 log lines, and GET /api/town serves the event feed — its event region can cons".padEnd(300, ".");
  const text = head + "o".repeat(699) + "\uD83C" + tail;
  assert.equal(text.length - tail.length - head.length, 700);
  assert.throws(() => encodeURIComponent(text.slice(-tail.length)), URIError, "the old tail cut");
  const excerpt = truncateMiddle(text, head.length + tail.length);
  assert.equal(lone(excerpt), false, JSON.stringify(excerpt.slice(300, 340)));
  assert.doesNotThrow(() => encodeURIComponent(excerpt));
  assert.ok(excerpt.startsWith(head) && excerpt.endsWith(tail.slice(1)), "the tail starts after the split pair");
  assert.match(excerpt, /…\[701 chars, 0 lines omitted\]…/);
  // A head cut between the halves of a pair keeps neither half.
  const headCut = truncateMiddle("a".repeat(299) + "🏆" + "b".repeat(700), 600);
  assert.equal(lone(headCut), false);
  assert.ok(headCut.startsWith("a".repeat(299) + "\n…["));

  // Byte counts never throw, not even on a lone surrogate (it counts as the 3 bytes of U+FFFD).
  assert.doesNotThrow(() => estimateTextTokens("a\uDFC6b\uD83C"));
  assert.equal(estimateTextTokens("a\uDFC6b"), estimateTextTokens("a�b"));
  assert.equal(estimateTextTokens("🏆".repeat(3)), Math.ceil(12 / 3));

  // The compaction input itself, at both parities of an emoji-dense tool output and over a range of budgets: no
  // excerpt splits a pair, and building it never throws.
  for (const prefix of ["", "x"]) {
    const groups = groupAtomicTurns([
      { role: "user", content: "ideas?" },
      { role: "assistant", content: "⚔ reading", toolCalls: [{ id: "c1", name: "read_file", arguments: JSON.stringify({ path: "📋.md" }) }] },
      { role: "tool", toolCallId: "c1", content: prefix + "🏆⚔📋🗺".repeat(6000) },
      { role: "assistant", content: prefix + "🗺 done ".repeat(900) },
    ]);
    for (const budget of [400, 1_001, 2_048, 7_777]) {
      let input;
      assert.doesNotThrow(() => {
        input = formatTurnsForSummaryBounded(prefix + "⚔ prior summary 🏆".repeat(300), groups, budget);
      }, `prefix ${JSON.stringify(prefix)} budget ${budget}`);
      assert.equal(lone(input), false, `prefix ${JSON.stringify(prefix)} budget ${budget}`);
      assert.ok(estimateTextTokens(input) <= budget);
    }
  }
});

test("35. Transient model-server failures are classified; only those retry, never a refused repair or a client error", () => {
  const refused = "request failed: error sending request for url (http://127.0.0.1:18084/v1/chat/completions): connection refused";
  assert.equal(transientModelFailure("transport_failed", refused), "connection refused");
  assert.equal(transientModelFailure("transport_failed", "connection reset"), "connection reset");
  assert.equal(transientModelFailure("transport_failed", "request failed: operation timed out"), "timed out");
  assert.equal(transientModelFailure("transport_failed", "request failed: error sending request for url (x)"), "no connection");
  assert.equal(transientModelFailure("body_read_failed", "stream failed: error decoding response body"), "connection lost mid-response");
  assert.equal(transientModelFailure("invalid_sse"), "invalid event stream");
  assert.equal(transientModelFailure("incomplete_response"), "incomplete response");
  assert.equal(transientModelFailure("http_status_unavailable"), "no response status");
  for (const status of [429, 500, 502, 503, 599]) assert.equal(transientModelFailure(`http_${status}`), `HTTP ${status}`);
  for (const status of [400, 401, 403, 404, 413, 422, 600]) assert.equal(transientModelFailure(`http_${status}`), null);
  assert.equal(transientModelFailure("something_else"), null);
  assert.equal(
    modelServerFailureText("http://127.0.0.1:18084/v1", "qwen4-35b-a3b", "connection refused"),
    "Model server unreachable (http://127.0.0.1:18084, qwen4-35b-a3b): connection refused",
  );
  assert.equal(modelServerFailureText("https://api.example.test/v1", "m", "HTTP 503"), "Model server failed (https://api.example.test, m): HTTP 503");
  // A modest bound: a few attempts over about two minutes.
  assert.ok(TRANSIENT_RETRY_DELAYS_MS.length >= 3 && TRANSIENT_RETRY_DELAYS_MS.length <= 5);
  const total = TRANSIENT_RETRY_DELAYS_MS.reduce((a, b) => a + b, 0);
  assert.ok(total >= 60_000 && total <= 180_000, `total backoff ${total} ms`);
});

const RETRY_CONFIG = {
  endpoints: [{ id: "local", baseUrl: "http://127.0.0.1:18084/v1", discoverModels: false, models: [{ id: "qwen4-35b-a3b", contextWindow: 32_000 }] }],
  profiles: [{ ...baseProfile, id: "retry", model: "qwen4-35b-a3b", budgets: { tokens: 100_000, turns: 3, deadlineMs: 600_000 } }],
  defaultProfile: "retry",
};
const REFUSED = { poll: { done: true, chunks: [], error: "request failed: error sending request for url (http://127.0.0.1:18084/v1/chat/completions): connection refused" } };
const stopReasons = (id) => plugin.poll(id).messages.filter((m) => m.systemSubtype === "turn_stop_reason").map((m) => m.content);
const warnings = (id) => plugin.poll(id).messages.filter((m) => m.systemSubtype === "warning").map((m) => m.content);

test("36. A model server that comes back within the bound: the request is retried after its backoff, the tool effect before it runs once, and the turn completes", () => {
  let writes = 0;
  const env = installRuntime(RETRY_CONFIG, {
    streamReplies: [
      makeReply("", { calls: [makeToolCall("w-once", "write_file", { path: "once.txt", content: "x", expected: "" })] }),
      REFUSED,
      { poll: { done: true, status: 503, chunks: ['{"error":"loading model"}'] } },
      makeReply("done"),
    ],
  });
  const origWrite = globalThis.host.writeFileAtomic;
  globalThis.host.writeFileAtomic = (p, s) => {
    if (p === "/project/once.txt") writes++;
    return origWrite(p, s);
  };
  const id = "retry-ok";
  plugin.openSession({ tabId: id, config: { profile: "retry" } });
  plugin.sendMessage(id, "write it");
  for (let i = 0; i < 10; i++) plugin.pump(id);
  assert.equal(env.streamRequests.length, 2, "the tool ran, then the next request failed");
  assert.equal(writes, 1);
  assert.equal(plugin.poll(id).done, false, "the turn stays busy while it waits");
  assert.deepEqual(warnings(id), [
    "Model server unreachable (http://127.0.0.1:18084, qwen4-35b-a3b): connection refused; retrying 1/4 in 5 s",
  ]);
  // No request before the backoff ends (injected clock; nothing sleeps).
  env.advance(TRANSIENT_RETRY_DELAYS_MS[0] - 1);
  for (let i = 0; i < 5; i++) plugin.pump(id);
  assert.equal(env.streamRequests.length, 2);
  env.advance(1);
  plugin.pump(id);
  assert.equal(env.streamRequests.length, 3);
  plugin.pump(id);
  assert.equal(warnings(id).at(-1), "Model server failed (http://127.0.0.1:18084, qwen4-35b-a3b): HTTP 503; retrying 2/4 in 15 s");
  env.advance(TRANSIENT_RETRY_DELAYS_MS[1]);
  const polled = drain(id);
  assert.equal(polled.done, true);
  assert.equal(polled.messages.at(-1).content, "done");
  assert.deepEqual(stopReasons(id), []);
  assert.equal(env.streamRequests.length, 4);
  assert.equal(writes, 1, "the tool effect never replays");
  // The retried request sends the same context (the tool result included); retries do not use up turn rounds.
  assert.deepEqual(env.streamRequests[3].messages, env.streamRequests[1].messages);
  assert.ok(env.streamRequests[3].messages.some((m) => m.role === "tool" && m.tool_call_id === "w-once"));
  assert.deepEqual(plugin.completedUsage(id).map((u) => u.response_id), ["1:1", "1:2"]);
  plugin.closeSession(id);
});

test("37. A model server that stays down: the retries stop at the bound with the precise cause, a later turn starts fresh", () => {
  const n = TRANSIENT_RETRY_DELAYS_MS.length;
  const env = installRuntime(RETRY_CONFIG, { streamReplies: [...Array.from({ length: n + 1 }, () => REFUSED), makeReply("back")] });
  const id = "retry-bound";
  plugin.openSession({ tabId: id, config: { profile: "retry" } });
  plugin.sendMessage(id, "hello");
  for (let i = 0; i <= n; i++) {
    plugin.pump(id);
    plugin.pump(id);
    env.advance(TRANSIENT_RETRY_DELAYS_MS[i] ?? 0);
  }
  assert.equal(plugin.poll(id).done, true);
  assert.equal(env.streamRequests.length, n + 1);
  assert.equal(warnings(id).length, n);
  assert.deepEqual(stopReasons(id), [
    `Model server unreachable (http://127.0.0.1:18084, qwen4-35b-a3b): connection refused; gave up after ${n} automatic retries.`,
  ]);
  plugin.sendMessage(id, "again");
  assert.equal(drain(id).messages.at(-1).content, "back");
  plugin.closeSession(id);
});

test("38. Owner Stop ends a turn waiting to retry at once; a client error and a refused repair are never retried; the deadline bounds the wait", () => {
  let env = installRuntime(RETRY_CONFIG, { streamReplies: [REFUSED] });
  plugin.openSession({ tabId: "retry-stop", config: { profile: "retry" } });
  plugin.sendMessage("retry-stop", "hello");
  plugin.pump("retry-stop");
  plugin.pump("retry-stop");
  assert.equal(warnings("retry-stop").length, 1);
  assert.deepEqual(plugin.cancelTurn("retry-stop"), { cancelled: true });
  assert.equal(plugin.poll("retry-stop").done, true);
  assert.deepEqual(stopReasons("retry-stop"), ["Turn cancelled by owner."]);
  env.advance(TRANSIENT_RETRY_DELAYS_MS[0]);
  plugin.pump("retry-stop");
  assert.equal(env.streamRequests.length, 1, "no retry after Stop");
  plugin.closeSession("retry-stop");

  env = installRuntime(RETRY_CONFIG, { streamReplies: [{ poll: { done: true, status: 400, chunks: ['{"error":"bad request"}'] } }] });
  plugin.openSession({ tabId: "retry-400", config: { profile: "retry" } });
  plugin.sendMessage("retry-400", "hello");
  drain("retry-400");
  assert.equal(env.streamRequests.length, 1);
  assert.deepEqual(stopReasons("retry-400"), ["Response interrupted"]);
  plugin.closeSession("retry-400");

  const parseError = JSON.stringify({ error: { code: 500, message: "[json.exception.parse_error.101] parse error: invalid string", type: "server_error" } });
  env = installRuntime(RETRY_CONFIG, {
    streamReplies: [{ poll: { done: true, status: 500, chunks: [parseError] } }, { poll: { done: true, status: 500, chunks: [parseError] } }],
  });
  plugin.openSession({ tabId: "retry-repair", config: { profile: "retry" } });
  plugin.sendMessage("retry-repair", "hello");
  drain("retry-repair");
  assert.equal(env.streamRequests.length, 2, "only the one repaired retry");
  assert.match(stopReasons("retry-repair")[0], /even after one retry with its text repaired/);
  plugin.closeSession("retry-repair");

  const short = { ...RETRY_CONFIG, profiles: [{ ...RETRY_CONFIG.profiles[0], budgets: { tokens: 100_000, turns: 3, deadlineMs: 4_000 } }] };
  env = installRuntime(short, { streamReplies: [REFUSED] });
  plugin.openSession({ tabId: "retry-deadline", config: { profile: "retry" } });
  plugin.sendMessage("retry-deadline", "hello");
  drain("retry-deadline");
  assert.equal(env.streamRequests.length, 1);
  assert.deepEqual(warnings("retry-deadline"), []);
  assert.deepEqual(stopReasons("retry-deadline"), ["Model server unreachable (http://127.0.0.1:18084, qwen4-35b-a3b): connection refused."]);
  plugin.closeSession("retry-deadline");
});

test("39. Windows shell commands start with the hidden Start-Process prelude and keep the user command unchanged after it", () => {
  const command = "$srv = Start-Process -FilePath node -ArgumentList 'public/backend/server.mjs' -RedirectStandardOutput r79q.out -PassThru; exit 0";
  const config = {
    endpoints: [{ id: "local", baseUrl: "http://127.0.0.1:1234/v1", discoverModels: false, models: ["m-win"] }],
    profiles: [{ ...baseProfile, id: "win", model: "m-win", allow: [...baseProfile.allow, "shell"] }],
    defaultProfile: "win",
  };
  for (const platform of ["windows", "linux"]) {
    installRuntime(config, { streamReplies: [makeReply("", { calls: [makeToolCall(`sh-${platform}`, "shell", { command })] }), makeReply("ok")] });
    const starts = [];
    globalThis.host.platform = () => platform;
    globalThis.host.exec.start = (opts) => {
      starts.push(opts);
      return { jobId: "exec-1" };
    };
    const tab = `prelude-${platform}`;
    plugin.openSession({ tabId: tab, config: { profile: "win" } });
    plugin.sendMessage(tab, "start the server");
    drain(tab);
    assert.equal(starts.length, 1);
    if (platform === "windows") {
      assert.equal(starts[0].bin, "powershell");
      assert.deepEqual(starts[0].args.slice(0, 3), ["-NoProfile", "-NonInteractive", "-Command"]);
      const composed = starts[0].args[3];
      assert.ok(composed.startsWith(WINDOWS_HIDDEN_START_PROCESS), "the prelude comes first");
      assert.match(WINDOWS_HIDDEN_START_PROCESS, /-WindowStyle Hidden/);
      assert.match(WINDOWS_HIDDEN_START_PROCESS, /\^-\(nnw\|no\\w\*\|wi\\w\*\)/, "an explicit -NoNewWindow or -WindowStyle is left alone");
      assert.equal(composed, `${WINDOWS_HIDDEN_START_PROCESS}Set-Location -LiteralPath '/project'; if (!$?) { exit 1 }; ${command}`);
    } else {
      assert.equal(starts[0].bin, "sh");
      assert.equal(starts[0].args[1].includes("Start-Process {"), false, "POSIX shells get no prelude");
      assert.equal(starts[0].args[1], `cd '/project' && ${command}`);
    }
    plugin.closeSession(tab);
  }
});

test("40. Operational context extraction prefers meta.n_ctx, rejects n_ctx_train fallback, and aligns listModels/sessionInfo/compaction", () => {
  // Operational fields vs training-only n_ctx_train.
  assert.equal(extractContextWindow({ meta: { n_ctx: 87_552, n_ctx_train: 1_048_576 } }), 87_552);
  assert.equal(extractContextWindow({ meta: { n_ctx_train: 1_048_576 } }), null);
  assert.equal(extractContextWindow({ meta: { n_ctx: 0, n_ctx_train: 1_048_576 } }), null);
  assert.equal(extractContextWindow({ meta: { n_ctx: -4096, n_ctx_train: 1_048_576 } }), null);
  assert.equal(extractContextWindow({ meta: { n_ctx: "87552", n_ctx_train: 1_048_576 } }), null);
  assert.equal(extractContextWindow({ meta: { n_ctx: 87_552 }, context_length: 262_144 }), 87_552);
  assert.equal(extractContextWindow({ n_ctx: 65_536, meta: { n_ctx_train: 1_048_576 } }), 65_536);
  assert.equal(extractContextWindow({ context_length: 32_768 }), 32_768);
  assert.equal(extractContextWindow({ max_context_length: 16_384 }), 16_384);
  assert.equal(extractContextWindow({ max_model_len: 131_072 }), 131_072);

  // Configured 262144 vs live llama-server meta.n_ctx 87552 (with n_ctx_train 1048576): effective 87552 everywhere.
  const config = {
    endpoints: [
      {
        id: "local",
        baseUrl: "http://127.0.0.1:18084/v1",
        models: [
          { id: "qwen4-35b-a3b", contextWindow: 262_144 },
          { id: "train-only-configured", contextWindow: 262_144 },
          "train-only-unconfigured",
        ],
      },
    ],
    profiles: [
      { ...baseProfile, id: "qwen", model: "qwen4-35b-a3b" },
      { ...baseProfile, id: "train-cfg", model: "train-only-configured" },
      { ...baseProfile, id: "train-bare", model: "train-only-unconfigured" },
    ],
    defaultProfile: "qwen",
  };
  const env = installRuntime(config, {
    fetchHandler: (req) => {
      if (req.url.endsWith("/models")) {
        return {
          status: 200,
          body: JSON.stringify({
            data: [
              { id: "qwen4-35b-a3b", meta: { n_ctx: 87_552, n_ctx_train: 1_048_576 } },
              { id: "train-only-configured", meta: { n_ctx_train: 1_048_576 } },
              { id: "train-only-unconfigured", meta: { n_ctx_train: 1_048_576 } },
            ],
          }),
        };
      }
      return { status: 404, body: "{}" };
    },
  });

  const listed = plugin.listModels();
  assert.equal(env.fetchRequests.filter((r) => r.url.endsWith("/models")).length, 1);
  assert.match(listed.find((m) => m.id === "qwen4-35b-a3b").description, /\b87552 ctx\b/);
  assert.match(listed.find((m) => m.id === "train-only-configured").description, /\b262144 ctx\b/);
  assert.equal(/ctx/.test(listed.find((m) => m.id === "train-only-unconfigured").description), false);

  plugin.openSession({ tabId: "s-qwen", config: { profile: "qwen" } });
  assert.equal(plugin.sessionInfo("s-qwen").context.window_tokens, 87_552);
  plugin.openSession({ tabId: "s-train-cfg", config: { profile: "train-cfg" } });
  assert.equal(plugin.sessionInfo("s-train-cfg").context.window_tokens, 262_144);
  plugin.openSession({ tabId: "s-train-bare", config: { profile: "train-bare" } });
  assert.equal(plugin.sessionInfo("s-train-bare").context, undefined);
  // All three sessions reused the cached discovery (zero extra /models fetches).
  assert.equal(env.fetchRequests.filter((r) => r.url.endsWith("/models")).length, 1);
  plugin.closeSession("s-qwen");
  plugin.closeSession("s-train-cfg");
  plugin.closeSession("s-train-bare");
});

test("41. Cap semantics: lower declared/profile caps clamp down, and higher profile windowTokens never bypasses smaller live server window", () => {
  const endpoint = {
    id: "local",
    baseUrl: "http://127.0.0.1:18084/v1",
    models: [
      { id: "qwen-262k", contextWindow: 262_144 },
      { id: "qwen-64k", contextWindow: 65_536 },
      { id: "qwen-null", contextWindow: null },
      "qwen-bare",
    ],
  };

  // Pure cap math.
  assert.equal(resolveContextWindow({ ...baseProfile, model: "qwen-262k" }, endpoint, 87_552), 87_552);
  assert.equal(resolveContextWindow({ ...baseProfile, model: "qwen-64k" }, endpoint, 87_552), 65_536);
  assert.equal(
    resolveContextWindow({ ...baseProfile, model: "qwen-262k", context: { mode: "compact", windowTokens: 65_536 } }, endpoint, 87_552),
    65_536,
  );
  assert.equal(
    resolveContextWindow({ ...baseProfile, model: "qwen-262k", context: { mode: "compact", windowTokens: 262_144 } }, endpoint, 87_552),
    87_552,
  );
  assert.equal(
    resolveContextWindow({ ...baseProfile, model: "qwen-null", context: { mode: "compact", windowTokens: 262_144 } }, endpoint, 87_552),
    87_552,
  );
  assert.equal(resolveContextWindow({ ...baseProfile, model: "qwen-null" }, endpoint, 87_552), null);

  // End-to-end session agreement for profile caps above and below live server capacity.
  const config = {
    endpoints: [endpoint],
    profiles: [
      { ...baseProfile, id: "p-high", model: "qwen-262k", context: { mode: "compact", windowTokens: 262_144 } },
      { ...baseProfile, id: "p-low", model: "qwen-262k", context: { mode: "compact", windowTokens: 65_536 } },
      { ...baseProfile, id: "p-decl-low", model: "qwen-64k" },
      { ...baseProfile, id: "p-null-high", model: "qwen-null", context: { mode: "compact", windowTokens: 262_144 } },
    ],
    defaultProfile: "p-high",
  };
  installRuntime(config, {
    fetchHandler: (req) => {
      if (req.url.endsWith("/models")) {
        return {
          status: 200,
          body: JSON.stringify({
            data: [
              { id: "qwen-262k", meta: { n_ctx: 87_552, n_ctx_train: 1_048_576 } },
              { id: "qwen-64k", meta: { n_ctx: 87_552 } },
              { id: "qwen-null", meta: { n_ctx: 87_552 } },
              { id: "qwen-bare", meta: { n_ctx: 87_552 } },
            ],
          }),
        };
      }
      return { status: 404, body: "{}" };
    },
  });

  const models = plugin.listModels();
  assert.match(models.find((m) => m.id === "qwen-64k").description, /\b65536 ctx\b/);
  assert.match(models.find((m) => m.id === "qwen-262k").description, /\b87552 ctx\b/);
  assert.equal(/ctx/.test(models.find((m) => m.id === "qwen-null").description), false);

  plugin.openSession({ tabId: "cap-high", config: { profile: "p-high" } });
  assert.equal(plugin.sessionInfo("cap-high").context.window_tokens, 87_552, "profile 262144 cannot bypass smaller server window 87552");
  plugin.openSession({ tabId: "cap-low", config: { profile: "p-low" } });
  assert.equal(plugin.sessionInfo("cap-low").context.window_tokens, 65_536, "lower profile cap 65536 clamps below 87552");
  plugin.openSession({ tabId: "cap-decl-low", config: { profile: "p-decl-low" } });
  assert.equal(plugin.sessionInfo("cap-decl-low").context.window_tokens, 65_536, "lower declared cap 65536 clamps below 87552");
  plugin.openSession({ tabId: "cap-null-high", config: { profile: "p-null-high" } });
  assert.equal(plugin.sessionInfo("cap-null-high").context.window_tokens, 87_552, "explicit profile cap on null-declared model still respects smaller server window");

  for (const id of ["cap-high", "cap-low", "cap-decl-low", "cap-null-high"]) plugin.closeSession(id);
});

test("42. Endpoint cache isolation, exact model matching, rotterdom: aliases, and setModel switching", () => {
  const epA = {
    id: "ep_a",
    baseUrl: "http://127.0.0.1:18084/v1",
    models: [{ id: "qwen4-35b-a3b", contextWindow: 262_144 }],
  };
  const epB = {
    id: "ep_b",
    baseUrl: "http://127.0.0.1:18085/v1",
    models: [
      { id: "qwen4-35b-a3b", contextWindow: 262_144 },
      { id: "qwen4-exact", contextWindow: 262_144 },
    ],
  };
  const config = {
    endpoints: [epA, epB],
    profiles: [{ ...baseProfile, id: "multi", endpoint: "ep_a", model: "qwen4-35b-a3b" }],
    defaultProfile: "multi",
  };
  const env = installRuntime(config, {
    streamReplies: [makeReply("ok", { promptTokens: 500, completionTokens: 20 })],
    fetchHandler: (req) => {
      if (req.url === "http://127.0.0.1:18084/v1/models") {
        return {
          status: 200,
          body: JSON.stringify({ data: [{ id: "qwen4-35b-a3b", meta: { n_ctx: 87_552 } }] }),
        };
      }
      if (req.url === "http://127.0.0.1:18085/v1/models") {
        return {
          status: 200,
          body: JSON.stringify({
            data: [
              { id: "qwen4-35b-a3b", meta: { n_ctx: 262_144 } },
              // Prefix-similar ID must never fuzzy-match "qwen4-exact".
              { id: "qwen4-exact-mini", meta: { n_ctx: 4_096 } },
            ],
          }),
        };
      }
      return { status: 404, body: "{}" };
    },
  });

  const listed = plugin.listModels();
  assert.match(listed.find((m) => m.id === "ep_a/qwen4-35b-a3b").description, /\b87552 ctx\b/);
  assert.match(listed.find((m) => m.id === "ep_b/qwen4-35b-a3b").description, /\b262144 ctx\b/);
  assert.match(listed.find((m) => m.id === "qwen4-exact").description, /\b262144 ctx\b/, "prefix-similar ID must not match");

  // Same endpoint ID with a different baseUrl must never inherit ep_a's cached window.
  assert.equal(
    cachedDiscoveredContextWindow({ ...epA, baseUrl: "http://127.0.0.1:19999/v1" }, "qwen4-35b-a3b"),
    undefined,
  );
  assert.equal(cachedDiscoveredContextWindow(epA, "qwen4-35b-a3b", [epA, epB]), 87_552);
  assert.equal(cachedDiscoveredContextWindow(epB, "qwen4-35b-a3b", [epA, epB]), 262_144);
  assert.equal(cachedDiscoveredContextWindow(epB, "qwen4-exact", [epA, epB]), null);

  // Open via rotterdom: alias, complete one turn to populate occupancy, then switch via setModel.
  plugin.openSession({ tabId: "ep-switch", model: "rotterdom:ep_a/qwen4-35b-a3b", config: { profile: "multi" } });
  assert.equal(plugin.sessionInfo("ep-switch").model, "ep_a/qwen4-35b-a3b");
  assert.equal(plugin.sessionInfo("ep-switch").context.window_tokens, 87_552);
  plugin.sendMessage("ep-switch", "hi");
  drain("ep-switch");
  assert.equal(readHistory(env, "ep-switch").occupancy.windowTokens, 87_552);

  plugin.setModel("ep-switch", "ep_b/qwen4-35b-a3b");
  assert.equal(plugin.sessionInfo("ep-switch").model, "ep_b/qwen4-35b-a3b");
  assert.equal(plugin.sessionInfo("ep-switch").context.window_tokens, 262_144);
  assert.equal(readHistory(env, "ep-switch").occupancy.windowTokens, 262_144);

  plugin.setModel("ep-switch", "rotterdom:ep_a/qwen4-35b-a3b");
  assert.equal(plugin.sessionInfo("ep-switch").model, "ep_a/qwen4-35b-a3b");
  assert.equal(plugin.sessionInfo("ep-switch").context.window_tokens, 87_552);
  assert.equal(readHistory(env, "ep-switch").occupancy.windowTokens, 87_552);

  plugin.setModel("ep-switch", "qwen4-exact");
  assert.equal(plugin.sessionInfo("ep-switch").context.window_tokens, 262_144);
  plugin.closeSession("ep-switch");
});

test("43. Offline fallback without caching errors, discoverModels: false skips all probes and caches, explicit null preserved", () => {
  let serverReply = { status: 500, body: "server booting" };
  const config = {
    endpoints: [
      {
        id: "live",
        baseUrl: "http://127.0.0.1:18084/v1",
        models: [
          { id: "qwen4-35b-a3b", contextWindow: 262_144 },
          { id: "explicit-null", contextWindow: null },
        ],
      },
      {
        id: "disabled",
        baseUrl: "http://127.0.0.1:18084/v1",
        discoverModels: false,
        models: [
          { id: "qwen4-35b-a3b", contextWindow: 262_144 },
          { id: "bare-disabled" },
        ],
      },
    ],
    profiles: [
      { ...baseProfile, id: "live-p", endpoint: "live", model: "qwen4-35b-a3b" },
      { ...baseProfile, id: "disabled-p", endpoint: "disabled", model: "qwen4-35b-a3b" },
      { ...baseProfile, id: "null-p", endpoint: "live", model: "explicit-null" },
    ],
    defaultProfile: "live-p",
  };

  const env = installRuntime(config, {
    streamReplies: [makeReply("ok")],
    fetchHandler: (req) => {
      if (req.url.endsWith("/models")) return serverReply;
      return { status: 404, body: "{}" };
    },
  });

  // 1. Offline (500): falls back to configured 262144 and never caches the failure.
  plugin.openSession({ tabId: "offline-s", config: { profile: "live-p" } });
  assert.equal(plugin.sessionInfo("offline-s").context.window_tokens, 262_144);
  const probesAfterOffline = env.fetchRequests.filter((r) => r.url.endsWith("/models")).length;
  assert.equal(probesAfterOffline, 1);
  plugin.closeSession("offline-s");

  // 2. Server recovers immediately (same clock!) -> next open probes again and gets 87552.
  serverReply = {
    status: 200,
    body: JSON.stringify({
      data: [
        { id: "qwen4-35b-a3b", meta: { n_ctx: 87_552 } },
        { id: "explicit-null", meta: { n_ctx: 87_552 } },
      ],
    }),
  };
  plugin.openSession({ tabId: "recovered-s", config: { profile: "live-p" } });
  assert.equal(plugin.sessionInfo("recovered-s").context.window_tokens, 87_552);
  assert.equal(env.fetchRequests.filter((r) => r.url.endsWith("/models")).length, 2);
  plugin.closeSession("recovered-s");

  // 3. Explicit contextWindow: null stays null even when live discovery reports 87552.
  plugin.openSession({ tabId: "null-s", config: { profile: "null-p" } });
  assert.equal(plugin.sessionInfo("null-s").context, undefined);
  plugin.closeSession("null-s");

  // 4. discoverModels: false makes ZERO /models fetches and never borrows cached windows even with same baseUrl.
  const probesBeforeDisabled = env.fetchRequests.filter((r) => r.url.endsWith("/models")).length;
  plugin.openSession({ tabId: "disabled-s", config: { profile: "disabled-p" } });
  assert.equal(plugin.sessionInfo("disabled-s").context.window_tokens, 262_144);
  plugin.sendMessage("disabled-s", "hello");
  drain("disabled-s");
  env.advance(CATALOG_CACHE_TTL_MS + 1000);
  plugin.compactSession("disabled-s");
  assert.equal(plugin.sessionInfo("disabled-s").context.window_tokens, 262_144);
  assert.equal(
    env.fetchRequests.filter((r) => r.url.endsWith("/models")).length,
    probesBeforeDisabled,
    "discoverModels: false must trigger zero /models probes",
  );
  assert.equal(
    resolveContextWindow({ ...baseProfile, model: "qwen4-35b-a3b" }, config.endpoints[1], 87_552),
    262_144,
    "resolveContextWindow ignores discovered window when discoverModels is false",
  );
  plugin.closeSession("disabled-s");
});

test("44. Refresh on resume and after TTL expiry (shrink 262144->87552 and expand 87552->262144, zero extra probes within TTL)", () => {
  let liveCtx = 262_144;
  const config = {
    endpoints: [
      {
        id: "local",
        baseUrl: "http://127.0.0.1:18084/v1",
        models: [{ id: "qwen4-35b-a3b", contextWindow: 262_144 }],
      },
    ],
    profiles: [{ ...baseProfile, id: "qwen", model: "qwen4-35b-a3b" }],
    defaultProfile: "qwen",
  };
  const env = installRuntime(config, {
    streamReplies: [
      makeReply("turn 1", { promptTokens: 4_000, completionTokens: 20 }),
      makeReply("turn 2", { promptTokens: 4_100, completionTokens: 20 }),
      makeReply("turn 3", { promptTokens: 4_200, completionTokens: 20 }),
      makeReply("turn 4", { promptTokens: 4_300, completionTokens: 20 }),
    ],
    fetchHandler: (req) => {
      if (req.url.endsWith("/models")) {
        return {
          status: 200,
          body: JSON.stringify({ data: [{ id: "qwen4-35b-a3b", meta: { n_ctx: liveCtx, n_ctx_train: 1_048_576 } }] }),
        };
      }
      return { status: 404, body: "{}" };
    },
  });
  const modelProbes = () => env.fetchRequests.filter((r) => r.url.endsWith("/models")).length;

  // Startup at 262144.
  plugin.openSession({ tabId: "ttl-s", config: { profile: "qwen" } });
  assert.equal(plugin.sessionInfo("ttl-s").context.window_tokens, 262_144);
  assert.equal(modelProbes(), 1);
  plugin.sendMessage("ttl-s", "one");
  drain("ttl-s");
  assert.equal(modelProbes(), 1, "zero extra /models probes within TTL");
  assert.equal(readHistory(env, "ttl-s").occupancy.windowTokens, 262_144);

  // Within TTL: another turn triggers zero extra /models probes.
  env.advance(CATALOG_CACHE_TTL_MS - 1_000);
  plugin.sendMessage("ttl-s", "two");
  drain("ttl-s");
  assert.equal(modelProbes(), 1, "still within TTL: zero extra /models probes");

  // Server shrinks to 87552 and TTL expires: next turn probes once and updates occupancy + sessionInfo.
  liveCtx = 87_552;
  env.advance(2_000);
  plugin.sendMessage("ttl-s", "three");
  drain("ttl-s");
  assert.equal(modelProbes(), 2, "exactly one /models probe after TTL expiry");
  assert.equal(plugin.sessionInfo("ttl-s").context.window_tokens, 87_552);
  assert.equal(readHistory(env, "ttl-s").occupancy.windowTokens, 87_552);

  // Server expands back to 262144 and TTL expires; listModels refreshes cache first -> sessionInfo reflects
  // 262144 synchronously, and next turn adopts 262144 with zero duplicate /models probe.
  liveCtx = 262_144;
  env.advance(CATALOG_CACHE_TTL_MS + 1_000);
  const listed = plugin.listModels();
  assert.match(listed.find((m) => m.id === "qwen4-35b-a3b").description, /\b262144 ctx\b/);
  assert.equal(modelProbes(), 3);
  assert.equal(plugin.sessionInfo("ttl-s").context.window_tokens, 262_144, "synchronous info() sees fresh listModels cache");
  plugin.sendMessage("ttl-s", "four");
  drain("ttl-s");
  assert.equal(modelProbes(), 3, "next turn reuses fresh listModels cache without duplicate probe");
  assert.equal(readHistory(env, "ttl-s").occupancy.windowTokens, 262_144);
  plugin.closeSession("ttl-s");

  // Resume persisted session (stored at 262144) after server shrinks to 87552.
  liveCtx = 87_552;
  env.advance(CATALOG_CACHE_TTL_MS + 1_000);
  plugin.openSession({ tabId: "ttl-s", config: { profile: "qwen" } });
  assert.equal(plugin.sessionInfo("ttl-s").context.window_tokens, 87_552, "resume updates sessionInfo immediately");
  assert.equal(readHistory(env, "ttl-s").occupancy.windowTokens, 87_552, "resume updates persisted occupancy");
  plugin.closeSession("ttl-s");
});

test("45. Pre-send compaction triggers automatically after TTL drop (89022 > 87552) and upstream context-overflow rejection is safe and non-retrying", () => {
  // Part A: 89022 measured tokens at 262144 -> TTL expires & server drops to 87552 -> pre-send compaction runs automatically.
  let liveCtx = 262_144;
  const config = {
    endpoints: [
      {
        id: "local",
        baseUrl: "http://127.0.0.1:18084/v1",
        models: [{ id: "qwen4-35b-a3b", contextWindow: 262_144 }],
      },
    ],
    profiles: [
      {
        ...baseProfile,
        id: "qwen",
        model: "qwen4-35b-a3b",
        context: { mode: "compact", compactThreshold: 0.8, keepRecentTurns: 2 },
      },
    ],
    defaultProfile: "qwen",
  };

  let compactionCalls = 0;
  const env = installRuntime(config, {
    streamReplies: [
      makeReply("turn 7 reply at 262k", { promptTokens: 89_022, completionTokens: 25 }),
      makeReply("after compaction reply", { promptTokens: 4_500, completionTokens: 25 }),
    ],
    fetchHandler: (req) => {
      if (req.url.endsWith("/models")) {
        return {
          status: 200,
          body: JSON.stringify({ data: [{ id: "qwen4-35b-a3b", meta: { n_ctx: liveCtx, n_ctx_train: 1_048_576 } }] }),
        };
      }
      if (req.url.endsWith("/chat/completions")) {
        compactionCalls++;
        return {
          status: 200,
          body: JSON.stringify(makeReply("Compacted summary of earlier work.", { promptTokens: 800, completionTokens: 40 })),
        };
      }
      return { status: 404, body: "{}" };
    },
  });

  // Seed prior completed turns, then run a live turn at 262144 whose server usage reports 89022 prompt tokens
  // (well below 262144's compaction threshold, so no compaction runs yet).
  const seededTurns = [];
  for (let i = 0; i < 6; i++) {
    seededTurns.push({ role: "user", content: `task ${i}: ${"context detail ".repeat(80)}`, rowSeq: i * 2 });
    seededTurns.push({ role: "assistant", content: `result ${i}: ${"analysis output ".repeat(80)}`, rowSeq: i * 2 + 1 });
  }
  const seeded = createHistory("compact-drop", config.profiles[0], seededTurns, 6);
  seeded.nextRow = 12;
  writeHistory(env, seeded);

  plugin.openSession({ tabId: "compact-drop", config: { profile: "qwen" } });
  assert.equal(plugin.sessionInfo("compact-drop").context.window_tokens, 262_144);
  plugin.sendMessage("compact-drop", "work before server slot change");
  drain("compact-drop");
  assert.equal(compactionCalls, 0, "no compaction at 89022 / 262144");
  assert.equal(plugin.sessionInfo("compact-drop").context.used_tokens, 89_022);
  assert.equal(plugin.sessionInfo("compact-drop").context.window_tokens, 262_144);

  // Server drops to 87552 and TTL expires -> next turn refreshes to 87552 and compacts automatically before sending.
  liveCtx = 87_552;
  env.advance(CATALOG_CACHE_TTL_MS + 1_000);
  plugin.sendMessage("compact-drop", "continue after server slot change");
  const polled = drain("compact-drop");
  assert.equal(polled.done, true);
  assert.equal(compactionCalls, 1, "pre-send compaction triggered automatically after TTL drop to 87552");
  assert.equal(env.streamRequests.length, 2);
  assert.ok(
    env.streamRequests[1].messages.some((m) => typeof m.content === "string" && m.content.includes("Compacted summary of earlier work.")),
    "outbound request carries compacted summary and fits within 87552",
  );
  assert.equal(plugin.sessionInfo("compact-drop").context.window_tokens, 87_552);
  assert.ok(plugin.sessionInfo("compact-drop").context.used_tokens < 87_552);
  plugin.closeSession("compact-drop");

  // Part B: Safe upstream context-overflow rejection classifier & non-retrying harness/agent handling.
  const secretSnippet = "TOP_SECRET_USER_PROMPT_TOKEN_XYZ_999";
  const overflowBody = JSON.stringify({
    error: {
      code: 400,
      message: `request (89022 tokens) exceeds the available context size (87552 tokens), snippet=${secretSnippet}`,
      type: "exceed_context_size_error",
      n_prompt_tokens: 89_022,
      n_ctx: 87_552,
    },
  });
  const parsedOverflow = contextOverflowRejection(400, overflowBody);
  assert.deepEqual(parsedOverflow, { status: 400, promptTokens: 89_022, contextTokens: 87_552 });
  assert.equal(
    formatContextOverflowReason(parsedOverflow),
    "Model server refused the request: prompt exceeds the server context limit (89022 > 87552 tokens, HTTP 400).",
  );
  assert.equal(formatContextOverflowReason(parsedOverflow).includes(secretSnippet), false);
  // Generic HTTP 400 stays null (still produces "Response interrupted").
  assert.equal(contextOverflowRejection(400, '{"error":"bad request"}'), null);
  // HTTP 413/422 without counts produces safe fixed message without counts.
  const parsed413 = contextOverflowRejection(413, `{"error":{"code":"context_length_exceeded","message":"prompt is too long: ${secretSnippet}"}}`);
  assert.deepEqual(parsed413, { status: 413 });
  assert.equal(
    formatContextOverflowReason(parsed413),
    "Model server refused the request: prompt exceeds the server context limit (HTTP 413).",
  );

  const logged = [];
  const overflowEnv = installRuntime(
    {
      endpoints: [
        {
          id: "local",
          baseUrl: "http://127.0.0.1:18084/v1",
          discoverModels: false,
          models: [{ id: "qwen4-35b-a3b", contextWindow: 262_144 }],
        },
      ],
      profiles: [{ ...baseProfile, id: "overflow", model: "qwen4-35b-a3b" }],
      defaultProfile: "overflow",
    },
    {
      streamReplies: [{ poll: { done: true, status: 400, chunks: [overflowBody] } }],
    },
  );
  globalThis.host.log = (_level, msg) => logged.push(String(msg));
  plugin.openSession({ tabId: "overflow-s", config: { profile: "overflow" } });
  plugin.sendMessage("overflow-s", "send huge prompt");
  drain("overflow-s");
  assert.equal(overflowEnv.streamRequests.length, 1, "context overflow rejection must never retry");
  assert.deepEqual(warnings("overflow-s"), []);
  assert.deepEqual(stopReasons("overflow-s"), [
    "Model server refused the request: prompt exceeds the server context limit (89022 > 87552 tokens, HTTP 400).",
  ]);
  assert.equal(stopReasons("overflow-s")[0].includes(secretSnippet), false, "stop reason must never leak raw upstream body");
  assert.equal(logged.some((line) => line.includes(secretSnippet)), false, "logs must never leak raw upstream body");
  plugin.closeSession("overflow-s");

  // Blueprint runAgentTask also preserves the safe fixed reason without leaking raw body text.
  globalThis.host.fetchStart = () => JSON.stringify({ jobId: "bp-overflow-1" });
  globalThis.host.awaitJob = (_job, then) => then({ status: 400, body: overflowBody });
  const taskResult = plugin.runAgentTask({
    runId: "overflow_task_1",
    profile: "overflow",
    task: "summarize",
    input: "",
    maxTokens: 10_000,
    maxTurns: 3,
    timeoutMs: 10_000,
  });
  assert.equal(taskResult.status, "failed");
  assert.match(
    taskResult.error,
    /Model server refused the request: prompt exceeds the server context limit \(89022 > 87552 tokens, HTTP 400\)\./,
  );
  assert.equal(taskResult.error.includes(secretSnippet), false);
});
