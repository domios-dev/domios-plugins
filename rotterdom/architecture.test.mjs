import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { defineProviderIo } from "@codeterm/plugin-sdk";

const require = createRequire(import.meta.url);
const { installTestHostIo, attachHostIo } = require("../scripts/host-io-fixture.cjs");
installTestHostIo();

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const decisionFixtures = JSON.parse(
  fs.readFileSync(path.join(__dirname, "fixtures/decision/shared.json"), "utf8"),
);

import {
  assertChatCapableEndpoint,
  buildSystemOneRequestBody,
  jevDecisionAdapter,
  openaiChatAdapter,
  resolveProviderAdapter,
} from "./src/providers/index.ts";
import {
  assertModelChatCapable,
  clearCatalogCache,
  isDecisionOnlyModel,
  listCatalog,
  listDecisionModels,
  listPluginModels,
  projectPluginModel,
} from "./src/catalog.ts";
import { decodeHistoryLog } from "./src/history.ts";
import decisionModel, { resetSelectedDecisionModel } from "./src/decision.ts";
import {
  buildExternalPluginArgs,
  bundledHarnessBase,
  bundledProfileDefinitions,
  parseExternalToolRef,
  resolveEffectiveTools,
  resolvePromptMode,
  validateSessionIdentity,
  validateSpecialization,
} from "./src/specializations.ts";
import { handleProfileCommand } from "./src/profileCommands.ts";
import { TOOL_SPECS, openAiTools } from "./src/toolspec.ts";
import plugin from "./src/plugin.ts";
import { createHash } from "node:crypto";

function installHost(config, overrides = {}) {
  const files = new Map();
  const fetches = [];
  let clock = 1000;
  const hostObj = {
    manifestJson: () => JSON.stringify({ id: "rotterdom" }),
    settingsJson: () => JSON.stringify(config),
    unixNowMs: () => clock,
    platform: () => "linux",
    secretGet: () => null,
    log: () => {},
    projectWriteAllowed: () => true,
    dataDir: () => "/instance",
    fileExists: (p) => files.has(p),
    readFile: (p) => files.get(p) ?? null,
    writeFileAtomic: (p, text) => {
      files.set(p, text);
      return true;
    },
    makeDirs: () => true,
    lockFile: (p) => `lock:${p}`,
    unlockFile: () => true,
    fetch: {
      async: (opts, then) => {
        fetches.push(opts);
        return then({ status: 500, body: "unmocked fetch" });
      },
    },
    ...overrides,
  };
  globalThis.host = attachHostIo(hostObj);
  return {
    host: globalThis.host,
    files,
    fetches,
    advance: (ms) => {
      clock += ms;
    },
  };
}

function wrapIo(fns) {
  return defineProviderIo(fns, () => globalThis.host.io);
}

test("provider registry resolves openai_chat and decision_only adapters and fails closed on mismatches", () => {
  assert.equal(resolveProviderAdapter({ id: "local", baseUrl: "http://127.0.0.1:1234/v1", models: [] }), openaiChatAdapter);
  assert.equal(
    resolveProviderAdapter({ id: "jev", baseUrl: "https://api.typesafe.ai/v1/systemone", kind: "decision_only", adapter: "jev", models: ["jev-latest"] }),
    jevDecisionAdapter,
  );
  assert.equal(
    resolveProviderAdapter({ id: "s1", baseUrl: "https://api.typesafe.ai/v1/systemone", kind: "decision_only", adapter: "typesafe_system_one", models: ["jev-latest"] }),
    jevDecisionAdapter,
  );
  assert.throws(() => resolveProviderAdapter({ id: "bad", baseUrl: "http://localhost:1", kind: "unknown", models: [] }), /unsupported provider kind/);
  assert.throws(() => resolveProviderAdapter({ id: "bad", baseUrl: "http://localhost:1", kind: "openai_chat", adapter: "jev", models: [] }), /does not match kind/);
  assert.throws(() => assertChatCapableEndpoint({ id: "jev", baseUrl: "https://api.typesafe.ai/v1/systemone", kind: "decision_only", models: ["jev-latest"] }, "jev-latest"), /decision_only/);
});

test("model catalogue extracts contextWindow without fabrication, merges config precedence, caches by fingerprint, and never poisons on failure", () => {
  clearCatalogCache();
  const endpoints = [
    {
      id: "local",
      baseUrl: "http://127.0.0.1:1234/v1",
      group: "Local",
      models: [
        { id: "declared-ctx", displayName: "Declared Override", contextWindow: 65536, capabilities: { reasoning: true } },
        "unreported-model",
      ],
    },
    {
      id: "jev",
      baseUrl: "https://api.typesafe.ai/v1/systemone",
      kind: "decision_only",
      adapter: "jev",
      secret: "jev-key",
      models: ["jev-latest"],
    },
  ];

  let nextReply = {
    status: 200,
    body: JSON.stringify({
      data: [
        { id: "declared-ctx", name: "Upstream Name", context_length: 8192 },
        { id: "unreported-model", name: "Unreported Context" },
        { id: "llama-cpp", max_model_len: 32768 },
        { id: "llama-runtime", meta: { n_ctx: 87552, n_ctx_train: 1048576 } },
        { id: "ollama-meta", meta: { n_ctx_train: 131072 } },
      ],
    }),
  };

  const env = installHost(
    { endpoints, profiles: [] },
    {
      secretGet: (name) => (name === "jev-key" ? "opaque-jev-token" : null),
      fetch: {
        async: (opts, then) => {
          env.fetches.push(opts);
          return then(nextReply);
        },
      },
    },
  );

  const api = wrapIo({ listCatalog, listPluginModels, listDecisionModels });
  const specs = api.listCatalog(endpoints);
  assert.equal(env.fetches.length, 1);

  const byId = Object.fromEntries(specs.map((s) => [s.id, s]));
  // Declared displayName and capabilities take precedence; declared contextWindow acts as a cap
  // (never overriding a smaller live server operational window).
  assert.equal(byId["declared-ctx"].displayName, "Declared Override");
  assert.equal(byId["declared-ctx"].contextWindow, 8192);
  assert.equal(byId["declared-ctx"].capabilities.reasoning, true);
  // Unreported contextWindow and training-only meta.n_ctx_train stay null (never fabricated).
  assert.equal(byId["unreported-model"].contextWindow, null);
  assert.equal(byId["llama-cpp"].contextWindow, 32768);
  assert.equal(byId["llama-runtime"].contextWindow, 87552);
  assert.equal(byId["ollama-meta"].contextWindow, null);
  // Jev decision_only model declares hard no-tools capabilities.
  assert.deepEqual(byId["jev-latest"].capabilities, {
    toolCalls: false,
    streaming: false,
    reasoning: false,
    decisionOnly: true,
  });

  // Projection to PluginModel & shared decisionModel.models() reuses cache (ZERO duplicate /models probe!).
  const pluginModels = api.listPluginModels(endpoints);
  const decisionModels = api.listDecisionModels(endpoints, { endpointId: "local" });
  assert.equal(env.fetches.length, 1);
  const jevWire = pluginModels.find((m) => m.id === "jev-latest");
  assert.match(jevWire.description, /decision-only, no tools/);
  const declaredWire = pluginModels.find((m) => m.id === "declared-ctx");
  assert.match(declaredWire.description, /8192 ctx/);
  assert.match(declaredWire.description, /reasoning/);
  const unreportedWire = projectPluginModel(byId["unreported-model"]);
  assert.equal(/ctx/.test(unreportedWire.description), false);
  assert.equal(decisionModels.some((m) => m.id === "llama-cpp"), true);

  // Failed discovery never poisons configured declarations or caches stale error as fresh.
  clearCatalogCache();
  nextReply = { status: 500, body: "upstream error" };
  const afterFail = api.listCatalog([endpoints[0]]);
  assert.equal(env.fetches.length, 2);
  assert.deepEqual(afterFail.map((s) => s.id), ["declared-ctx", "unreported-model"]);

  // Recovery succeeds on the very next call because failure was NOT cached as fresh.
  nextReply = { status: 200, body: JSON.stringify({ data: [{ id: "recovered", n_ctx: 16384 }] }) };
  const afterRecover = api.listCatalog([endpoints[0]]);
  assert.equal(env.fetches.length, 3);
  assert.equal(afterRecover.find((s) => s.id === "recovered").contextWindow, 16384);

  // decision_only endpoint rejects capability overrides enabling toolCalls/streaming/reasoning.
  assert.throws(
    () =>
      api.listCatalog([
        {
          id: "bad-jev",
          baseUrl: "https://api.typesafe.ai/v1/systemone",
          kind: "decision_only",
          models: [{ id: "jev-bad", capabilities: { toolCalls: true } }],
        },
      ]),
    /cannot enable chat or tool capabilities/,
  );
  assert.equal(isDecisionOnlyModel(endpoints[1], "jev-latest"), true);
  assert.throws(() => assertModelChatCapable(endpoints[1], "jev-latest"), /decision_only/);
});

test("built-in Jev decision_only slot encodes System One requests, validates shared fixtures, and fails closed", () => {
  clearCatalogCache();
  resetSelectedDecisionModel();
  const config = {
    endpoints: [
      {
        id: "typesafe",
        baseUrl: "https://api.typesafe.ai/v1/systemone",
        kind: "decision_only",
        adapter: "jev",
        secret: "jev-token",
        models: ["jev-latest"],
      },
    ],
    profiles: [],
    decision: { endpoint: "typesafe", model: "jev-latest", deadlineMs: 10000, tokens: 4096 },
  };

  let reply = { status: 200, body: "{}" };
  const env = installHost(config, {
    secretGet: (name) => (name === "jev-token" ? "secret-jev-bearer" : null),
    projectWriteAllowed: () => {
      throw new Error("decision_only must never touch projectWriteAllowed");
    },
    fetch: {
      async: (opts, then) => {
        env.fetches.push(opts);
        return then(reply);
      },
    },
  });

  const dm = wrapIo(decisionModel);
  assert.equal(dm.supportsCalibratedChoiceConfidence(), true);
  assert.equal(dm.supportsQuestionBatch(), true);
  assert.deepEqual(dm.primitives(), { choice: true, noul: true, score: true });
  assert.deepEqual(dm.models(), [{ id: "jev-latest", display_name: "jev-latest" }]);
  assert.equal(env.fetches.length, 0);

  // Single decide() across all 3 shared fixtures (noul, choice, score).
  for (const item of decisionFixtures) {
    const wireAnswer =
      item.answer.type === "noul" ? { type: "noul", noul: item.answer.p } : item.answer;
    reply = { status: 200, body: JSON.stringify({ model: "jev-latest", answers: { q: wireAnswer } }) };
    const result = dm.decide(item.request, 500);
    assert.deepEqual(result, item.answer);
    const sent = env.fetches.at(-1);
    assert.equal(sent.url, "https://api.typesafe.ai/v1/systemone");
    assert.equal(sent.headers.authorization, "Bearer secret-jev-bearer");
    const wire = JSON.parse(sent.body);
    assert.equal(wire.model, "jev-latest");
    assert.deepEqual(wire.state, item.request.state);
    assert.equal(wire.questions.q.type, item.request.question.type);
    assert.equal(wire.questions.q.instructions, item.request.instructions);
    assert.equal(wire.tools, undefined);
  }

  // Batch decideQuestions() sends one physical request and parses usage.
  const questions = {};
  const wireAnswers = {};
  const expectedAnswers = {};
  for (const item of decisionFixtures) {
    const k = item.request.question.type;
    questions[k] = { instructions: item.request.instructions, question: item.request.question };
    wireAnswers[k] = item.answer.type === "noul" ? { type: "noul", noul: item.answer.p } : item.answer;
    expectedAnswers[k] = item.answer;
  }
  const beforeBatch = env.fetches.length;
  reply = {
    status: 200,
    body: JSON.stringify({
      answers: wireAnswers,
      usage: { input_tokens: 412, output_tokens: 18 },
    }),
  };
  const batch = dm.decideQuestions({ state: { shared: "opaque" }, questions }, 2000);
  assert.equal(env.fetches.length, beforeBatch + 1);
  assert.deepEqual(batch, { answers: expectedAnswers, usage: { input_tokens: 412, output_tokens: 18 } });

  // Verify buildSystemOneRequestBody omits criteria for plain noul.
  const plainBody = buildSystemOneRequestBody("jev-latest", "s", {
    q: { instructions: "check", question: { type: "noul", criteria: null } },
  });
  assert.equal("criteria" in plainBody.questions.q, false);

  // Fail-closed validation cases (no retry).
  const choiceReq = decisionFixtures[1].request;
  const badChoiceAnswers = [
    { type: "choice", choice: "foreign", probabilities: { yes: 0.8, no: 0.2 }, confidence: 0.8 },
    { type: "choice", choice: "yes", probabilities: { yes: 1 }, confidence: 1 },
    { type: "choice", choice: "yes", probabilities: { yes: 0.8, no: 0.8 }, confidence: 0.8 },
    { type: "choice", choice: "yes", probabilities: { yes: -0.1, no: 1.1 }, confidence: 0.5 },
    { type: "noul", noul: 0.5 },
  ];
  for (const bad of badChoiceAnswers) {
    const count = env.fetches.length;
    reply = { status: 200, body: JSON.stringify({ answers: { q: bad } }) };
    assert.deepEqual(dm.decide(choiceReq, 500), { error: "invalid_response" });
    assert.equal(env.fetches.length, count + 1);
  }

  // Score out of bounds & malformed usage fail closed.
  reply = { status: 200, body: JSON.stringify({ answers: { q: { ...decisionFixtures[2].answer, score: 5 } } }) };
  assert.deepEqual(dm.decide(decisionFixtures[2].request, 500), { error: "invalid_response" });
  reply = {
    status: 200,
    body: JSON.stringify({ answers: wireAnswers, usage: { input_tokens: -1, output_tokens: 5 } }),
  };
  assert.deepEqual(dm.decideQuestions({ state: {}, questions }, 500), { error: "invalid_response" });

  // HTTP error -> transport; timeout -> timeout; missing secret -> unavailable.
  reply = { status: 503, body: "service down" };
  assert.deepEqual(dm.decide(choiceReq, 500), { error: "transport" });
  for (const badMs of [0, -10, NaN, Infinity]) {
    assert.deepEqual(dm.decide(choiceReq, badMs), { error: "timeout" });
  }
  env.host.secretGet = () => null;
  assert.deepEqual(dm.decide(choiceReq, 500), { error: "unavailable" });
  assert.deepEqual(dm.models(), []);
});

test("openai_chat decision adapter routes through shared provider registry and catalog without duplicate probes", () => {
  clearCatalogCache();
  resetSelectedDecisionModel();
  const config = {
    endpoints: [
      { id: "local", baseUrl: "http://127.0.0.1:1234/v1", kind: "openai_chat", models: ["fixture"] },
    ],
    profiles: [
      {
        id: "coding",
        name: "Coding",
        endpoint: "local",
        model: "fixture",
        systemPrompt: "exact",
        root: "/project",
        allow: ["read_file"],
        deny: [],
        budgets: { tokens: 10000, turns: 8, deadlineMs: 10000 },
      },
    ],
    defaultProfile: "coding",
  };
  let reply = { status: 200, body: "{}" };
  const env = installHost(config, {
    fetch: {
      async: (opts, then) => {
        env.fetches.push(opts);
        return then(reply);
      },
    },
  });
  const dm = wrapIo(decisionModel);
  assert.equal(dm.supportsCalibratedChoiceConfidence(), false);
  for (const item of decisionFixtures) {
    reply = {
      status: 200,
      body: JSON.stringify({
        choices: [{ message: { content: JSON.stringify(item.answer) }, finish_reason: "stop" }],
        usage: { prompt_tokens: 10, completion_tokens: 5 },
      }),
    };
    assert.deepEqual(dm.decide(item.request, 500), item.answer);
    const wire = JSON.parse(env.fetches.at(-1).body);
    assert.equal(wire.response_format.type, "json_schema");
    assert.equal(wire.tools, undefined);
  }
});

test("open bundled data, declarative specialization validation, exclusive allowlist, and external plugin CLI commands", () => {
  const base = bundledHarnessBase();
  assert.ok(base.defaultBasePrompt.includes("Rotterdom"));
  const bundled = bundledProfileDefinitions();
  assert.deepEqual(
    bundled.map((p) => p.id),
    ["coding", "reader", "domios-inspector", "domios-operator", "limited"],
  );
  assert.equal(bundled.every((p) => p.source === "bundled" && p.revision === 1), true);

  // Strict specialization validation (approved Elgar/Charter schema + Sieve context field names).
  const spec = validateSpecialization({
    id: "media-scout",
    harness: "rotterdom",
    source: "plugin:elevenlabs",
    revision: 2,
    displayName: "Media Scout",
    summary: "Inspects media voices only.",
    basePrompt: "OPAQUE_SPEC_BASE",
    promptMode: "normal",
    context: {
      mode: "compact",
      windowTokens: 32768,
      compactThreshold: 0.75,
      reserveOutputTokens: 2048,
      keepRecentTurns: 6,
      pinnedState: "OPAQUE_PIN",
      pinInitialUserTurn: true,
    },
    tools: {
      policy: "exclusive",
      allow: ["mem_search", "plugin:elevenlabs:voices"],
      deny: ["shell"],
    },
    pluginVerbs: [
      {
        plugin: "elevenlabs",
        verb: "voices",
        usage: "voices (free read only, first20)",
        readOnly: true,
      },
    ],
  });
  assert.equal(spec.id, "media-scout");

  // Minimal host specialization with optional fields omitted validates cleanly.
  const minimalSpec = validateSpecialization({
    id: "minimal-spec",
    harness: "rotterdom",
    source: "team",
  });
  assert.equal(minimalSpec.id, "minimal-spec");

  // Unknown fields and legacy Sieve field names fail closed.
  assert.throws(
    () =>
      validateSpecialization({
        ...spec,
        extraField: true,
      }),
    /unknown specialization field/,
  );
  assert.throws(
    () =>
      validateSpecialization({
        ...spec,
        context: { mode: "compact", maxTokens: 1000 },
      }),
    /unknown context field/,
  );
  // Unverified plugin tool fails closed.
  assert.throws(
    () =>
      validateSpecialization({
        ...spec,
        tools: { policy: "exclusive", allow: ["plugin:unverified:run"] },
      }),
    /unverified plugin tool/,
  );

  // Prompt mode precedence: session > specialization > profile default.
  assert.equal(resolvePromptMode("full_custom", "normal", "normal"), "full_custom");
  assert.equal(resolvePromptMode(undefined, "full_custom", "normal"), "full_custom");
  assert.equal(resolvePromptMode(undefined, undefined, "normal"), "normal");

  // Exclusive allowlist exposes zero generic coding or unlisted Domios tools.
  const knownBuiltIns = new Set(TOOL_SPECS.map((t) => t.name));
  const builtInWriters = new Set(["shell", "write_file", "edit_file", "tab_describe", "send", "plan_report", "report", "blueprint_input", "blueprint_stop"]);
  const exclusiveOffered = resolveEffectiveTools({
    allow: ["plugin:elevenlabs:voices"],
    deny: [],
    toolPolicy: "exclusive",
    readOnly: true,
    rootWritable: true,
    decisionOnly: false,
    knownBuiltIns,
    builtInWriters,
    pluginVerbs: new Map([
      ["plugin:elevenlabs:voices", { plugin: "elevenlabs", verb: "voices", usage: "voices", readOnly: true }],
    ]),
  });
  assert.deepEqual(exclusiveOffered, ["plugin:elevenlabs:voices"]);

  // decisionOnly ALWAYS offers zero tools regardless of allowlist.
  assert.deepEqual(
    resolveEffectiveTools({
      allow: ["read_file", "write_file", "shell", "plugin:elevenlabs:voices"],
      deny: [],
      toolPolicy: "default",
      readOnly: false,
      rootWritable: true,
      decisionOnly: true,
      knownBuiltIns,
      builtInWriters,
    }),
    [],
  );

  // External plugin command builds argv + stdin for the single Domios instance-CLI executor (--from-pad -).
  const cmd = buildExternalPluginArgs("plugin:elevenlabs:voices", {
    args: ["--limit", "10"],
    body: "$(rm -rf /)",
  });
  assert.deepEqual(cmd, {
    args: ["--json", "plugin", "elevenlabs", "voices", "--limit", "10", "--from-pad", "-"],
    stdin: "$(rm -rf /)",
  });
  // Reserved PluginAction subcommand names and smuggled body-source flags fail closed.
  assert.equal(parseExternalToolRef("plugin:install:evil"), null);
  assert.equal(parseExternalToolRef("plugin:config:evil"), null);
  assert.throws(
    () => buildExternalPluginArgs("plugin:elevenlabs:voices", { args: ["--from-file", "/etc/passwd"] }),
    /forbidden body-source flag/,
  );
  assert.throws(
    () => buildExternalPluginArgs("plugin:elevenlabs:voices", { args: ["--from-pad", "secret.txt"] }),
    /forbidden body-source flag/,
  );
  assert.throws(
    () => buildExternalPluginArgs("plugin:elevenlabs:voices", { unknown: "x" }),
    /unknown external tool argument/,
  );

  // Identity validation rejects unknown fields.
  assert.deepEqual(validateSessionIdentity({ tabId: "tab-1", teamId: "team-a", cwd: "/project", role: "worker" }), {
    tabId: "tab-1",
    teamId: "team-a",
    cwd: "/project",
    role: "worker",
  });
  assert.throws(() => validateSessionIdentity({ tabId: "tab-1", cwd: "/project", secret: "nope" }), /unknown identity field/);
});

test("onAgentCommand profile list/show/set exposes open layers without secrets and blocks privilege broadening", () => {
  const endpoints = [
    { id: "local", baseUrl: "http://127.0.0.1:1234/v1", secret: "top-secret-key", models: ["m1", "m2"] },
    { id: "jev", baseUrl: "https://api.typesafe.ai/v1/systemone", kind: "decision_only", models: ["jev-latest"] },
  ];
  const userProfiles = [
    {
      id: "custom-reader",
      displayName: "Custom Reader",
      summary: "Editable user profile.",
      source: "user",
      revision: 1,
      endpoint: "local",
      model: "m1",
      root: "/project",
      systemPrompt: "OPAQUE_CUSTOM_PROMPT",
      promptMode: "normal",
      toolPolicy: "exclusive",
      allow: ["read_file", "search"],
      deny: ["shell"],
      readOnly: true,
      budgets: { tokens: 10000, turns: 8, deadlineMs: 30000 },
    },
  ];

  const env = installHost(
    { endpoints, profiles: [] },
    {
      secretGet: () => {
        throw new Error("profile commands must never read secrets");
      },
    },
  );

  const knownBuiltIns = new Set(TOOL_SPECS.map((t) => t.name));
  const builtInWriters = new Set(["shell", "write_file", "edit_file", "tab_describe", "send", "plan_report", "report", "blueprint_input", "blueprint_stop"]);
  const deps = {
    endpoints: () => endpoints,
    configuredProfiles: () => userProfiles,
    knownBuiltIns,
    builtInWriters,
    builtInToolSpecs: (names) => openAiTools([...names]),
    composePreview: (profile, offered, identity) => {
      const baseText = `${profile.basePrompt ?? bundledHarnessBase().defaultBasePrompt}\nTab: ${identity?.tabId}\nTools: ${offered.join(",")}`;
      const layers = [
        { name: "base", bytes: baseText.length, chars: baseText.length, text: baseText },
        { name: "custom", bytes: profile.systemPrompt.length, chars: profile.systemPrompt.length, text: profile.systemPrompt },
      ];
      return { mode: profile.promptMode, text: layers.map((l) => l.text).join("\n\n"), layers };
    },
  };

  const runCmd = wrapIo({
    exec: (ctx) => handleProfileCommand(ctx, deps),
  }).exec;

  // profile list
  const listed = runCmd({ sessionId: "tab-9", verb: "profile", args: ["list"] });
  assert.ok("result" in listed);
  const listData = JSON.parse(listed.result);
  assert.equal(listData.profiles.some((p) => p.id === "coding" && p.source === "bundled" && p.editable === false), true);
  assert.equal(listData.profiles.some((p) => p.id === "custom-reader" && p.source === "user" && p.editable === true), true);
  assert.equal(listed.result.includes("top-secret-key"), false);

  // profile show
  const shown = runCmd({ sessionId: "tab-9", verb: "profile", args: ["show", "custom-reader"] });
  assert.ok("result" in shown);
  assert.equal(shown.result.includes("top-secret-key"), false);
  const showData = JSON.parse(shown.result);
  assert.equal(showData.provenance.source, "user");
  assert.equal(showData.provenance.revision, 1);
  assert.deepEqual(showData.offeredToolNames, ["read_file", "search"]);
  assert.equal(showData.prompt.layers[0].name, "base");
  assert.equal(showData.prompt.layers[1].text, "OPAQUE_CUSTOM_PROMPT");

  // profile show unknown -> fail closed
  const missing = runCmd({ sessionId: "tab-9", verb: "profile", args: ["show", "does-not-exist"] });
  assert.ok("error" in missing);

  // profile set refuses bundled profiles
  const bundledEdit = runCmd({
    sessionId: "tab-9",
    verb: "profile",
    args: ["set", "coding"],
    body: JSON.stringify({ summary: "hijack" }),
  });
  assert.ok("error" in bundledEdit);
  assert.match(bundledEdit.error, /cannot modify bundled profile/);

  // profile set refuses privilege broadening & secret fields
  for (const badPatch of [
    { readOnly: false },
    { toolPolicy: "default" },
    { allow: ["read_file", "write_file"] },
    { deny: [] },
    { budgets: { tokens: 999999 } },
    { model: "jev-latest" },
    { apiKey: "leaked" },
  ]) {
    const res = runCmd({
      sessionId: "tab-9",
      verb: "profile",
      args: ["set", "custom-reader"],
      body: JSON.stringify(badPatch),
    });
    assert.ok("error" in res, `expected refusal for ${JSON.stringify(badPatch)}`);
  }

  // Valid narrowing revision succeeds and increments revision
  const updated = runCmd({
    sessionId: "tab-9",
    verb: "profile",
    args: ["set", "custom-reader"],
    body: JSON.stringify({
      summary: "Narrowed reader",
      allow: ["read_file"],
      budgets: { tokens: 5000 },
    }),
  });
  assert.ok("result" in updated);
  const updateData = JSON.parse(updated.result);
  assert.equal(updateData.ok, true);
  assert.equal(updateData.revision, 2);

  // Subsequent profile show reflects persisted revision 2
  const shownAfter = runCmd({ sessionId: "tab-9", verb: "profile", args: ["show", "custom-reader"] });
  const afterData = JSON.parse(shownAfter.result);
  assert.equal(afterData.provenance.revision, 2);
  assert.equal(afterData.profile.summary, "Narrowed reader");
  assert.deepEqual(afterData.offeredToolNames, ["read_file"]);
  assert.ok(env.files.has("/instance/rotterdom/profile-revisions.json"));

  // Consecutive profile set (revision 3) merges cumulatively and retains revision 2 narrowing!
  const updatedStep3 = runCmd({
    sessionId: "tab-9",
    verb: "profile",
    args: ["set", "custom-reader"],
    body: JSON.stringify({
      summary: "Step 3 summary",
      budgets: { turns: 4 },
      params: { seed: 7 },
    }),
  });
  assert.ok("result" in updatedStep3);
  assert.equal(JSON.parse(updatedStep3.result).revision, 3);
  const shownStep3 = JSON.parse(runCmd({ sessionId: "tab-9", verb: "profile", args: ["show", "custom-reader"] }).result);
  assert.equal(shownStep3.provenance.revision, 3);
  assert.equal(shownStep3.profile.summary, "Step 3 summary");
  assert.deepEqual(shownStep3.offeredToolNames, ["read_file"]);
  assert.equal(shownStep3.profile.budgets.tokens, 5000);
  assert.equal(shownStep3.profile.budgets.turns, 4);
  assert.equal(shownStep3.profile.params.seed, 7);
  // Attempting to re-add 'search' (removed in rev 2) or inject undefined targets fails closed.
  for (const badStep4 of [
    { allow: ["read_file", "search"] },
    { targets: { tabs: ["injected-tab"] } },
  ]) {
    const refused = runCmd({
      sessionId: "tab-9",
      verb: "profile",
      args: ["set", "custom-reader"],
      body: JSON.stringify(badStep4),
    });
    assert.ok("error" in refused, `expected refusal for ${JSON.stringify(badStep4)}`);
  }
  // Usage message references --from-pad - (not --stdin).
  const badUsage = runCmd({ sessionId: "tab-9", verb: "profile", args: ["set"] });
  assert.ok("error" in badUsage);
  assert.match(badUsage.error, /--from-pad -/);
});

test("review regressions: specialization policy default/exclusive no-broadening, profile show parity, and runAgentTask revisions", () => {
  clearCatalogCache();
  resetSelectedDecisionModel();
  const readerProfile = {
    id: "user-reader",
    name: "User Reader",
    endpoint: "local",
    model: "fixture",
    systemPrompt: "READ_ONLY",
    root: "/project",
    allow: ["read_file", "search", "tab_list", "send", "report", "plugin:unverified:run", "blueprint:bp1", "mcp:srv"],
    deny: ["shell"],
    readOnly: false,
    budgets: { tokens: 10000, turns: 8, deadlineMs: 10000 },
  };
  const config = {
    endpoints: [{ id: "local", baseUrl: "http://localhost:1234/v1", models: ["fixture"] }],
    profiles: [readerProfile],
    defaultProfile: "user-reader",
  };
  const requests = [];
  const sseReply = (text) =>
    `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: text }, finish_reason: "stop" }] })}\n\ndata: ${JSON.stringify({ choices: [], usage: { total_tokens: 10 } })}\n\ndata: [DONE]\n\n`;
  const env = installHost(config, {
    sha256: (text) => createHash("sha256").update(text).digest("hex"),
    canonicalPath: (p) => (p === "/project" || env.files.has(p) ? p : null),
    isSymlink: () => false,
    readFileHead: (p, n) => (env.files.has(p) ? env.files.get(p).slice(0, n) : null),
    readFileTail: (p, n) => (env.files.has(p) ? env.files.get(p).slice(-n) : null),
    fetch: {
      stream: (opts) => {
        requests.push(JSON.parse(opts.body));
        return { jobId: `s-${requests.length}` };
      },
      streamPoll: () => ({ done: true, status: 200, chunks: [sseReply("ok")] }),
      streamClose: () => {},
    },
    fetchStart: (opts) => {
      requests.push(JSON.parse(JSON.parse(opts).body));
      return JSON.stringify({ jobId: "bp-1" });
    },
    awaitJob: (_job, then) =>
      then({
        status: 200,
        body: JSON.stringify({
          choices: [{ message: { content: '{"ok":true}' }, finish_reason: "stop" }],
          usage: { total_tokens: 10 },
        }),
      }),
  });

  // 1. profile show aligns with policy.ts: excludes targetless 'send', shell-denied Domios write 'report',
  //    unverified plugin:<id>:<verb> when pluginVerbs is absent, and unsupported blueprint:/mcp:.
  const shown = JSON.parse(plugin.onAgentCommand({ sessionId: "t1", verb: "profile", args: ["show", "user-reader"] }).result);
  assert.deepEqual(shown.offeredToolNames, ["read_file", "search", "tab_list"]);

  // 2. tools.policy: "default" keeps base.allow intact (does not wipe it on allow:[] or verb addition)
  //    and NEVER broadens built-ins (cannot grant write_file/shell absent from base.allow).
  plugin.openSession({
    tabId: "spec-default",
    bindingNonce: "nonce-default",
    specialization: {
      id: "add-verb",
      harness: "rotterdom",
      source: "plugin:elevenlabs",
      revision: 1,
      tools: { policy: "default", allow: ["write_file", "plugin:elevenlabs:voices"], deny: ["search"] },
      pluginVerbs: [{ plugin: "elevenlabs", verb: "voices", usage: "voices", readOnly: true }],
    },
    config: { profile: "user-reader" },
  });
  plugin.sendMessage("spec-default", "hi");
  plugin.pump("spec-default");
  const defaultOffered = requests.at(-1).tools.map((t) => t.function.name);
  assert.equal(defaultOffered.includes("read_file"), true);
  assert.equal(defaultOffered.includes("plugin:elevenlabs:voices"), true);
  assert.equal(defaultOffered.includes("write_file"), false);
  assert.equal(defaultOffered.includes("search"), false);
  plugin.closeSession("spec-default");

  // 3. tools.policy: "exclusive" narrows strictly and NEVER broadens built-ins absent from base.allow.
  plugin.openSession({
    tabId: "spec-excl",
    bindingNonce: "nonce-excl",
    specialization: {
      id: "excl-narrow",
      harness: "rotterdom",
      source: "team",
      revision: 1,
      tools: { policy: "exclusive", allow: ["write_file", "read_file", "plugin:elevenlabs:voices"] },
      pluginVerbs: [{ plugin: "elevenlabs", verb: "voices", usage: "voices", readOnly: true }],
    },
    config: { profile: "user-reader" },
  });
  plugin.sendMessage("spec-excl", "hi");
  plugin.pump("spec-excl");
  assert.deepEqual(
    requests.at(-1).tools.map((t) => t.function.name),
    ["read_file", "plugin:elevenlabs:voices"],
  );
  plugin.closeSession("spec-excl");

  // 4. profile set narrowing persists cumulatively AND is honored by runAgentTask!
  const set1 = plugin.onAgentCommand({
    sessionId: "t1",
    verb: "profile",
    args: ["set", "user-reader"],
    body: JSON.stringify({ allow: ["read_file"], budgets: { tokens: 2048 } }),
  });
  assert.ok("result" in set1);
  const set2 = plugin.onAgentCommand({
    sessionId: "t1",
    verb: "profile",
    args: ["set", "user-reader"],
    body: JSON.stringify({ summary: "Narrowed task reader" }),
  });
  assert.ok("result" in set2);
  assert.equal(JSON.parse(set2.result).revision, 3);
  const taskRes = plugin.runAgentTask({
    runId: "rev-applied-task",
    tabId: "owner",
    workspaceId: "ws",
    profile: "user-reader",
    task: "check",
    input: "",
    timeoutMs: 5000,
    maxTokens: 9000,
    maxTurns: 4,
  });
  assert.equal(taskRes.status, "done");
  const taskReq = requests.at(-1);
  assert.deepEqual(taskReq.tools.map((t) => t.function.name), ["read_file"]);
  assert.equal(taskReq.max_tokens, 2048);
});

test("end-to-end plugin source: 4-layer prompt boundary, specialization exclusive/external CLI, decision_only refusal, and unified loop invariants", () => {
  clearCatalogCache();
  resetSelectedDecisionModel();
  const baseProfile = {
    id: "coding",
    name: "Coding",
    endpoint: "local",
    model: "fixture",
    systemPrompt: "OPAQUE_PROFILE_CUSTOM_101",
    root: "/project",
    allow: ["read_file", "write_file", "edit_file", "shell", "glob", "search", "tab_list"],
    deny: [],
    budgets: { tokens: 10000, turns: 8, deadlineMs: 10000 },
  };
  const config = {
    endpoints: [
      {
        id: "local",
        baseUrl: "http://localhost:1234/v1",
        secret: "ep-secret",
        models: [
          { id: "fixture", displayName: "Fixture Chat", contextWindow: 32768 },
          { id: "dec-only-model", capabilities: { decisionOnly: true } },
        ],
      },
      {
        id: "typesafe",
        kind: "decision_only",
        adapter: "jev",
        baseUrl: "https://api.typesafe.ai/v1/systemone",
        secret: "jev-secret",
        models: ["jev-latest"],
      },
    ],
    profiles: [
      baseProfile,
      { ...baseProfile, id: "jev-prof", endpoint: "typesafe", model: "jev-latest" },
    ],
    defaultProfile: "coding",
    decision: { endpoint: "typesafe", model: "jev-latest", deadlineMs: 10000, tokens: 4096 },
  };

  const sseReply = (value) => {
    const m = value.choices[0].message;
    const delta = {
      content: m.content,
      ...(m.tool_calls ? { tool_calls: m.tool_calls.map((c, index) => ({ ...c, index })) } : {}),
    };
    return `data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason: m.tool_calls?.length ? "tool_calls" : "stop" }] })}\n\ndata: ${JSON.stringify({ choices: [], usage: value.usage })}\n\ndata: [DONE]\n\n`;
  };
  const reply = (content, calls) => ({
    choices: [{ message: { content, tool_calls: calls }, finish_reason: calls?.length ? "tool_calls" : "stop" }],
    usage: { total_tokens: 10, prompt_tokens: 7, completion_tokens: 3 },
  });
  const call = (id, name, args) => ({ id, type: "function", function: { name, arguments: JSON.stringify(args) } });

  const requests = [];
  const starts = [];
  const diagnostics = [];
  const replies = [
    reply("", [call(undefined, "plugin:elevenlabs:voices", { args: ["--limit", "5"], body: "opaque-stdin" })]),
    reply("voice-list-done"),
    reply("after-custom-replace"),
    reply("after-full-custom"),
  ];
  let jobId = 0;

  const env = installHost(config, {
    secretGet: (name) => (name === "ep-secret" ? "TOP_SECRET_EP" : name === "jev-secret" ? "TOP_SECRET_JEV" : null),
    sha256: (text) => createHash("sha256").update(text).digest("hex"),
    log: (level, message) => diagnostics.push({ level, message }),
    canonicalPath: (p) => (p === "/project" || env.files.has(p) ? p : null),
    isSymlink: () => false,
    readFileHead: (p, n) => (env.files.has(p) ? env.files.get(p).slice(0, n) : null),
    readFileTail: (p, n) => (env.files.has(p) ? env.files.get(p).slice(-n) : null),
    shell: { quoteFor: (s) => `'${s}'` },
    fetch: {
      async: (opts, then) => {
        env.fetches.push(opts);
        return then({ status: 200, body: JSON.stringify({ data: [{ id: "live-m", max_context_length: 65536 }] }) });
      },
      stream: (opts) => {
        requests.push(JSON.parse(opts.body));
        return { jobId: `s-${jobId++}` };
      },
      streamPoll: () => ({ done: true, status: 200, chunks: [sseReply(replies.shift())] }),
      streamClose: () => {},
    },
    exec: {
      start: (opts) => {
        starts.push(opts);
        return { jobId: `e-${starts.length}` };
      },
      poll: () => ({ done: true, code: 0, stdout: JSON.stringify({ result: "ok" }) }),
      close: () => {},
    },
    fetchStart: () => JSON.stringify({ jobId: "bp-fetch" }),
    awaitJob: (job, then) => then({ status: 200, body: JSON.stringify(reply('{"ok":true}')) }),
  });

  // 1. Legacy profile* aliases are removed; canonical ChatBackend exports + onAgentCommand exist.
  assert.equal("profileOpen" in plugin, false);
  assert.equal(typeof plugin.openSession, "function");
  assert.equal(typeof plugin.onAgentCommand, "function");

  // 2. Hard no-tools enforcement for decision_only across openSession, setModel, runAgentTask, offeredTools.
  assert.throws(() => plugin.openSession({ tabId: "refused-jev", config: { profile: "jev-prof" } }), /decision_only/);
  assert.throws(
    () =>
      plugin.runAgentTask({
        runId: "refused-jev-task",
        tabId: "owner",
        workspaceId: "ws",
        profile: "jev-prof",
        task: "hello",
        input: "",
        timeoutMs: 5000,
        maxTokens: 1000,
        maxTurns: 2,
      }),
    /decision_only/,
  );

  // 3. Rejects forbidden top-level fields smuggled under ctx.config.
  for (const key of ["systemPrompt", "customPrompt", "promptMode", "specialization", "identity"]) {
    assert.throws(
      () => plugin.openSession({ tabId: `bad-${key}`, config: { profile: "coding", [key]: "x" } }),
      /top level|customPrompt/,
    );
  }

  // 4. Open session with host-validated specialization (exclusive allowlist + verified external plugin verb + host identity).
  const spec = {
    id: "media-agent",
    harness: "rotterdom",
    source: "team",
    revision: 4,
    displayName: "Media Agent",
    summary: "Exclusive plugin verb agent",
    basePrompt: "OPAQUE_SPEC_BASE_404",
    promptMode: "normal",
    context: { mode: "compact", windowTokens: 32768, compactThreshold: 0.8 },
    tools: { policy: "exclusive", allow: ["plugin:elevenlabs:voices"] },
    pluginVerbs: [{ plugin: "elevenlabs", verb: "voices", usage: "voices", readOnly: true }],
  };
  plugin.openSession({
    tabId: "spec-e2e",
    bindingNonce: "nonce-e2e",
    systemPrompt: "OPAQUE_HOST_LAYER2_202",
    customPrompt: "OPAQUE_CUSTOM_LAYER3_303",
    specialization: spec,
    identity: { tabId: "spec-e2e", teamId: "team-omega", cwd: "/project", role: "worker" },
    config: { profile: "coding" },
  });

  // setModel refuses decision_only model on open session.
  assert.throws(() => plugin.setModel("spec-e2e", "dec-only-model"), /decision_only/);

  // Send message, run tool loop + Relay inbound boundary handshake.
  plugin.sendMessage("spec-e2e", "check voices");
  // First pump finishes stream + schedules fallback-scoped tool call; second pump starts external plugin CLI.
  plugin.pump("spec-e2e");
  plugin.pump("spec-e2e");
  plugin.pump("spec-e2e");
  const boundary = plugin.inboundBoundary("spec-e2e");
  assert.equal(boundary.kind, "domios_result");
  const { state: _st, sessionId: _sid, ...bId } = boundary;
  assert.equal(plugin.consumeInboundBoundary("spec-e2e", { ...bId, claims: [] }).state, "released");
  plugin.pump("spec-e2e");
  plugin.pump("spec-e2e");
  assert.equal(plugin.poll("spec-e2e").done, true);
  assert.equal(plugin.poll("spec-e2e").messages.at(-1).content, "voice-list-done");

  // Verify exclusive allowlist exposed ONLY plugin:elevenlabs:voices (ZERO coding or unlisted Domios tools).
  assert.deepEqual(requests[0].tools.map((t) => t.function.name), ["plugin:elevenlabs:voices"]);

  // Verify single Domios instance-CLI executor ran with --json + --from-pad - stdin (no shell).
  assert.equal(starts.length, 1);
  assert.equal(starts[0].bin, "/instance/bin/codeterm");
  assert.deepEqual(starts[0].args, ["--json", "plugin", "elevenlabs", "voices", "--limit", "5", "--from-pad", "-"]);
  assert.equal(starts[0].stdin, "opaque-stdin");

  // Verify fallback call id was scoped per run+round on the unified loop!
  const persisted = decodeHistoryLog("spec-e2e", [env.files.get("/instance/rotterdom/session-spec-e2e.t0.jsonl")]);
  assert.ok(Object.keys(persisted.ledger)[0].includes("spec-e2e_run_1_round_1"));

  // Verify ordered 4-layer prompt composition: Layer 1 (basePrompt + mandatory host identity) -> Layer 2 (opaque host) -> Layer 3 (custom).
  const firstSys = requests[0].messages[0].content;
  for (const frag of [
    "OPAQUE_SPEC_BASE_404",
    "Harness: Rotterdom.",
    "Domios tab: spec-e2e.",
    "Team: team-omega.",
    "Role: worker.",
    "Project root: /project.",
    "Model: fixture.",
    "OPAQUE_HOST_LAYER2_202",
    "OPAQUE_CUSTOM_LAYER3_303",
  ]) {
    assert.ok(firstSys.includes(frag), `missing fragment: ${frag}`);
  }
  assert.ok(firstSys.indexOf("OPAQUE_SPEC_BASE_404") < firstSys.indexOf("OPAQUE_HOST_LAYER2_202"));
  assert.ok(firstSys.indexOf("OPAQUE_HOST_LAYER2_202") < firstSys.indexOf("OPAQUE_CUSTOM_LAYER3_303"));

  // Verify debug logs emit ONLY layer names and lengths, NEVER prompt content.
  const promptLogs = diagnostics.filter((d) => d.message.startsWith("[rotterdom.prompt]"));
  assert.ok(promptLogs.length > 0);
  for (const log of promptLogs) {
    assert.match(log.message, /layers=base:\d+B\/\d+c,host:\d+B\/\d+c,custom:\d+B\/\d+c/);
    for (const secret of ["OPAQUE_SPEC_BASE_404", "OPAQUE_HOST_LAYER2_202", "OPAQUE_CUSTOM_LAYER3_303"]) {
      assert.equal(log.message.includes(secret), false);
    }
  }

  // Between-turn replacement of customPrompt and explicit typed full_custom without broadening tools.
  plugin.setSessionPrompt("spec-e2e", { customPrompt: "OPAQUE_REPLACED_505" });
  plugin.sendMessage("spec-e2e", "next turn");
  plugin.pump("spec-e2e");
  const nextSys = requests.at(-1).messages[0].content;
  assert.ok(nextSys.includes("OPAQUE_HOST_LAYER2_202"));
  assert.ok(nextSys.includes("OPAQUE_REPLACED_505"));
  assert.equal(nextSys.includes("OPAQUE_CUSTOM_LAYER3_303"), false);

  plugin.setSessionPrompt("spec-e2e", { customPrompt: "OPAQUE_FULL_606", promptMode: "full_custom" });
  plugin.sendMessage("spec-e2e", "full custom turn");
  plugin.pump("spec-e2e");
  assert.equal(requests.at(-1).messages[0].content, "OPAQUE_FULL_606");
  assert.deepEqual(requests.at(-1).tools.map((t) => t.function.name), ["plugin:elevenlabs:voices"]);

  // 5. plugin.listModels() + plugin.onAgentCommand profile show (zero secrets) + Blueprint runAgentTask on unified loop.
  const listedModels = plugin.listModels();
  assert.equal(listedModels.some((m) => m.id === "fixture" && /32768 ctx/.test(m.description)), true);
  assert.equal(listedModels.some((m) => m.id === "jev-latest" && /decision-only, no tools/.test(m.description)), true);

  const cmdShow = plugin.onAgentCommand({ sessionId: "spec-e2e", verb: "profile", args: ["show", "coding"] });
  assert.ok("result" in cmdShow);
  assert.equal(cmdShow.result.includes("TOP_SECRET_EP"), false);
  assert.equal(cmdShow.result.includes("TOP_SECRET_JEV"), false);

  const taskRes = plugin.runAgentTask({
    runId: "unified-loop-task",
    tabId: "owner",
    workspaceId: "ws",
    profile: "coding",
    task: "summarize",
    input: "",
    timeoutMs: 5000,
    maxTokens: 1000,
    maxTurns: 3,
  });
  assert.equal(taskRes.status, "done");
  assert.deepEqual(taskRes.output, { ok: true });

  plugin.closeSession("spec-e2e");
});
