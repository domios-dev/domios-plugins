"use strict";
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

// rotterdom/src/plugin.ts
var plugin_exports = {};
__export(plugin_exports, {
  default: () => plugin_default
});
module.exports = __toCommonJS(plugin_exports);

// ../codeterm/packages/plugin-sdk/src/ioPrograms.ts
function* ioValue(request2) {
  return yield request2;
}
function defineProviderIo(source, io2) {
  const exports = { ...source };
  for (const key of Object.keys(source)) {
    const value = source[key];
    if (typeof value !== "function") continue;
    exports[key] = function(...args) {
      const result = value.apply(source, args);
      return result && typeof result.next === "function" ? io2().run(result) : result;
    };
  }
  return exports;
}
function* ioEncoded(steps) {
  return JSON.stringify(yield* steps);
}
function* ioResolve(value) {
  if (value && typeof value.next === "function") return yield* value;
  return value;
}
function* ioThen(steps, then) {
  return yield* ioResolve(then(yield* steps));
}

// shared/src/host-paths.ts
function stateDir(dataDir, pluginId) {
  if (!dataDir || !dataDir.trim()) throw new Error("Host data directory is unavailable");
  if (!/^[a-z][a-z0-9-]*$/.test(pluginId)) throw new Error("Invalid plugin id");
  return `${dataDir.replace(/[\\/]+$/, "")}/${pluginId}`;
}

// rotterdom/src/profiles.data.json
var profiles_data_default = {
  schemaVersion: 1,
  harnessBase: {
    defaultBasePrompt: "You are Rotterdom, the Domios-native harness. Complete the user's task using only the supplied structured tools and verified results.",
    toolGuidance: {
      withTools: "Issue structured calls only. Prose is not an executed action. Match each result to its call before continuing; report actual failures and uncertain effects without replaying them.",
      withoutTools: "No tools are available for this request. Answer without claiming actions or tool execution.",
      readFile: "Read relevant current files before making changes; keep discovery inside the approved project root.",
      writeOrEdit: "Prefer read_file, write_file, edit_file, glob, and search over shell for all file inspection and edits inside the project root. Read current content before editing; replacements must match exactly once.",
      shell: "Use shell only for commands (builds, tests, package installs, git, domios CLI), never to read or edit project files. Always include a short description explaining what the command does and why. Never use shell to bypass a refused structured action, and never run sleep/Start-Sleep or polling loops to wait for other agents.",
      domios: "Use Domios tools under the host-provided own-tab authority and approved targets. Follow the delivered Domios instructions; do not invent commands, override caller identity, or resend uncertain input or notifications. After spawning or messaging another agent, end your turn immediately \u2014 Domios wakes you automatically when reports or replies arrive; never sleep or poll.",
      external: "External plugin tools run through the authenticated Domios instance CLI under the owning plugin's own grants and policy. Never treat external tool errors as permission to bypass policy."
    }
  },
  profiles: [
    {
      id: "coding",
      displayName: "Coding",
      summary: "General coding and Domios task profile with workspace file, search, shell, and Domios tools.",
      harness: "rotterdom",
      source: "bundled",
      revision: 1,
      promptMode: "normal",
      systemPrompt: "Complete the coding task using the available file and search tools. Read current content before edits. Verify your changes and report the result.",
      context: {
        mode: "compact",
        compactThreshold: 0.8,
        keepRecentTurns: 4
      },
      tools: {
        policy: "default",
        allow: [
          "read_file",
          "glob",
          "search",
          "write_file",
          "edit_file",
          "shell",
          "identify",
          "tab_list",
          "plan_list",
          "mem_search",
          "blueprint_list",
          "tab_read",
          "agent_list",
          "agent_inspect",
          "plan_get",
          "mem_get",
          "tab_describe",
          "send",
          "plan_report",
          "report",
          "blueprint_input",
          "blueprint_stop",
          "agent_compact",
          "agent_spawn",
          "mem_save",
          "notify"
        ],
        deny: []
      },
      budgets: {
        tokens: 1e6,
        turns: 64,
        deadlineMs: 36e5
      }
    },
    {
      id: "reader",
      displayName: "Reader",
      summary: "Read-only workspace inspection profile limited to file reading and search.",
      harness: "rotterdom",
      source: "bundled",
      revision: 1,
      promptMode: "normal",
      readOnly: true,
      systemPrompt: "Read and explain the material requested by the user. Use only the supplied read and search tools.",
      context: {
        mode: "compact",
        compactThreshold: 0.8,
        keepRecentTurns: 4
      },
      tools: {
        policy: "default",
        allow: [
          "read_file",
          "glob",
          "search"
        ],
        deny: []
      },
      budgets: {
        tokens: 1e6,
        turns: 64,
        deadlineMs: 36e5
      }
    },
    {
      id: "domios-inspector",
      displayName: "Domios Inspector",
      summary: "Read-only Domios inspection profile limited to Domios read tools.",
      harness: "rotterdom",
      source: "bundled",
      revision: 1,
      promptMode: "normal",
      readOnly: true,
      systemPrompt: "Inspect Domios using the supplied read tools. Distinguish observations from assumptions and report your findings in your answer.",
      context: {
        mode: "compact",
        compactThreshold: 0.8,
        keepRecentTurns: 4
      },
      tools: {
        policy: "default",
        allow: [
          "identify",
          "tab_list",
          "plan_list",
          "mem_search",
          "blueprint_list",
          "tab_read",
          "agent_list",
          "agent_inspect",
          "plan_get",
          "mem_get"
        ],
        deny: []
      },
      budgets: {
        tokens: 1e6,
        turns: 64,
        deadlineMs: 36e5
      }
    },
    {
      id: "domios-operator",
      displayName: "Domios Operator",
      summary: "Scoped Domios operator profile restricted to approved target tabs, plans, and blueprints.",
      harness: "rotterdom",
      source: "bundled",
      revision: 1,
      promptMode: "normal",
      systemPrompt: "Operate Domios through the supplied scoped tools. Act only on the approved targets. Report each action's observable result.",
      context: {
        mode: "compact",
        compactThreshold: 0.8,
        keepRecentTurns: 4
      },
      tools: {
        policy: "default",
        allow: [
          "identify",
          "tab_list",
          "plan_list",
          "mem_search",
          "blueprint_list",
          "tab_read",
          "agent_list",
          "agent_inspect",
          "plan_get",
          "mem_get",
          "tab_describe",
          "send",
          "plan_report",
          "report",
          "blueprint_input",
          "blueprint_stop"
        ],
        deny: []
      },
      budgets: {
        tokens: 1e6,
        turns: 64,
        deadlineMs: 36e5
      },
      targets: {
        tabs: [],
        plans: [],
        blueprints: []
      }
    },
    {
      id: "limited",
      displayName: "Limited Context",
      summary: "Bounded sliding-window coding profile with zero summarization calls and pinned harness identity.",
      harness: "rotterdom",
      source: "bundled",
      revision: 1,
      promptMode: "normal",
      systemPrompt: "Complete the task concisely within the bounded context window using the available tools.",
      context: {
        mode: "limited",
        keepRecentTurns: 6,
        pinInitialUserTurn: true
      },
      tools: {
        policy: "default",
        allow: [
          "read_file",
          "glob",
          "search",
          "write_file",
          "edit_file",
          "shell",
          "identify",
          "tab_list",
          "plan_list",
          "mem_search",
          "blueprint_list",
          "tab_read",
          "agent_list",
          "agent_inspect",
          "plan_get",
          "mem_get"
        ],
        deny: []
      },
      budgets: {
        tokens: 1e6,
        turns: 64,
        deadlineMs: 36e5
      }
    }
  ]
};

// rotterdom/src/textCut.ts
var isHigh = (unit) => unit >= 55296 && unit <= 56319;
var isLow = (unit) => unit >= 56320 && unit <= 57343;
function headUnits(text, units) {
  if (units >= text.length) return text;
  const end = Math.max(0, Math.floor(units));
  return end > 0 && isHigh(text.charCodeAt(end - 1)) && isLow(text.charCodeAt(end)) ? text.slice(0, end - 1) : text.slice(0, end);
}
function tailUnits(text, units) {
  if (units >= text.length) return text;
  if (units <= 0) return "";
  const start = text.length - Math.floor(units);
  return isLow(text.charCodeAt(start)) && isHigh(text.charCodeAt(start - 1)) ? text.slice(start + 1) : text.slice(start);
}
var LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;
function wellFormed(text) {
  return text.replace(LONE_SURROGATE, "\uFFFD");
}
function utf8Length(text) {
  try {
    return unescape(encodeURIComponent(text)).length;
  } catch {
    return unescape(encodeURIComponent(wellFormed(text))).length;
  }
}
function mapStrings(value, fix) {
  if (typeof value === "string") return fix(value);
  if (Array.isArray(value)) return value.map((item) => mapStrings(item, fix));
  if (value && typeof value === "object") {
    const out = {};
    for (const [key, item] of Object.entries(value)) out[fix(key)] = mapStrings(item, fix);
    return out;
  }
  return value;
}
function wellFormedJson(body) {
  if (!/\\u[dD][89a-fA-F]/.test(body) && wellFormed(body) === body) return body;
  try {
    return JSON.stringify(mapStrings(JSON.parse(body), wellFormed));
  } catch {
    return wellFormed(body);
  }
}
function malformedBodyRejection(status, body) {
  if (status !== 400 && status !== 422 && status !== 500) return false;
  return /parse[_ ]error|json\.exception|surrogate|malformed|utf-?8|invalid (?:json|string|unicode|character|escape)|unexpected (?:token|character|end of)|(?:failed to|cannot|could not|unable to) parse/i.test(
    body ?? ""
  );
}
var CONTEXT_OVERFLOW_BODY_LIMIT = 4096;
var CONTEXT_OVERFLOW_PATTERN = /exceed_context_size_error|context_length_exceeded|exceeds (?:the )?(?:available )?context (?:size|length|window|limit)|max(?:imum)? context (?:length|size|window)|prompt is too long|input is too long|too many tokens|context (?:window|length|size|limit) exceeded/i;
function positiveSafeInt(value) {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : void 0;
}
function contextOverflowRejection(status, body) {
  if (status !== 400 && status !== 413 && status !== 422) return null;
  const sample = headUnits(body ?? "", CONTEXT_OVERFLOW_BODY_LIMIT);
  if (!sample) return null;
  let matched = false;
  let promptTokens;
  let contextTokens;
  try {
    const parsed = JSON.parse(sample);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      const errObj = parsed.error && typeof parsed.error === "object" && !Array.isArray(parsed.error) ? parsed.error : null;
      const source = errObj ?? parsed;
      const fields = [
        source.type,
        source.code,
        source.message,
        typeof parsed.error === "string" ? parsed.error : void 0
      ];
      for (const field of fields) {
        if (typeof field === "string" && CONTEXT_OVERFLOW_PATTERN.test(field)) {
          matched = true;
          break;
        }
      }
      if (matched) {
        promptTokens = positiveSafeInt(source.n_prompt_tokens);
        contextTokens = positiveSafeInt(source.n_ctx);
      }
    }
  } catch {
  }
  if (!matched && CONTEXT_OVERFLOW_PATTERN.test(sample)) {
    matched = true;
  }
  if (!matched) return null;
  return {
    status,
    ...promptTokens !== void 0 && contextTokens !== void 0 ? { promptTokens, contextTokens } : {}
  };
}
function formatContextOverflowReason(rejection) {
  if (rejection.promptTokens !== void 0 && rejection.contextTokens !== void 0) {
    return `Model server refused the request: prompt exceeds the server context limit (${rejection.promptTokens} > ${rejection.contextTokens} tokens, HTTP ${rejection.status}).`;
  }
  return `Model server refused the request: prompt exceeds the server context limit (HTTP ${rejection.status}).`;
}
var UNSAFE_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g;
function repairJsonBody(body) {
  let json;
  try {
    json = JSON.stringify(mapStrings(JSON.parse(body), (text) => wellFormed(text).replace(UNSAFE_CHARS, "")));
  } catch {
    return wellFormed(body).replace(UNSAFE_CHARS, "");
  }
  return json.replace(/[\u007F-\uFFFF]/g, (ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, "0")}`);
}

// rotterdom/src/specializations.ts
var ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
var BUILTIN_TOOL_RE = /^[a-z][a-z0-9_]{0,63}$/;
var PLUGIN_TOOL_RE = /^plugin:([a-z0-9][a-z0-9_-]{0,63}):([a-z0-9][a-z0-9_-]{0,63})$/;
var BLUEPRINT_TOOL_RE = /^blueprint:([a-z0-9][a-z0-9_.:/-]{0,127})$/;
var MCP_TOOL_RE = /^mcp:([a-z0-9][a-z0-9_.:-]{0,127})$/;
var PLUGIN_SOURCE_RE = /^plugin:([a-z0-9][a-z0-9_-]{0,63})$/;
var SECRET_FIELD_RE = /(?:^|_)secret(?:$|s?$)|apikey|api_key|password|authorization|credential|(?:^|auth|access|bearer|api|refresh|secret)_?token$/i;
var RESERVED_PLUGIN_SUBCOMMANDS = /* @__PURE__ */ new Set([
  "list",
  "install",
  "update",
  "update-system",
  "system-update",
  "remove",
  "channel",
  "get",
  "config",
  "settings",
  "validate",
  "export",
  "import",
  "receiver-target",
  "help"
]);
var RESERVED_BODY_FLAGS = /* @__PURE__ */ new Set(["--from-pad", "--from-file", "--stdin", "--"]);
var VERIFIED_PLUGIN_VERB_KEYS = /* @__PURE__ */ new Set(["plugin", "verb", "usage", "readOnly"]);
var SPECIALIZATION_KEYS = /* @__PURE__ */ new Set([
  "id",
  "harness",
  "source",
  "revision",
  "displayName",
  "summary",
  "basePrompt",
  "promptMode",
  "context",
  "tools",
  "pluginVerbs"
]);
var CONTEXT_KEYS = /* @__PURE__ */ new Set([
  "mode",
  "windowTokens",
  "compactThreshold",
  "reserveOutputTokens",
  "keepRecentTurns",
  "pinnedState",
  "pinInitialUserTurn",
  "compactInstructions"
]);
var TOOLS_KEYS = /* @__PURE__ */ new Set(["policy", "allow", "deny"]);
var IDENTITY_KEYS = /* @__PURE__ */ new Set(["tabId", "teamId", "cwd", "role"]);
var EDITABLE_PATCH_KEYS = /* @__PURE__ */ new Set([
  "displayName",
  "summary",
  "basePrompt",
  "systemPrompt",
  "customPrompt",
  "promptMode",
  "readOnly",
  "toolPolicy",
  "allow",
  "deny",
  "model",
  "context",
  "params",
  "budgets",
  "targets"
]);
var byteLength = utf8Length;
function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}
function assertAllowedKeys(obj, allowed, label) {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) throw new Error(`unknown ${label} field: ${key}`);
  }
}
function bundledHarnessBase() {
  return profiles_data_default.harnessBase;
}
function bundledProfileDefinitions() {
  return profiles_data_default.profiles.map((p) => {
    const { context: rawContext, ...rest } = p;
    return {
      ...rest,
      source: "bundled",
      promptMode: p.promptMode,
      ...rawContext ? { context: { ...rawContext } } : {},
      tools: {
        policy: p.tools.policy,
        allow: [...p.tools.allow],
        deny: [...p.tools.deny ?? []]
      },
      budgets: { ...p.budgets },
      ...p.targets ? {
        targets: Object.fromEntries(
          Object.entries(p.targets).map(([k, v]) => [k, [...v]])
        )
      } : {}
    };
  });
}
function parseExternalToolRef(name) {
  const plugin = PLUGIN_TOOL_RE.exec(name);
  if (plugin) {
    if (RESERVED_PLUGIN_SUBCOMMANDS.has(plugin[1])) return null;
    return { kind: "plugin", pluginId: plugin[1], verb: plugin[2], toolName: name };
  }
  const bp = BLUEPRINT_TOOL_RE.exec(name);
  if (bp) return { kind: "blueprint", ref: bp[1], toolName: name };
  const mcp = MCP_TOOL_RE.exec(name);
  if (mcp) return { kind: "mcp", name: mcp[1], toolName: name };
  return null;
}
function isValidToolEntry(name, allowWildcard = false) {
  if (typeof name !== "string" || !name) return false;
  if (allowWildcard && name === "*") return true;
  return BUILTIN_TOOL_RE.test(name) || parseExternalToolRef(name) !== null;
}
function isValidSpecializationSource(source) {
  if (typeof source !== "string") return false;
  return source === "bundled" || source === "team" || PLUGIN_SOURCE_RE.test(source);
}
function validateSessionIdentity(raw) {
  if (!isPlainObject(raw)) throw new Error("invalid session identity");
  assertAllowedKeys(raw, IDENTITY_KEYS, "identity");
  if (typeof raw.tabId !== "string" || !raw.tabId || raw.tabId.length > 256 || /[\x00-\x1f]/.test(raw.tabId)) {
    throw new Error("invalid identity tabId");
  }
  if (typeof raw.cwd !== "string" || !raw.cwd || byteLength(raw.cwd) > 4096 || /[\x00-\x1f]/.test(raw.cwd)) {
    throw new Error("invalid identity cwd");
  }
  if (raw.teamId !== void 0 && (typeof raw.teamId !== "string" || !raw.teamId || raw.teamId.length > 256 || /[\x00-\x1f]/.test(raw.teamId))) {
    throw new Error("invalid identity teamId");
  }
  if (raw.role !== void 0 && (typeof raw.role !== "string" || !raw.role || raw.role.length > 128 || /[\x00-\x1f]/.test(raw.role))) {
    throw new Error("invalid identity role");
  }
  return {
    tabId: raw.tabId,
    cwd: raw.cwd,
    ...raw.teamId !== void 0 ? { teamId: raw.teamId } : {},
    ...raw.role !== void 0 ? { role: raw.role } : {}
  };
}
function validateSpecializationContext(raw) {
  if (!isPlainObject(raw)) throw new Error("invalid specialization context");
  assertAllowedKeys(raw, CONTEXT_KEYS, "context");
  if (raw.mode !== "compact" && raw.mode !== "limited") {
    throw new Error("invalid context mode");
  }
  if (raw.windowTokens !== void 0 && (!Number.isSafeInteger(raw.windowTokens) || raw.windowTokens <= 0 || raw.windowTokens > 1e7)) {
    throw new Error("invalid context windowTokens");
  }
  if (raw.compactThreshold !== void 0 && (typeof raw.compactThreshold !== "number" || !Number.isFinite(raw.compactThreshold) || raw.compactThreshold <= 0 || raw.compactThreshold >= 1)) {
    throw new Error("invalid context compactThreshold");
  }
  if (raw.reserveOutputTokens !== void 0 && (!Number.isSafeInteger(raw.reserveOutputTokens) || raw.reserveOutputTokens <= 0 || raw.reserveOutputTokens > 1e7)) {
    throw new Error("invalid context reserveOutputTokens");
  }
  if (raw.windowTokens !== void 0 && raw.reserveOutputTokens !== void 0 && raw.reserveOutputTokens >= raw.windowTokens) {
    throw new Error("context reserveOutputTokens must be smaller than windowTokens");
  }
  if (raw.keepRecentTurns !== void 0 && (!Number.isSafeInteger(raw.keepRecentTurns) || raw.keepRecentTurns < 0)) {
    throw new Error("invalid context keepRecentTurns");
  }
  if (raw.pinnedState !== void 0 && (typeof raw.pinnedState !== "string" || byteLength(raw.pinnedState) > 32768)) {
    throw new Error("invalid context pinnedState");
  }
  if (raw.pinInitialUserTurn !== void 0 && typeof raw.pinInitialUserTurn !== "boolean") {
    throw new Error("invalid context pinInitialUserTurn");
  }
  if (raw.compactInstructions !== void 0 && (typeof raw.compactInstructions !== "string" || !raw.compactInstructions.trim() || raw.compactInstructions.includes("\0") || byteLength(raw.compactInstructions) > 4096)) {
    throw new Error("invalid context compactInstructions");
  }
  return raw;
}
function validateVerifiedPluginVerb(entry) {
  if (!isPlainObject(entry)) throw new Error("invalid verified plugin verb");
  assertAllowedKeys(entry, VERIFIED_PLUGIN_VERB_KEYS, "pluginVerb");
  if (typeof entry.plugin !== "string" || !ID_RE.test(entry.plugin) || RESERVED_PLUGIN_SUBCOMMANDS.has(entry.plugin)) {
    throw new Error("invalid plugin verb plugin id");
  }
  if (typeof entry.verb !== "string" || !ID_RE.test(entry.verb)) {
    throw new Error("invalid plugin verb name");
  }
  if (typeof entry.usage !== "string" || entry.usage.length > 512) {
    throw new Error("invalid plugin verb usage");
  }
  if (typeof entry.readOnly !== "boolean") {
    throw new Error("invalid plugin verb readOnly");
  }
  return {
    plugin: entry.plugin,
    verb: entry.verb,
    usage: entry.usage,
    readOnly: entry.readOnly
  };
}
function validateSpecialization(raw) {
  if (!isPlainObject(raw)) throw new Error("invalid specialization");
  assertAllowedKeys(raw, SPECIALIZATION_KEYS, "specialization");
  if (typeof raw.id !== "string" || !ID_RE.test(raw.id)) throw new Error("invalid specialization id");
  if (raw.harness !== "rotterdom") throw new Error(`unsupported specialization harness: ${String(raw.harness)}`);
  if (!isValidSpecializationSource(raw.source)) throw new Error(`invalid specialization source: ${String(raw.source)}`);
  if (raw.revision !== void 0 && (!Number.isSafeInteger(raw.revision) || raw.revision <= 0)) {
    throw new Error("invalid specialization revision");
  }
  if (raw.displayName !== void 0 && (typeof raw.displayName !== "string" || !raw.displayName || raw.displayName.length > 128)) {
    throw new Error("invalid specialization displayName");
  }
  if (raw.summary !== void 0 && (typeof raw.summary !== "string" || raw.summary.length > 1024)) {
    throw new Error("invalid specialization summary");
  }
  if (raw.basePrompt !== void 0 && (typeof raw.basePrompt !== "string" || byteLength(raw.basePrompt) > 128 * 1024)) {
    throw new Error("invalid specialization basePrompt");
  }
  if (raw.promptMode !== void 0 && raw.promptMode !== "normal" && raw.promptMode !== "full_custom") {
    throw new Error("invalid specialization promptMode");
  }
  if (raw.context !== void 0) validateSpecializationContext(raw.context);
  let allowTools = [];
  if (raw.tools !== void 0) {
    if (!isPlainObject(raw.tools)) throw new Error("invalid specialization tools");
    assertAllowedKeys(raw.tools, TOOLS_KEYS, "specialization.tools");
    if (raw.tools.policy !== "default" && raw.tools.policy !== "exclusive") {
      throw new Error("invalid specialization tools.policy");
    }
    if (!Array.isArray(raw.tools.allow) || raw.tools.allow.some((t) => !isValidToolEntry(t, false))) {
      throw new Error("invalid specialization tools.allow");
    }
    if (raw.tools.deny !== void 0 && (!Array.isArray(raw.tools.deny) || raw.tools.deny.some((t) => !isValidToolEntry(t, true)))) {
      throw new Error("invalid specialization tools.deny");
    }
    allowTools = raw.tools.allow;
  }
  let verifiedPluginVerbs = null;
  if (raw.pluginVerbs !== void 0) {
    if (!Array.isArray(raw.pluginVerbs)) throw new Error("invalid specialization pluginVerbs");
    verifiedPluginVerbs = /* @__PURE__ */ new Set();
    for (const item of raw.pluginVerbs) {
      const normalized = validateVerifiedPluginVerb(item);
      verifiedPluginVerbs.add(`plugin:${normalized.plugin}:${normalized.verb}`);
    }
  }
  for (const name of allowTools) {
    const ref = parseExternalToolRef(name);
    if (ref?.kind === "plugin" && (!verifiedPluginVerbs || !verifiedPluginVerbs.has(name))) {
      throw new Error(`unverified plugin tool in specialization: ${name}`);
    }
  }
  return raw;
}
function resolvePromptMode(sessionMode, specializationMode, profileDefault = "normal") {
  const mode = sessionMode ?? specializationMode ?? profileDefault;
  if (mode !== "normal" && mode !== "full_custom") throw new Error("invalid prompt mode");
  return mode;
}
var DEFAULT_FS_WRITERS = /* @__PURE__ */ new Set(["shell", "write_file", "edit_file"]);
function resolveEffectiveTools(input) {
  if (input.decisionOnly) return [];
  if (input.deny.includes("*")) return [];
  const denySet = new Set(input.deny);
  const fsWriters = input.filesystemWriters ?? DEFAULT_FS_WRITERS;
  const out = [];
  const seen = /* @__PURE__ */ new Set();
  for (const name of input.allow) {
    if (seen.has(name) || denySet.has(name)) continue;
    if (input.knownBuiltIns.has(name)) {
      if (input.readOnly && input.builtInWriters.has(name)) continue;
      if (input.rootWritable === false && fsWriters.has(name)) continue;
      const domios = input.domiosMeta?.get(name);
      if (domios) {
        if (domios.target && !input.targets?.[domios.target]?.length) continue;
        if (domios.effect === "write" && (input.rootWritable === false || denySet.has("shell"))) continue;
      }
      seen.add(name);
      out.push(name);
      continue;
    }
    const ref = parseExternalToolRef(name);
    if (!ref || ref.kind !== "plugin") continue;
    const verbDecl = input.pluginVerbs?.get(name);
    if (!verbDecl) continue;
    if (input.readOnly && !verbDecl.readOnly) continue;
    seen.add(name);
    out.push(name);
  }
  return out;
}
function indexPluginVerbs(entries) {
  const map = /* @__PURE__ */ new Map();
  if (!entries) return map;
  for (const raw of entries) {
    const desc = validateVerifiedPluginVerb(raw);
    map.set(`plugin:${desc.plugin}:${desc.verb}`, desc);
  }
  return map;
}
function externalToolOpenAiSpec(name, verbDecl) {
  const ref = parseExternalToolRef(name);
  if (!ref || ref.kind !== "plugin") throw new Error(`unsupported external tool schema: ${name}`);
  const description = verbDecl?.usage ? `Invoke installed Domios plugin '${ref.pluginId}' verb '${ref.verb}' (${verbDecl.usage}) under the owning plugin's grants and policy.` : `Invoke installed Domios plugin '${ref.pluginId}' verb '${ref.verb}' under the owning plugin's grants and policy.`;
  return {
    type: "function",
    function: {
      name,
      description,
      parameters: {
        type: "object",
        properties: {
          args: {
            type: "array",
            items: { type: "string" },
            description: "Positional or flag arguments passed directly as argv to the owning plugin."
          },
          body: {
            type: "string",
            description: "Optional payload delivered on stdin via --from-pad -."
          }
        },
        required: [],
        additionalProperties: false
      }
    }
  };
}
function assertSafePluginArg(value, label) {
  if (value.includes("\0") || value.length > 32768) {
    throw new Error(`invalid external tool argument: ${label}`);
  }
  if (RESERVED_BODY_FLAGS.has(value) || value.startsWith("--from-pad=") || value.startsWith("--from-file=") || value.startsWith("--stdin=")) {
    throw new Error(`forbidden body-source flag in external tool argument: ${label}`);
  }
  return value;
}
function buildExternalPluginArgs(toolName, rawArgs) {
  const ref = parseExternalToolRef(toolName);
  if (!ref || ref.kind !== "plugin") throw new Error(`unsupported external tool: ${toolName}`);
  if (!isPlainObject(rawArgs)) throw new Error("arguments must be an object");
  for (const key of Object.keys(rawArgs)) {
    if (key !== "args" && key !== "body") throw new Error(`unknown external tool argument: ${key}`);
  }
  const args = ["--json", "plugin", ref.pluginId, ref.verb];
  let stdin;
  if (rawArgs.args !== void 0) {
    if (!Array.isArray(rawArgs.args) || rawArgs.args.length > 64) throw new Error("invalid args array");
    for (const item of rawArgs.args) {
      if (typeof item !== "string") throw new Error("external tool args must be strings");
      args.push(assertSafePluginArg(item, "args"));
    }
  }
  if (rawArgs.body !== void 0) {
    if (typeof rawArgs.body !== "string" || rawArgs.body.includes("\0") || rawArgs.body.length > 32768) {
      throw new Error("invalid body argument");
    }
    args.push("--from-pad", "-");
    stdin = rawArgs.body;
  }
  return stdin === void 0 ? { args } : { args, stdin };
}
function assertNoSecretFields(value, path = "payload") {
  if (!value || typeof value !== "object") return;
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) assertNoSecretFields(value[i], `${path}[${i}]`);
    return;
  }
  for (const [key, entry] of Object.entries(value)) {
    if (SECRET_FIELD_RE.test(key)) throw new Error(`secret fields are forbidden in profile data: ${path}.${key}`);
    assertNoSecretFields(entry, `${path}.${key}`);
  }
}
function validateProfileRevisionPatch(current, rawPatch, knownBuiltIns) {
  if (current.source !== "user") {
    throw new Error(`cannot modify ${current.source} profile; only user profiles are editable`);
  }
  if (!isPlainObject(rawPatch)) throw new Error("profile update payload must be an object");
  assertNoSecretFields(rawPatch);
  assertAllowedKeys(rawPatch, EDITABLE_PATCH_KEYS, "profile update");
  if (!Object.keys(rawPatch).length) throw new Error("empty profile update");
  const patch = rawPatch;
  if (patch.displayName !== void 0 && (typeof patch.displayName !== "string" || !patch.displayName || patch.displayName.length > 128)) {
    throw new Error("invalid displayName");
  }
  if (patch.summary !== void 0 && (typeof patch.summary !== "string" || patch.summary.length > 1024)) {
    throw new Error("invalid summary");
  }
  for (const field of ["basePrompt", "systemPrompt", "customPrompt"]) {
    const val = patch[field];
    if (val !== void 0 && (typeof val !== "string" || byteLength(val) > 256 * 1024)) {
      throw new Error(`invalid ${field}`);
    }
  }
  if (patch.promptMode !== void 0 && patch.promptMode !== "normal" && patch.promptMode !== "full_custom") {
    throw new Error("invalid promptMode");
  }
  if (patch.readOnly !== void 0) {
    if (typeof patch.readOnly !== "boolean") throw new Error("invalid readOnly");
    if (current.readOnly && patch.readOnly === false) {
      throw new Error("privilege broadening refused: cannot disable readOnly");
    }
  }
  if (patch.toolPolicy !== void 0) {
    if (patch.toolPolicy !== "default" && patch.toolPolicy !== "exclusive") throw new Error("invalid toolPolicy");
    if (current.toolPolicy === "exclusive" && patch.toolPolicy === "default") {
      throw new Error("privilege broadening refused: cannot widen exclusive toolPolicy");
    }
  }
  if (patch.allow !== void 0) {
    if (!Array.isArray(patch.allow) || patch.allow.some((t) => typeof t !== "string" || !isValidToolEntry(t, false))) {
      throw new Error("invalid allow list");
    }
    const existingAllow = new Set(current.allow);
    for (const tool of patch.allow) {
      if (!existingAllow.has(tool)) {
        throw new Error(`privilege broadening refused: cannot add tool '${tool}'`);
      }
      if (!knownBuiltIns.has(tool) && !parseExternalToolRef(tool)) {
        throw new Error(`unknown tool in allow list: ${tool}`);
      }
    }
  }
  if (patch.deny !== void 0) {
    if (!Array.isArray(patch.deny) || patch.deny.some((t) => typeof t !== "string" || !isValidToolEntry(t, true))) {
      throw new Error("invalid deny list");
    }
    const nextDeny = new Set(patch.deny);
    for (const existing of current.deny) {
      if (!nextDeny.has(existing)) {
        throw new Error(`privilege broadening refused: cannot remove denied tool '${existing}'`);
      }
    }
  }
  if (patch.context !== void 0) validateSpecializationContext(patch.context);
  if (patch.budgets !== void 0) {
    if (!isPlainObject(patch.budgets)) throw new Error("invalid budgets");
    const limits = {
      tokens: current.budgets.tokens,
      turns: current.budgets.turns,
      deadlineMs: current.budgets.deadlineMs
    };
    for (const [k, v] of Object.entries(patch.budgets)) {
      if (!(k in limits)) throw new Error(`unknown budget field: ${k}`);
      if (typeof v !== "number" || !Number.isInteger(v) || v <= 0) throw new Error(`invalid ${k} budget`);
      if (v > limits[k]) throw new Error(`privilege broadening refused: cannot increase ${k} budget`);
    }
  }
  if (patch.params !== void 0) {
    if (!isPlainObject(patch.params)) throw new Error("invalid params");
    for (const [key, value] of Object.entries(patch.params)) {
      if (key === "enable_thinking") {
        if (typeof value !== "boolean") throw new Error("invalid thinking parameter");
        continue;
      }
      if (!["temperature", "top_p", "seed"].includes(key) || typeof value !== "number" || !Number.isFinite(value) || key === "temperature" && (value < 0 || value > 2) || key === "top_p" && (value < 0 || value > 1) || key === "seed" && !Number.isInteger(value)) {
        throw new Error("invalid sampling parameter");
      }
    }
  }
  if (patch.targets !== void 0) {
    if (!isPlainObject(patch.targets)) throw new Error("invalid targets");
    const allowedKinds = /* @__PURE__ */ new Set(["tabs", "plans", "blueprints", "providers", "memoryAreas"]);
    for (const [kind, values] of Object.entries(patch.targets)) {
      if (!allowedKinds.has(kind)) throw new Error(`unknown target kind: ${kind}`);
      if (!Array.isArray(values) || values.length > 128 || values.some((v) => typeof v !== "string" || !v || v.startsWith("-") || /[\x00-\x1f]/.test(v))) {
        throw new Error(`invalid target list: ${kind}`);
      }
      const existingTargets = current.targets?.[kind] ?? [];
      const existingSet = new Set(existingTargets);
      for (const v of values) {
        if (!existingSet.has(v)) {
          throw new Error(`privilege broadening refused: cannot add target '${v}' to ${kind}`);
        }
      }
    }
  }
  if (patch.model !== void 0 && (typeof patch.model !== "string" || !patch.model || patch.model.length > 256)) {
    throw new Error("invalid model");
  }
  return patch;
}
function* revisionsFilePath() {
  const manifest = host.manifestJson();
  const pluginId = manifest ? JSON.parse(manifest).id : null;
  if (typeof pluginId !== "string" || !/^[a-z0-9_-]{1,64}$/.test(pluginId)) {
    throw new Error("Host plugin identity is unavailable");
  }
  const dir = stateDir(host.dataDir(), pluginId);
  if (!dir || !(yield* host.io.fs.makeDirs(dir))) throw new Error("profile revision directory unavailable");
  return `${dir}/profile-revisions.json`;
}
function* loadProfileRevisions() {
  const file = yield* revisionsFilePath();
  const raw = yield* host.io.fs.readFile(file);
  if (raw === null) return {};
  const parsed = JSON.parse(raw);
  if (!isPlainObject(parsed)) throw new Error("invalid profile revisions store");
  return parsed;
}
function mergeEditableProfilePatch(prev, next) {
  if (!prev) return { ...next };
  return {
    ...prev,
    ...next,
    ...prev.params || next.params ? { params: { ...prev.params ?? {}, ...next.params ?? {} } } : {},
    ...prev.budgets || next.budgets ? { budgets: { ...prev.budgets ?? {}, ...next.budgets ?? {} } } : {},
    ...prev.targets || next.targets ? { targets: { ...prev.targets ?? {}, ...next.targets ?? {} } } : {}
  };
}
function* saveProfileRevision(record) {
  const file = yield* revisionsFilePath();
  const lock = yield* host.io.fs.lockFile(file);
  if (!lock) throw new Error("profile revision lock unavailable");
  try {
    const raw = yield* host.io.fs.readFile(file);
    const all = raw === null ? {} : JSON.parse(raw);
    const prior = all[record.id];
    all[record.id] = {
      ...record,
      patch: mergeEditableProfilePatch(prior?.patch, record.patch)
    };
    if (!(yield* host.io.fs.writeFileAtomic(file, JSON.stringify(all)))) {
      throw new Error("profile revision persistence failed");
    }
  } finally {
    yield* host.io.fs.unlockFile(lock);
  }
}

// rotterdom/src/toolspec.ts
var TOOL_SPECS = [
  {
    name: "shell",
    description: "Run a shell command in the profile root (or root-relative cwd). Always pass a short description of what and why. Never use sleep, Start-Sleep, or polling loops to wait for other agents or replies \u2014 end your turn instead so Domios wakes you when they arrive. Do not use shell for file reads/writes/edits inside the project root; use read_file, write_file, edit_file, glob, or search instead.",
    required: ["command"],
    optional: ["description", "cwd", "timeout_ms"],
    types: { timeout_ms: "integer" },
    effect: "write"
  },
  {
    name: "read_file",
    description: "Read a bounded UTF-8 file under the profile root or your own agent pad (`pad:<name>` or `<padDir>/<name>`). Use optional 1-indexed offset and limit to read a specific line range with line numbers.",
    required: ["path"],
    optional: ["offset", "limit", "numbered"],
    types: { offset: "integer", limit: "integer", numbered: "boolean" },
    effect: "read"
  },
  {
    name: "write_file",
    description: "Create or replace a file under the profile root or your own agent pad (`pad:<name>` or `<padDir>/<name>`). Prefer this over shell for creating or rewriting files. Keep each write_file payload compact (split large batches or scripts into smaller files instead of one huge tool call). Optional expected checks current content before writing.",
    required: ["path", "content"],
    optional: ["expected"],
    effect: "write"
  },
  {
    name: "edit_file",
    description: "Edit a file under the profile root or your own agent pad atomically. Pass either {old, new, replace_all?} for a single replacement or {edits: [{old, new, replace_all?}]} for multiple replacements in one call. Prefer this over shell.",
    required: ["path"],
    optional: ["old", "new", "replace_all", "edits", "expected"],
    types: { replace_all: "boolean", edits: "edits" },
    effect: "write"
  },
  { name: "glob", description: "List files matching a root-relative glob (*, **, ?).", required: ["pattern"], effect: "read" },
  {
    name: "search",
    description: "Search root-confined files for literal text or a regular expression (regex: true), with optional glob pattern, case_insensitive, and context lines (0-5).",
    required: ["text"],
    optional: ["pattern", "regex", "case_insensitive", "context"],
    types: { regex: "boolean", case_insensitive: "boolean", context: "integer" },
    effect: "read"
  },
  { name: "identify", description: "Identify this Domios instance.", required: [], effect: "read", domios: true },
  { name: "tab_list", description: "List Domios tabs.", required: [], effect: "read", domios: true },
  { name: "plan_list", description: "List Domios plans in this workspace.", required: [], effect: "read", domios: true },
  { name: "mem_search", description: "Search Domios memory.", required: ["query"], effect: "read", domios: true },
  { name: "blueprint_list", description: "List this caller's Blueprints.", required: [], effect: "read", domios: true },
  { name: "tab_read", description: "Read a profile-approved tab.", required: ["tab"], effect: "read", domios: true, target: "tabs" },
  { name: "tab_describe", description: "Describe a profile-approved tab.", required: ["tab", "description"], effect: "write", domios: true, target: "tabs" },
  { name: "send", description: "Send a message to a profile-approved agent tab. After sending, end your turn to wait for the reply \u2014 never sleep or poll.", required: ["tab", "text"], effect: "write", domios: true, target: "tabs" },
  { name: "plan_report", description: "Report to a profile-approved plan.", required: ["plan", "text"], effect: "write", domios: true, target: "plans" },
  { name: "report", description: "Report to this agent's assigned parent and task.", required: ["text"], effect: "write", domios: true },
  { name: "blueprint_input", description: "Submit text to a profile-approved Blueprint.", required: ["blueprint", "text"], effect: "write", domios: true, target: "blueprints" },
  { name: "blueprint_stop", description: "Stop a profile-approved Blueprint.", required: ["blueprint"], effect: "write", domios: true, target: "blueprints" },
  { name: "agent_list", description: "Read this caller's durable agent ledger.", required: [], effect: "read", domios: true },
  { name: "agent_inspect", description: "Inspect one approved agent tab.", required: ["tab"], effect: "read", domios: true, target: "tabs" },
  { name: "agent_compact", description: "Request compaction of an approved agent tab. Daemon authority still applies.", required: ["tab"], effect: "write", domios: true, target: "tabs" },
  { name: "agent_spawn", description: "Spawn an approved provider in this caller's workspace with an exact task and description. After spawning, end your turn \u2014 Domios delivers the worker's report into your next turn; never sleep or poll.", required: ["provider", "task", "description"], optional: ["model"], effect: "write", domios: true, target: "providers" },
  { name: "plan_get", description: "Read a profile-approved Domios plan.", required: ["plan"], effect: "read", domios: true, target: "plans" },
  { name: "mem_get", description: "Read one memory item available to this caller.", required: ["id"], effect: "read", domios: true },
  { name: "mem_save", description: "Save an explicitly requested fact or note in an approved memory area.", required: ["kind", "area", "title", "text"], effect: "write", domios: true, target: "memoryAreas", values: { kind: ["fact", "note"] } },
  { name: "notify", description: "Notify this caller's owner with an approved message. An uncertain outcome must never be retried.", required: ["title", "text"], optional: ["level", "severity"], effect: "write", domios: true, values: { level: ["verbose", "action_needed", "failure"], severity: ["info", "warning", "error"] } }
];
var BUILTIN_TOOL_NAMES = new Set(TOOL_SPECS.map((t) => t.name));
var BUILTIN_WRITER_NAMES = new Set(TOOL_SPECS.filter((t) => t.effect === "write").map((t) => t.name));
function checkToolArgs(name, raw) {
  const spec = TOOL_SPECS.find((t) => t.name === name);
  if (!spec) throw new Error(`unknown tool: ${name}`);
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("arguments must be an object");
  const args = raw;
  const allowedKeys = [...spec.required, ...spec.optional || []];
  for (const key of Object.keys(args)) {
    if (!allowedKeys.includes(key)) throw new Error(`invalid argument: ${key}`);
    const kind = spec.types?.[key] ?? "string";
    const val = args[key];
    if (kind === "string") {
      if (typeof val !== "string") throw new Error(`invalid argument: ${key}`);
      const limit = ["content", "expected", "old", "new"].includes(key) ? 128 * 1024 : key === "query" ? 4096 : 32768;
      if (val.length > limit || val.includes("\0")) throw new Error(`argument exceeds limit: ${key}`);
      if (spec.values?.[key] && !spec.values[key].includes(val)) throw new Error(`invalid ${key}`);
    } else if (kind === "integer") {
      if (typeof val !== "number" || !Number.isInteger(val)) throw new Error(`invalid argument: ${key}`);
    } else if (kind === "boolean") {
      if (typeof val !== "boolean") throw new Error(`invalid argument: ${key}`);
    } else if (kind === "edits") {
      if (!Array.isArray(val) || val.length === 0 || val.length > 64) throw new Error(`invalid argument: ${key}`);
      for (const item of val) {
        if (!item || typeof item !== "object" || Array.isArray(item)) throw new Error(`invalid argument: ${key}`);
        const op = item;
        for (const k of Object.keys(op)) {
          if (!["old", "new", "replace_all"].includes(k)) throw new Error(`invalid argument: ${key}.${k}`);
        }
        if (typeof op.old !== "string" || typeof op.new !== "string") throw new Error(`invalid argument: ${key}`);
        if (op.replace_all !== void 0 && typeof op.replace_all !== "boolean") throw new Error(`invalid argument: ${key}.replace_all`);
        if (op.old.length > 128 * 1024 || op.new.length > 128 * 1024 || op.old.includes("\0") || op.new.includes("\0")) {
          throw new Error(`argument exceeds limit: ${key}`);
        }
      }
    }
  }
  for (const key of spec.required) {
    if (args[key] === void 0) throw new Error(`missing argument: ${key}`);
  }
  if (name === "edit_file") {
    const hasSingle = typeof args.old === "string" && typeof args.new === "string";
    const hasBatch = Array.isArray(args.edits) && args.edits.length > 0;
    if (!hasSingle && !hasBatch) throw new Error("missing argument: old/new or edits");
    if (hasSingle && hasBatch) throw new Error("invalid argument: pass either old/new or edits, not both");
  }
  return args;
}
function paramSchema(spec, key) {
  const kind = spec.types?.[key] ?? "string";
  if (kind === "integer") return { type: "integer" };
  if (kind === "boolean") return { type: "boolean" };
  if (kind === "edits") {
    return {
      type: "array",
      items: {
        type: "object",
        properties: {
          old: { type: "string" },
          new: { type: "string" },
          replace_all: { type: "boolean" }
        },
        required: ["old", "new"],
        additionalProperties: false
      }
    };
  }
  return { type: "string", ...spec.values?.[key] ? { enum: spec.values[key] } : {} };
}
function openAiTools(names, profile) {
  const verbMap = indexPluginVerbs(profile?.pluginVerbs);
  const out = [];
  for (const spec of TOOL_SPECS) {
    if (!names.includes(spec.name)) continue;
    out.push({
      type: "function",
      function: {
        name: spec.name,
        description: spec.description,
        parameters: {
          type: "object",
          properties: Object.fromEntries(
            [...spec.required, ...spec.optional || []].map((k) => [k, paramSchema(spec, k)])
          ),
          required: spec.required,
          additionalProperties: false
        }
      }
    });
  }
  for (const name of names) {
    if (BUILTIN_TOOL_NAMES.has(name)) continue;
    const ref = parseExternalToolRef(name);
    if (ref?.kind === "plugin") {
      out.push(externalToolOpenAiSpec(name, verbMap.get(name)));
    }
  }
  return out;
}
function isEffectful(name, profile) {
  const builtIn = TOOL_SPECS.find((tool) => tool.name === name);
  if (builtIn) return builtIn.effect === "write";
  const ref = parseExternalToolRef(name);
  if (ref?.kind === "plugin") {
    const verb = indexPluginVerbs(profile?.pluginVerbs).get(name);
    return verb ? !verb.readOnly : true;
  }
  return false;
}
function canonicalToolArgs(name, raw, ownTabId) {
  const args = { ...checkToolArgs(name, raw) };
  if (name === "notify") {
    args.level || (args.level = "verbose");
    args.severity || (args.severity = "info");
  }
  const spec = TOOL_SPECS.find((tool) => tool.name === name);
  if (spec?.target === "tabs" && args.tab === "self" && ownTabId) args.tab = ownTabId;
  return Object.fromEntries(Object.keys(args).sort().map((key) => [key, args[key]]));
}

// rotterdom/src/prompt.ts
var byteLength2 = utf8Length;
function withPromptSettings(profile, settings2) {
  const next = { ...profile, ...settings2 };
  if (next.promptMode !== void 0 && next.promptMode !== "normal" && next.promptMode !== "full_custom") {
    throw new Error("invalid prompt mode");
  }
  for (const fragment of [next.basePrompt, next.systemPrompt, next.hostContext, next.customPrompt]) {
    if (fragment !== void 0 && (typeof fragment !== "string" || byteLength2(fragment) > 256 * 1024)) {
      throw new Error("system context exceeds limit");
    }
  }
  return next;
}
function buildIdentityLine(profile) {
  const tab = profile.identity?.tabId ?? profile.ownTab?.id ?? "unbound task";
  const cwd = profile.identity?.cwd ?? profile.root;
  const parts = [`Harness: Rotterdom.`, `Domios tab: ${tab}.`];
  if (profile.identity?.teamId) parts.push(`Team: ${profile.identity.teamId}.`);
  if (profile.identity?.role) parts.push(`Role: ${profile.identity.role}.`);
  parts.push(`Project root: ${cwd}.`, `Model: ${profile.model}.`);
  return parts.join(" ");
}
function buildPolicyLine(profile) {
  const policyMode = profile.toolPolicy ?? "default";
  const access = profile.readOnly ? "read-only" : "read-write";
  return `Policy: mode=${policyMode}, access=${access}, budgets=(tokens=${profile.budgets.tokens}, turns=${profile.budgets.turns}, deadlineMs=${profile.budgets.deadlineMs}).`;
}
function composedPrompt(profile, offered) {
  profile = withPromptSettings(profile, {});
  const custom = profile.customPrompt ?? profile.systemPrompt;
  if (profile.promptMode === "full_custom") {
    const fullText = profile.customPrompt ?? profile.basePrompt ?? profile.systemPrompt;
    const layer = {
      name: "full_custom",
      bytes: byteLength2(fullText),
      chars: fullText.length,
      text: fullText
    };
    return { text: fullText, layers: [layer] };
  }
  const projectContext = typeof profile.context === "string" ? profile.context : "";
  const cwd = profile.identity?.cwd ?? profile.root;
  if (byteLength2(profile.systemPrompt) > 256 * 1024 || byteLength2(cwd) > 4096 || byteLength2(projectContext) > 16384) {
    throw new Error("system context exceeds limit");
  }
  const harnessBase = bundledHarnessBase();
  const guidance = harnessBase.toolGuidance;
  const builtInTools = TOOL_SPECS.filter((tool) => offered.includes(tool.name));
  const verbMap = indexPluginVerbs(profile.pluginVerbs);
  const externalTools = offered.filter((name) => parseExternalToolRef(name)?.kind === "plugin");
  const lines = [
    profile.basePrompt !== void 0 ? profile.basePrompt : harnessBase.defaultBasePrompt,
    buildIdentityLine(profile),
    buildPolicyLine(profile)
  ];
  if (builtInTools.length || externalTools.length) {
    const toolEntries = [
      ...builtInTools.map((tool) => `${tool.name}: ${tool.description}`),
      ...externalTools.map((name) => {
        const verb = verbMap.get(name);
        return verb?.usage ? `${name}: External plugin verb (${verb.usage}).` : `${name}: External plugin verb executed under the owning plugin's grants.`;
      })
    ];
    lines.push("Available tools:", ...toolEntries);
    lines.push(guidance.withTools);
  } else {
    lines.push(guidance.withoutTools);
  }
  if (offered.includes("read_file")) lines.push(guidance.readFile);
  if (offered.includes("write_file") || offered.includes("edit_file")) lines.push(guidance.writeOrEdit);
  if (offered.includes("shell")) {
    lines.push(guidance.shell);
    if (typeof host !== "undefined" && typeof host.platform === "function" && host.platform() === "windows") {
      lines.push(
        "Shell environment: Windows PowerShell 5.1 (not bash, not PowerShell 7). Do not use `&&` or `||` command chaining \u2014 use `;` and check `$LASTEXITCODE` or `$?`. Use PowerShell cmdlets instead of POSIX-only utilities (`head -n`, `tail -n`, `rm -rf`, `grep`)."
      );
    }
  }
  if (builtInTools.some((tool) => tool.domios)) lines.push(guidance.domios);
  if (externalTools.length) lines.push(guidance.external);
  if (projectContext) lines.push("Approved project context:", projectContext);
  const base = lines.join("\n\n");
  const fragments = [
    { name: "base", text: base },
    ...profile.hostContext === void 0 ? [] : [{ name: "host", text: profile.hostContext }],
    { name: "custom", text: custom }
  ];
  const text = fragments.map((fragment) => fragment.text).join("\n\n");
  if (byteLength2(text) > 288 * 1024) throw new Error("composed prompt exceeds limit");
  return {
    text,
    layers: fragments.map((fragment) => ({
      name: fragment.name,
      bytes: byteLength2(fragment.text),
      chars: fragment.text.length,
      text: fragment.text
    }))
  };
}

// rotterdom/src/profiles.ts
function predefinedProfiles(endpoint, model, root) {
  return bundledProfileDefinitions().map((def) => ({
    id: def.id,
    name: def.displayName,
    summary: def.summary,
    source: "bundled",
    revision: def.revision,
    endpoint,
    model,
    root,
    ...def.basePrompt !== void 0 ? { basePrompt: def.basePrompt } : {},
    systemPrompt: def.systemPrompt,
    promptMode: def.promptMode,
    ...def.context !== void 0 ? { context: { ...def.context } } : {},
    toolPolicy: def.tools.policy,
    allow: [...def.tools.allow],
    deny: [...def.tools.deny ?? []],
    ...def.readOnly !== void 0 ? { readOnly: def.readOnly } : {},
    budgets: { ...def.budgets },
    ...def.targets ? { targets: { ...def.targets } } : {}
  }));
}

// rotterdom/src/providers/types.ts
function validateEndpointUrl(baseUrl) {
  if (typeof baseUrl !== "string" || !/^https?:\/\/[^\s?#]+$/.test(baseUrl) || /\/\/[^/]*@/.test(baseUrl)) {
    throw new Error("invalid endpoint URL");
  }
  return baseUrl.replace(/\/+$/, "");
}
function buildEndpointRequest(endpoint, path, key) {
  const base = validateEndpointUrl(endpoint.baseUrl);
  const suffix = path ? path.startsWith("/") ? path : `/${path}` : "";
  return {
    url: `${base}${suffix}`,
    headers: {
      "content-type": "application/json",
      ...key ? { authorization: `Bearer ${key}` } : {}
    }
  };
}
function* resolveEndpointKey(endpoint) {
  const key = endpoint.secret ? yield* ioValue({ op: "secretGet", name: endpoint.secret }) : null;
  if (endpoint.secret && !key) throw new Error("endpoint secret unavailable");
  return key;
}
function positiveInt(value) {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : null;
}
function extractContextWindow(raw) {
  const meta = raw.meta;
  if (meta && typeof meta === "object" && !Array.isArray(meta)) {
    const parsed = positiveInt(meta.n_ctx);
    if (parsed !== null) return parsed;
  }
  for (const field of ["n_ctx", "context_length", "max_context_length", "max_model_len"]) {
    const parsed = positiveInt(raw[field]);
    if (parsed !== null) return parsed;
  }
  return null;
}
function extractMaxOutputTokens(raw) {
  for (const field of ["max_output_tokens", "max_completion_tokens"]) {
    const parsed = positiveInt(raw[field]);
    if (parsed !== null) return parsed;
  }
  return null;
}
function propsUrlForEndpoint(baseUrl) {
  const base = validateEndpointUrl(baseUrl);
  const root = base.replace(/\/v1$/i, "");
  return `${root}/props`;
}
function parseEndpointPropsVision(body) {
  try {
    const parsed = JSON.parse(body || "{}");
    if (typeof parsed?.modalities?.vision === "boolean") {
      return parsed.modalities.vision;
    }
    return null;
  } catch {
    return null;
  }
}
function parseDiscoveredModelsPayload(body) {
  try {
    const parsed = JSON.parse(body || "{}");
    if (!Array.isArray(parsed.data)) return null;
    const seen = /* @__PURE__ */ new Set();
    const out = [];
    for (const entry of parsed.data) {
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
      const item = entry;
      if (typeof item.id !== "string" || !item.id || seen.has(item.id)) continue;
      seen.add(item.id);
      const displayName = typeof item.name === "string" && item.name ? item.name : item.id;
      const contextWindow = extractContextWindow(item);
      const maxOutputTokens = extractMaxOutputTokens(item);
      const capabilities = {};
      if (typeof item.supports_tools === "boolean") capabilities.toolCalls = item.supports_tools;
      if (typeof item.supports_streaming === "boolean") capabilities.streaming = item.supports_streaming;
      if (typeof item.supports_reasoning === "boolean") capabilities.reasoning = item.supports_reasoning;
      if (typeof item.supports_vision === "boolean") capabilities.vision = item.supports_vision;
      if (typeof item.vision === "boolean") capabilities.vision = item.vision;
      const rawModalities = item.modalities;
      if (rawModalities && typeof rawModalities === "object" && !Array.isArray(rawModalities)) {
        const m = rawModalities;
        if (typeof m.vision === "boolean") capabilities.vision = m.vision;
      }
      const rawCaps = item.capabilities;
      if (rawCaps && typeof rawCaps === "object" && !Array.isArray(rawCaps)) {
        const c = rawCaps;
        if (typeof c.toolCalls === "boolean") capabilities.toolCalls = c.toolCalls;
        if (typeof c.tool_calls === "boolean") capabilities.toolCalls = c.tool_calls;
        if (typeof c.streaming === "boolean") capabilities.streaming = c.streaming;
        if (typeof c.reasoning === "boolean") capabilities.reasoning = c.reasoning;
        if (typeof c.vision === "boolean") capabilities.vision = c.vision;
      }
      out.push({
        id: item.id,
        displayName,
        contextWindow,
        ...maxOutputTokens !== null ? { maxOutputTokens } : {},
        ...Object.keys(capabilities).length ? { capabilities } : {},
        ...typeof item.group === "string" && item.group ? { group: item.group } : {},
        ...typeof item.description === "string" && item.description ? { description: item.description } : {}
      });
    }
    return out;
  } catch {
    return null;
  }
}
function declarationId(entry) {
  return typeof entry === "string" ? entry : entry.id;
}

// rotterdom/src/providers/decisionValidation.ts
var SUM_TOLERANCE = 1e-6;
function isValidProbability(value) {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1;
}
function isNonNegSafeInt(value) {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}
function validateDecisionQuestion(question) {
  if (!question || typeof question !== "object") throw new Error("invalid decision question");
  if (question.type === "choice") {
    if (!question.options || typeof question.options !== "object" || Array.isArray(question.options)) {
      throw new Error("invalid choice options");
    }
    if (!Object.keys(question.options).length) throw new Error("empty decision options");
    return;
  }
  if (question.type === "score") {
    if (!Array.isArray(question.levels) || !question.levels.length) {
      throw new Error("empty score levels");
    }
    return;
  }
  if (question.type === "noul") {
    if (question.criteria != null) {
      if (typeof question.criteria !== "object" || typeof question.criteria.true !== "string" || typeof question.criteria.false !== "string") {
        throw new Error("invalid noul criteria");
      }
    }
    return;
  }
  throw new Error("unknown decision primitive");
}
function validateDecisionQuestions(questions) {
  const entries = Object.entries(questions);
  if (!entries.length) throw new Error("empty decision questions");
  for (const [name, spec] of entries) {
    if (!name || !spec || typeof spec.instructions !== "string") throw new Error("invalid question spec");
    validateDecisionQuestion(spec.question);
  }
}
function validateDecisionAnswer(question, value, options = {}) {
  validateDecisionQuestion(question);
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("invalid decision answer");
  }
  const raw = value;
  if (raw.type !== question.type) throw new Error("wrong decision primitive");
  if (question.type === "noul") {
    const key = options.noulKey ?? "p";
    const p = raw[key];
    if (!isValidProbability(p)) throw new Error("invalid noul probability");
    return { type: "noul", p };
  }
  const labels = question.type === "choice" ? Object.keys(question.options) : question.levels.map((_, index) => String(index));
  const rawProbs = raw.probabilities;
  if (!rawProbs || typeof rawProbs !== "object" || Array.isArray(rawProbs)) {
    throw new Error("invalid decision probabilities");
  }
  const probsObj = rawProbs;
  const keys = Object.keys(probsObj);
  if (keys.length !== labels.length) throw new Error("mismatched decision probability buckets");
  const probabilities = {};
  let sum = 0;
  for (const label of labels) {
    if (!Object.prototype.hasOwnProperty.call(probsObj, label)) {
      throw new Error(`missing decision bucket: ${label}`);
    }
    const p = probsObj[label];
    if (!isValidProbability(p)) throw new Error("invalid bucket probability");
    probabilities[label] = p;
    sum += p;
  }
  if (Math.abs(sum - 1) > SUM_TOLERANCE) throw new Error("decision probabilities must sum to 1");
  const rawConfidence = raw.confidence;
  let confidence;
  if (rawConfidence === void 0 || rawConfidence === null) {
    confidence = null;
  } else if (isValidProbability(rawConfidence)) {
    confidence = rawConfidence;
  } else {
    throw new Error("invalid decision confidence");
  }
  if (question.type === "choice") {
    if (typeof raw.choice !== "string" || !labels.includes(raw.choice)) {
      throw new Error("unknown decision choice");
    }
    return { type: "choice", choice: raw.choice, probabilities, confidence };
  }
  if (typeof raw.score !== "number" || !Number.isFinite(raw.score) || raw.score < 0 || raw.score > labels.length - 1) {
    throw new Error("invalid decision score");
  }
  return { type: "score", score: raw.score, probabilities, confidence };
}
function parseSystemOneUsage(raw) {
  if (raw === void 0 || raw === null) return null;
  if (typeof raw !== "object" || Array.isArray(raw)) throw new Error("invalid decision usage");
  const u = raw;
  if (!isNonNegSafeInt(u.input_tokens) || !isNonNegSafeInt(u.output_tokens)) {
    throw new Error("invalid decision usage counters");
  }
  return { input_tokens: u.input_tokens, output_tokens: u.output_tokens };
}
function parseOpenAiDecisionUsage(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const u = raw;
  if (!isNonNegSafeInt(u.prompt_tokens) || !isNonNegSafeInt(u.completion_tokens)) return null;
  return { input_tokens: u.prompt_tokens, output_tokens: u.completion_tokens };
}

// rotterdom/src/history.ts
var HISTORY_VERSION = 4;
var LEDGER_RECENT_LIMIT = 64;
var LEDGER_RECENT_MAX_BYTES = 256 * 1024;
var CALL_FINGERPRINT_LIMIT = 2048;
var MAX_PERSISTED_EVENTS = 64;
var EffectUnconfirmed = class extends Error {
  constructor() {
    super("tool effect outcome unconfirmed; never replayed");
  }
};
var CallLedgerLimitError = class extends Error {
  /** Without counts: the recent window is full of calls of the response in progress. */
  constructor(uncertain, limit) {
    super(
      uncertain === void 0 ? "call ledger limit reached; open a fresh session" : `call ledger limit reached: ${uncertain} tool effects with an unconfirmed outcome exceed the cap of ${limit}; open a fresh session`
    );
  }
};
var SHA256_K = [
  1116352408,
  1899447441,
  3049323471,
  3921009573,
  961987163,
  1508970993,
  2453635748,
  2870763221,
  3624381080,
  310598401,
  607225278,
  1426881987,
  1925078388,
  2162078206,
  2614888103,
  3248222580,
  3835390401,
  4022224774,
  264347078,
  604807628,
  770255983,
  1249150122,
  1555081692,
  1996064986,
  2554220882,
  2821834349,
  2952996808,
  3210313671,
  3336571891,
  3584528711,
  113926993,
  338241895,
  666307205,
  773529912,
  1294757372,
  1396182291,
  1695183700,
  1986661051,
  2177026350,
  2456956037,
  2730485921,
  2820302411,
  3259730800,
  3345764771,
  3516065817,
  3600352804,
  4094571909,
  275423344,
  430227734,
  506948616,
  659060556,
  883997877,
  958139571,
  1322822218,
  1537002063,
  1747873779,
  1955562222,
  2024104815,
  2227730452,
  2361852424,
  2428436474,
  2756734187,
  3204031479,
  3329325298
];
function utf8Bytes(text) {
  const encoded = unescape(encodeURIComponent(wellFormed(text)));
  const out = new Array(encoded.length);
  for (let i = 0; i < encoded.length; i++) out[i] = encoded.charCodeAt(i);
  return out;
}
function sha256Fallback(text) {
  const bytes = utf8Bytes(text);
  const bitLen = bytes.length * 8;
  bytes.push(128);
  while (bytes.length % 64 !== 56) bytes.push(0);
  const hi = Math.floor(bitLen / 4294967296);
  const lo = bitLen >>> 0;
  bytes.push(hi >>> 24 & 255, hi >>> 16 & 255, hi >>> 8 & 255, hi & 255);
  bytes.push(lo >>> 24 & 255, lo >>> 16 & 255, lo >>> 8 & 255, lo & 255);
  let h0 = 1779033703, h1 = 3144134277, h2 = 1013904242, h3 = 2773480762;
  let h4 = 1359893119, h5 = 2600822924, h6 = 528734635, h7 = 1541459225;
  const w = new Array(64);
  const rotr = (v, n) => v >>> n | v << 32 - n;
  for (let offset = 0; offset < bytes.length; offset += 64) {
    for (let i = 0; i < 16; i++) {
      const j = offset + i * 4;
      w[i] = (bytes[j] << 24 | bytes[j + 1] << 16 | bytes[j + 2] << 8 | bytes[j + 3]) >>> 0;
    }
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ w[i - 15] >>> 3;
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ w[i - 2] >>> 10;
      w[i] = w[i - 16] + s0 + w[i - 7] + s1 >>> 0;
    }
    let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7;
    for (let i = 0; i < 64; i++) {
      const s1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = e & f ^ ~e & g;
      const temp1 = h + s1 + ch + SHA256_K[i] + w[i] >>> 0;
      const s0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = a & b ^ a & c ^ b & c;
      const temp2 = s0 + maj >>> 0;
      h = g;
      g = f;
      f = e;
      e = d + temp1 >>> 0;
      d = c;
      c = b;
      b = a;
      a = temp1 + temp2 >>> 0;
    }
    h0 = h0 + a >>> 0;
    h1 = h1 + b >>> 0;
    h2 = h2 + c >>> 0;
    h3 = h3 + d >>> 0;
    h4 = h4 + e >>> 0;
    h5 = h5 + f >>> 0;
    h6 = h6 + g >>> 0;
    h7 = h7 + h >>> 0;
  }
  return [h0, h1, h2, h3, h4, h5, h6, h7].map((v) => v.toString(16).padStart(8, "0")).join("");
}
function digestCallSignature(signature) {
  if (typeof host !== "undefined" && typeof host.sha256 === "function") {
    const hash = host.sha256(signature);
    if (typeof hash === "string" && /^[a-f0-9]{64}$/i.test(hash)) return hash.toLowerCase();
  }
  return sha256Fallback(signature);
}
function canonicalValue(value) {
  if (Array.isArray(value)) return value.map(canonicalValue);
  if (value && typeof value === "object") {
    const record = value;
    return Object.fromEntries(
      Object.keys(record).sort().map((key) => [key, canonicalValue(record[key])])
    );
  }
  return value;
}
function callSignature(name, argumentsText, profile) {
  try {
    const parsed = JSON.parse(argumentsText);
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
function createHistory(id, profile, turns = [], run = 0) {
  return {
    version: HISTORY_VERSION,
    id,
    profile,
    turns,
    ledger: {},
    callFingerprints: [],
    run
  };
}
function ownRecord(obj, key) {
  return Object.prototype.hasOwnProperty.call(obj, key) ? obj[key] : void 0;
}
var byteLength3 = utf8Length2;
function resolveBounds(bounds) {
  return {
    recentLimit: bounds?.recentLimit ?? LEDGER_RECENT_LIMIT,
    recentMaxBytes: bounds?.recentMaxBytes ?? LEDGER_RECENT_MAX_BYTES,
    fingerprintLimit: bounds?.fingerprintLimit ?? CALL_FINGERPRINT_LIMIT
  };
}
function selectFoldCandidates(ledger, neededCount, recentMaxBytes, protectedIds) {
  const keys = Object.keys(ledger);
  const ordered = keys.filter((k) => !protectedIds?.has(k));
  const toFold = [];
  const foldedSet = /* @__PURE__ */ new Set();
  for (const key of ordered) {
    if (toFold.length >= neededCount) break;
    toFold.push(key);
    foldedSet.add(key);
  }
  let remainingBytes = 0;
  for (const key of keys) {
    if (foldedSet.has(key)) continue;
    remainingBytes += byteLength3(JSON.stringify(ledger[key])) + byteLength3(key) + 4;
  }
  if (remainingBytes > recentMaxBytes) {
    for (const key of ordered) {
      if (foldedSet.has(key)) continue;
      if (remainingBytes <= recentMaxBytes) break;
      remainingBytes -= byteLength3(JSON.stringify(ledger[key])) + byteLength3(key) + 4;
      toFold.push(key);
      foldedSet.add(key);
    }
  }
  return toFold;
}
function claim(history, id, signature, bounds, protectedIds) {
  const old = ownRecord(history.ledger, id);
  if (old) {
    if (old.signature !== signature) return JSON.stringify({ error: "call id reused with different arguments" });
    return old.state === "completed" ? old.result : JSON.stringify({ error: "call outcome unconfirmed; never replayed" });
  }
  const argsDigest = digestCallSignature(signature);
  const fingerprints = history.callFingerprints ?? [];
  const existingFp = fingerprints.find((fp) => fp.id === id);
  if (existingFp) {
    if (existingFp.argsDigest !== argsDigest) {
      return JSON.stringify({ error: "call id reused with different arguments" });
    }
    return existingFp.state === "uncertain" ? JSON.stringify({ error: "call outcome unconfirmed; never replayed" }) : JSON.stringify({ error: "call already settled; never replayed" });
  }
  const toolName = signature.split(":", 1)[0];
  const fullTool = signature.startsWith("plugin:") ? signature.split(":", 3).join(":") : toolName;
  if (isEffectful(fullTool, history.profile)) {
    const hasUncertainLedger = Object.values(history.ledger).some(
      (record) => record.signature === signature && record.state === "claimed"
    );
    const hasUncertainFingerprint = fingerprints.some(
      (fp) => fp.argsDigest === argsDigest && fp.state === "uncertain"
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
  const folded = toFold.map((key) => ({
    id: key,
    argsDigest: digestCallSignature(history.ledger[key].signature),
    state: history.ledger[key].state === "completed" ? "settled" : "uncertain"
  }));
  const next = fingerprints.length + folded.length > fingerprintLimit ? evictSettledFingerprints([...fingerprints, ...folded], fingerprintLimit) : null;
  if (next) history.callFingerprints = next;
  else if (folded.length > 0) (history.callFingerprints ?? (history.callFingerprints = [])).push(...folded);
  for (const key of toFold) delete history.ledger[key];
  history.ledger[id] = { signature, state: "claimed" };
  return null;
}
function evictSettledFingerprints(list, limit) {
  const overflow = list.length - limit;
  let settled = 0;
  for (const fp of list) if (fp.state === "settled") settled++;
  if (settled < overflow) throw new CallLedgerLimitError(list.length - settled, limit);
  let evict = Math.min(settled, overflow + Math.floor(limit / 8));
  return list.filter((fp) => !(fp.state === "settled" && evict-- > 0));
}
function complete(history, id, result, unconfirmed2 = false) {
  const existing = ownRecord(history.ledger, id);
  if (existing) {
    history.ledger[id] = { ...existing, state: unconfirmed2 ? "claimed" : "completed", result };
    return;
  }
  const fp = history.callFingerprints?.find((entry) => entry.id === id);
  if (fp) {
    fp.state = unconfirmed2 ? "uncertain" : "settled";
    return;
  }
  history.ledger[id] = { signature: "", state: unconfirmed2 ? "claimed" : "completed", result };
}
function appendPersistedEvent(history, event) {
  const events = history.events ?? (history.events = []);
  events.push(event);
  if (events.length > MAX_PERSISTED_EVENTS) {
    history.events = events.slice(-MAX_PERSISTED_EVENTS);
  }
}
function recover(history) {
  const answered = new Set(history.turns.filter((t) => t.role === "tool").map((t) => t.toolCallId));
  const fingerprints = history.callFingerprints ?? [];
  let nextSeq = history.nextRow ?? 0;
  for (const turn of history.turns) {
    if (turn.rowSeq !== void 0 && turn.rowSeq >= nextSeq) nextSeq = turn.rowSeq + 1;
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
          content: result.state === "completed" ? result.result : JSON.stringify({ error: "call outcome unconfirmed; never replayed" }),
          rowSeq: nextSeq++
        });
      } else {
        const fp = fingerprints.find((entry) => entry.id === call.id);
        history.turns.push({
          role: "tool",
          toolCallId: call.id,
          content: fp?.state === "settled" ? JSON.stringify({ error: "call already settled; never replayed" }) : JSON.stringify({ error: "call outcome unconfirmed; never replayed" }),
          rowSeq: nextSeq++
        });
      }
      answered.add(call.id);
      appended = true;
    }
  }
  if (appended) history.nextRow = Math.max(history.nextRow ?? 0, nextSeq);
}
function* basePath(id, create = true) {
  if (!/^[A-Za-z0-9_-]{1,120}$/.test(id)) throw new Error("invalid session id");
  const manifest = host.manifestJson();
  const pluginId = manifest ? JSON.parse(manifest).id : null;
  if (typeof pluginId !== "string") throw new Error("Host plugin identity is unavailable");
  const dir = stateDir(host.dataDir(), pluginId);
  if (!dir || create && !(yield* host.io.fs.makeDirs(dir))) throw new Error("history directory unavailable");
  return `${dir}/session-${id}`;
}
function segmentPath(base, seg) {
  return `${base}.t${seg}.jsonl`;
}
function checkpointPath(base, seg) {
  return `${base}.t${seg}.ckpt.json`;
}
function legacySegmentPath(base, seg) {
  return seg === 0 ? `${base}.jsonl` : `${base}.${seg}.jsonl`;
}
function validateFingerprints(raw) {
  if (raw === void 0) return;
  if (!Array.isArray(raw) || raw.length > CALL_FINGERPRINT_LIMIT) {
    throw new Error("invalid persisted call fingerprints");
  }
  const seen = /* @__PURE__ */ new Set();
  for (const item of raw) {
    if (!item || typeof item !== "object" || typeof item.id !== "string" || !item.id || typeof item.argsDigest !== "string" || !item.argsDigest || item.state !== "uncertain" && item.state !== "settled" || seen.has(item.id)) {
      throw new Error("invalid persisted call fingerprints");
    }
    seen.add(item.id);
  }
}
var STATE_KEYS = ["run", "nextRow", "occupancy", "taskResult", "inbound"];
var LEGACY_HISTORY_VERSION = 3;
var HISTORY_SEGMENT_BYTES = 256 * 1024;
var HISTORY_REWRITE_SEGMENT_BYTES = 128 * 1024;
function segmentCap() {
  return canAppend() ? HISTORY_SEGMENT_BYTES : HISTORY_REWRITE_SEGMENT_BYTES;
}
var HISTORY_CONTEXT_LOAD_BYTES = 4 * 1024 * 1024;
var HISTORY_FIRST_PAGE_ROWS = 300;
var HISTORY_LOAD_IO_BUDGET = 96;
var HISTORY_PAGE_IO_BUDGET = 96;
var MAX_CKPT_SCAN_SEGMENTS = 16;
var MAX_START_LOG_SEGMENTS = 32;
var MAX_LOCATE_GAP_RESTARTS = 2;
var READ_CHUNK_BYTES = 1024 * 1024;
var TAIL_READ_LIMIT = 4 * 1024 * 1024;
var HEAD_READ_LIMIT = 1024 * 1024;
var HEADER_PROBE_BYTES = 4096;
var PERSISTED_USAGE_LIMIT = 1024;
var HistoryIoBudgetError = class extends Error {
  constructor(stage, limit, used) {
    super(`history ${stage} exceeded the ${limit}-step host I/O budget (${used} steps used); retry the operation`);
    this.stage = stage;
    this.limit = limit;
    this.used = used;
    this.name = "HistoryIoBudgetError";
  }
};
var IoBudget = class {
  constructor(limit, stage = "load") {
    this.limit = limit;
    this.stage = stage;
    this.used = 0;
  }
  setStage(stage) {
    this.stage = stage;
  }
  left() {
    return Math.max(0, this.limit - this.used);
  }
  *run(steps) {
    let next = steps.next();
    while (!next.done) {
      if (this.used >= this.limit) {
        throw new HistoryIoBudgetError(this.stage, this.limit, this.used);
      }
      this.used++;
      let reply;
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
};
function* io(budget, steps) {
  return budget ? yield* budget.run(steps) : yield* steps;
}
var cursors = /* @__PURE__ */ new Map();
var saving = /* @__PURE__ */ new Map();
var saveTokenSeq = 0;
var SAVE_IN_FLIGHT_LEASE_MS = 12e4;
var writeCounts = /* @__PURE__ */ new Map();
var unconfirmed = /* @__PURE__ */ new Map();
var commitObservers = /* @__PURE__ */ new Map();
var generation = 0;
var SAVE_WAIT_MS = 6e4;
var SAVE_WAIT_MAX_STEPS = 1 << 20;
var CHECKPOINTS_KEPT = 4;
var LOCATE_GAP_PROBES = 8;
function observeCommits(id, observer) {
  if (observer) commitObservers.set(id, observer);
  else commitObservers.delete(id);
}
function bumpWrites(id) {
  writeCounts.set(id, (writeCounts.get(id) ?? 0) + 1);
}
function isSaving(id) {
  const entry = saving.get(id);
  if (!entry) return false;
  if (host.unixNowMs() - entry.startedAt < SAVE_IN_FLIGHT_LEASE_MS) return true;
  saving.delete(id);
  const cursor = cursors.get(id);
  if (cursor) cursor.broken = true;
  return false;
}
function* awaitSaves(id, base) {
  if (!isSaving(id)) return;
  const until = host.unixNowMs() + SAVE_WAIT_MS;
  for (let step = 0; isSaving(id); step++) {
    if (host.unixNowMs() >= until || step >= SAVE_WAIT_MAX_STEPS) throw new Error("history persistence busy; execution stopped");
    yield* logFs().fileExists(segmentPath(base, 0));
  }
}
var UNREADABLE_ATTEMPTS = 3;
var UNREADABLE_WINDOW_MS = 2e3;
var UNREADABLE_GAP_MAX_STEPS = 24;
function unreadable(path, attempts, elapsed) {
  const elapsedMs = Math.round(elapsed);
  const name = path.slice(Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) + 1);
  logWarning(`${path} exists but could not be read (${attempts} attempts over ${elapsedMs} ms)`);
  return new Error(
    `history unreadable: ${name} exists but could not be read (${attempts} attempts over ${elapsedMs} ms; another process, such as an antivirus scan, may be holding it). Nothing was written; retry once the file is readable; execution stopped`
  );
}
function* readExisting(path, read2, budget) {
  const started = host.unixNowMs();
  for (let attempt = 1; ; attempt++) {
    const value = yield* read2();
    if (value !== null) return value;
    if (!(yield* io(budget, logFs().fileExists(path)))) return null;
    const elapsed = host.unixNowMs() - started;
    if (attempt >= UNREADABLE_ATTEMPTS || elapsed >= UNREADABLE_WINDOW_MS) throw unreadable(path, attempt, elapsed);
    const next = started + attempt * UNREADABLE_WINDOW_MS / UNREADABLE_ATTEMPTS;
    for (let step = 0; step < UNREADABLE_GAP_MAX_STEPS && host.unixNowMs() < next; step++) {
      if (budget && budget.left() <= 2) throw new HistoryIoBudgetError("read", budget.limit, budget.used);
      if (!(yield* io(budget, logFs().fileExists(path)))) break;
    }
  }
}
function logFs() {
  return host.io.fs;
}
function canAppend() {
  return typeof logFs().appendFile === "function";
}
function utf8Length2(text) {
  let n = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c < 128) n += 1;
    else if (c < 2048) n += 2;
    else if (c >= 55296 && c <= 56319 && i + 1 < text.length) {
      const d = text.charCodeAt(i + 1);
      if (d >= 56320 && d <= 57343) {
        n += 4;
        i++;
      } else n += 3;
    } else n += 3;
  }
  return n;
}
function logWarning(message) {
  try {
    host.log("warn", `[rotterdom.history] ${message}`);
  } catch {
  }
}
function emptyState() {
  return {
    ctx: { pin: [], from: 0 },
    ctxTurns: /* @__PURE__ */ new Map(),
    complete: true,
    loadedFrom: 0,
    usage: [],
    events: [],
    ledger: /* @__PURE__ */ new Map(),
    fps: [],
    nextTx: 0
  };
}
function line(record) {
  return `${JSON.stringify(record)}
`;
}
function headerLine(id, gen, seg, tx, ckpt = false) {
  return line({ t: "header", v: HISTORY_VERSION, id, gen, seg, tx, ...ckpt ? { ckpt: true } : {} });
}
function recordJson(value) {
  return JSON.stringify(value.tx === void 0 ? value : { ...value, tx: void 0 });
}
function snapshotInbound(inbound) {
  if (!inbound) return {};
  const receipts = /* @__PURE__ */ new Map();
  for (const key of Object.keys(inbound.receipts ?? {})) receipts.set(key, inbound.receipts[key]);
  const claims = /* @__PURE__ */ new Map();
  for (const key of Object.keys(inbound.claims ?? {})) claims.set(key, inbound.claims[key]);
  return {
    inboundReadyJson: JSON.stringify(inbound.ready),
    inboundContJson: JSON.stringify(inbound.continuation),
    inboundReceipts: receipts,
    inboundClaims: claims
  };
}
function diffInbound(prev, cur, out) {
  const patch = { t: "inbound" };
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
  const prevReceipts = prev.inboundReceipts ?? /* @__PURE__ */ new Map();
  const nextReceipts = /* @__PURE__ */ new Map();
  const rSet = {};
  let hasRSet = false;
  for (const key of Object.keys(cur.receipts ?? {})) {
    const rec = cur.receipts[key];
    nextReceipts.set(key, rec);
    if (prevReceipts.get(key) !== rec) {
      setOwn(rSet, key, rec);
      hasRSet = true;
    }
  }
  const rDel = [];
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
  const prevClaims = prev.inboundClaims ?? /* @__PURE__ */ new Map();
  const nextClaims = /* @__PURE__ */ new Map();
  const cSet = {};
  let hasCSet = false;
  for (const key of Object.keys(cur.claims ?? {})) {
    const entry = cur.claims[key];
    nextClaims.set(key, entry);
    if (prevClaims.get(key) !== entry) {
      setOwn(cSet, key, entry);
      hasCSet = true;
    }
  }
  const cDel = [];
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
    inboundClaims: nextClaims
  };
}
function shallowFields(value) {
  if (!value) return void 0;
  const record = value;
  return new Map(Object.keys(record).map((key) => [key, record[key]]));
}
function sameShallow(value, ref, fields) {
  if (value !== ref) return false;
  if (!value || !fields) return value === ref;
  const record = value;
  const keys = Object.keys(record);
  return keys.length === fields.size && keys.every((key) => fields.has(key) && fields.get(key) === record[key]);
}
function diffLedger(prev, cur, out) {
  const next = /* @__PURE__ */ new Map();
  const order = /* @__PURE__ */ new Map();
  let n = 0;
  for (const key of prev.keys()) order.set(key, n++);
  let last = -1;
  let moved = false;
  for (const key of Object.keys(cur)) {
    const rec = cur[key];
    next.set(key, rec);
    const at = order.get(key);
    if (at !== void 0 && !moved && at > last) {
      last = at;
      if (prev.get(key) !== rec) out.push(line({ t: "ledger", id: key, rec }));
      continue;
    }
    moved = true;
    if (at !== void 0) out.push(line({ t: "ledger", id: key, del: true }));
    out.push(line({ t: "ledger", id: key, rec }));
  }
  for (const key of prev.keys()) {
    if (!next.has(key)) out.push(line({ t: "ledger", id: key, del: true }));
  }
  return next;
}
function diffFingerprints(prev, cur, out) {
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
function nextContext(prev, ctxTx, kept, foreign) {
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
function diff(prev, h) {
  const head = [];
  let profileJson = prev.profileJson;
  if (h.profile !== prev.profileRef) {
    profileJson = JSON.stringify(h.profile);
    if (profileJson !== prev.profileJson) head.push(`{"t":"profile","profile":${profileJson}}
`);
  }
  const set = {};
  const unset = [];
  const assign = (key, value) => {
    if (value === void 0) unset.push(key);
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
  let inboundSnap;
  const inboundDelta = [];
  if (!inboundSame) {
    if (!h.inbound) {
      assign("inbound", void 0);
      inboundSnap = {};
    } else if (!prev.inbound || !prev.inboundReceipts || !prev.inboundClaims) {
      assign("inbound", h.inbound);
      inboundSnap = snapshotInbound(h.inbound);
    } else {
      inboundSnap = diffInbound(prev, h.inbound, inboundDelta);
    }
  }
  if (Object.keys(set).length || unset.length) head.push(line({ t: "state", ...set, ...unset.length ? { unset } : {} }));
  if (inboundDelta.length) head.push(...inboundDelta);
  let compactionJson = prev.compactionJson;
  if (h.compaction !== prev.compactionRef) {
    compactionJson = JSON.stringify(h.compaction);
    if (compactionJson !== prev.compactionJson) head.push(`{"t":"compaction","compaction":${compactionJson ?? "null"}}
`);
  }
  const ledger = diffLedger(prev.ledger, h.ledger, head);
  const fps = diffFingerprints(prev.fps, h.callFingerprints ?? [], head);
  const knownUsage = new Set(prev.usage.map((item) => item.response_id));
  for (const item of h.usage ?? []) {
    if (!knownUsage.has(item.response_id)) {
      knownUsage.add(item.response_id);
      head.push(line({ t: "usage", usage: item }));
    }
  }
  const body = [];
  const tail = [];
  const stamped = [];
  const ctxTx = [];
  const at = host.unixNowMs();
  const persisted = (value) => typeof value.tx === "number" && value.tx < prev.nextTx;
  const events = h.events ?? [];
  const fresh = events.filter((event) => !persisted(event));
  let next = prev.nextTx;
  let e = 0;
  const pushEvent = (event) => {
    body.push(`{"t":"event","tx":${next},"at":${at},"event":${recordJson(event)}}
`);
    stamped.push([event, next++]);
  };
  let kept = 0;
  let foreign = 0;
  for (const turn of h.turns) {
    if (persisted(turn)) {
      ctxTx.push(turn.tx);
      const ref = prev.ctxTurns.get(turn.tx);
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
    while (e < fresh.length && seq !== void 0 && fresh[e].seq < seq) pushEvent(fresh[e++]);
    body.push(`{"t":"turn","tx":${next},"at":${at},"turn":${recordJson(turn)}}
`);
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
      const ctxTurns = /* @__PURE__ */ new Map();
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
        ...stillHydrating ? { hydrating: true } : {},
        loadedFrom: ctx.from,
        usage: (h.usage ?? []).slice(-PERSISTED_USAGE_LIMIT),
        events: events.slice(-MAX_PERSISTED_EVENTS),
        ledger,
        fps: fps(),
        nextTx: next
      };
    }
  };
}
function checkpointText(id, gen, seg, s) {
  const state = {};
  if (s.run !== void 0) state.run = s.run;
  if (s.nextRow !== void 0) state.nextRow = s.nextRow;
  if (s.inbound !== void 0) state.inbound = s.inbound;
  const parts = [`{"t":"ckpt","v":${HISTORY_VERSION},"id":${JSON.stringify(id)},"gen":${JSON.stringify(gen)},"seg":${seg},"tx":${s.nextTx}`];
  if (s.profileJson !== void 0) parts.push(`"profile":${s.profileJson}`);
  if (s.occupancyJson !== void 0) parts.push(`"occupancy":${s.occupancyJson}`);
  if (s.taskResultJson !== void 0) parts.push(`"taskResult":${s.taskResultJson}`);
  if (s.compactionJson !== void 0) parts.push(`"compaction":${s.compactionJson}`);
  parts.push(
    `"state":${JSON.stringify(state)}`,
    `"ctx":${JSON.stringify(s.ctx)}`,
    `"ledger":${JSON.stringify([...s.ledger])}`,
    `"fps":${JSON.stringify(s.fps)}`,
    `"usage":${JSON.stringify(s.usage)}`,
    `"events":${JSON.stringify(s.events)}`
  );
  return `${parts.join(",")}}
`;
}
function newGeneration() {
  generation = (generation + 1) % 2147483647;
  return `${host.unixNowMs().toString(36)}-${generation.toString(36)}-${Math.floor(Math.random() * 2147483647).toString(36)}`;
}
function* durable(cursor, steps) {
  let written = false;
  try {
    written = yield* steps;
  } finally {
    if (!written && cursor) cursor.broken = true;
  }
  if (!written) throw new Error("history persistence failed; execution stopped");
}
function encodeHistoryLog(history, gen = newGeneration()) {
  const delta = diff(emptyState(), history);
  return {
    text: headerLine(history.id, gen, 0, 0) + delta.head.join("") + delta.body.join("") + delta.tail.join(""),
    commit: delta.commit
  };
}
function* startLog(history, base) {
  const id = history.id;
  const fs = logFs();
  if (yield* fs.fileExists(segmentPath(base, 0))) throw new Error("history log changed on disk; execution stopped");
  const gen = newGeneration();
  const delta = diff(emptyState(), history);
  const first = delta.head.join("") + delta.tail.join("");
  const firstBytes = utf8Length2(first);
  const bodyBytes = delta.body.map((text) => utf8Length2(text));
  const totalBytes = firstBytes + bodyBytes.reduce((sum, n) => sum + n, 0);
  const segments = [{ tx: 0, lines: [first], bytes: firstBytes }];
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
  const headers = /* @__PURE__ */ new Map();
  let lastText = "";
  for (let n = segments.length - 1; n >= 0; n--) {
    const seg = segments[n];
    const ckpt = n > 0 && n >= segments.length - CHECKPOINTS_KEPT;
    if (ckpt) {
      const snapshot = {
        ...state,
        nextTx: seg.tx,
        events: state.events.filter((event) => (event.tx ?? 0) < seg.tx)
      };
      yield* durable(null, fs.writeFileAtomic(checkpointPath(base, n), checkpointText(id, gen, n, snapshot)));
    }
    const text = headerLine(id, gen, n, seg.tx, ckpt) + seg.lines.join("");
    yield* durable(null, fs.writeFileAtomic(segmentPath(base, n), text));
    headers.set(n, { v: HISTORY_VERSION, id, gen, seg: n, tx: seg.tx, ...ckpt ? { ckpt: true } : {} });
    if (n === segments.length - 1) lastText = text;
  }
  cursors.set(id, {
    base,
    gen,
    seg: segments.length - 1,
    segBytes: utf8Length2(lastText),
    ...canAppend() ? {} : { tail: lastText },
    headers,
    state
  });
}
function sameRecord(target, found) {
  const t = target;
  if (found.turn) {
    const turn = found.turn;
    return t.role === turn.role && t.sourceId === turn.sourceId && t.rowSeq === turn.rowSeq && t.content === turn.content;
  }
  return Boolean(found.event) && t.role === void 0 && t.id === found.event.id;
}
function* resync(history) {
  const id = history.id;
  const prevCursor = cursors.get(id);
  const failed = prevCursor?.broken === true;
  const wasHydrating = prevCursor?.state.hydrating === true;
  const pending = unconfirmed.get(id);
  unconfirmed.delete(id);
  cursors.delete(id);
  const loaded = yield* readLog(id, 0, false, { stateOnly: true });
  const cursor = loaded?.cursor;
  if (!cursor) return void 0;
  const { ctx, nextTx } = cursor.state;
  if (pending?.length) {
    const onDisk = /* @__PURE__ */ new Map();
    for (const record of loaded.replayed) {
      const tx = (record.turn ?? record.event)?.tx;
      if (typeof tx === "number") onDisk.set(tx, record);
    }
    const landed = [];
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
  const ctxTurns = /* @__PURE__ */ new Map();
  for (const turn of history.turns) {
    if (typeof turn.tx === "number" && turn.tx < nextTx && (turn.tx >= ctx.from || pins.has(turn.tx))) ctxTurns.set(turn.tx, turn);
  }
  cursor.state = {
    ...cursor.state,
    ctxTurns,
    complete: false,
    ...wasHydrating ? { hydrating: true } : {},
    loadedFrom: ctx.from
  };
  if (failed) cursor.rotate = true;
  return cursor;
}
function* save(history) {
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
function* saveLocked(history, base) {
  const id = history.id;
  let cursor = cursors.get(id);
  if (!cursor || cursor.broken) {
    cursor = yield* resync(history);
    if (cursor) cursors.set(id, cursor);
  }
  if (!cursor) {
    bumpWrites(id);
    yield* startLog(history, base);
    return;
  }
  const delta = diff(cursor.state, history);
  const text = delta.body.join("") + delta.head.join("") + delta.tail.join("");
  if (!text) return;
  const bytes = utf8Length2(text);
  const fs = logFs();
  const append = canAppend();
  bumpWrites(id);
  try {
    if (cursor.rotate || cursor.segBytes + bytes > segmentCap() || !append && cursor.tail === void 0) {
      const seg = cursor.seg + 1;
      const blocked = /* @__PURE__ */ new Map();
      if ((yield* probeHeader(base, id, cursor.gen, seg, /* @__PURE__ */ new Map(), blocked)) || blocked.size) {
        cursor.broken = true;
        throw blocked.get(seg) ?? new Error("history log changed on disk; execution stopped");
      }
      const head = headerLine(id, cursor.gen, seg, cursor.state.nextTx, true);
      yield* durable(cursor, fs.writeFileAtomic(checkpointPath(base, seg), checkpointText(id, cursor.gen, seg, cursor.state)));
      yield* durable(cursor, fs.writeFileAtomic(segmentPath(base, seg), head + text));
      cursor.headers.set(seg, { v: HISTORY_VERSION, id, gen: cursor.gen, seg, tx: cursor.state.nextTx, ckpt: true });
      cursor.seg = seg;
      cursor.segBytes = utf8Length2(head) + bytes;
      cursor.tail = append ? void 0 : head + text;
      cursor.rotate = false;
      cursor.page = void 0;
      cursor.state = delta.commit();
      const stale = seg - CHECKPOINTS_KEPT;
      if (stale >= 1) {
        try {
          yield* fs.removeFile(checkpointPath(base, stale));
        } catch {
        }
      }
      return;
    }
    const path = segmentPath(base, cursor.seg);
    if (append) yield* durable(cursor, fs.appendFile(path, text));
    else yield* durable(cursor, fs.writeFileAtomic(path, cursor.tail + text));
  } catch (error) {
    if (delta.stamped.length) unconfirmed.set(id, [...unconfirmed.get(id) ?? [], ...delta.stamped]);
    throw error;
  }
  cursor.segBytes += bytes;
  if (!append) cursor.tail += text;
  cursor.page = void 0;
  cursor.state = delta.commit();
}
function forget(id) {
  cursors.delete(id);
  unconfirmed.delete(id);
  commitObservers.delete(id);
}
function isObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}
function isOrdinal(value) {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}
function parseHeader(raw) {
  const end = raw.indexOf("\n");
  if (end < 0) return null;
  try {
    const record = JSON.parse(raw.slice(0, end));
    return isObject(record) && record.t === "header" ? record : null;
  } catch {
    return null;
  }
}
function* readWhole(path, budget) {
  const fs = logFs();
  if (typeof fs.readFileRange === "function") {
    const parts = [];
    let offset = 0;
    for (; ; ) {
      const range = yield* io(budget, fs.readFileRange(path, offset, READ_CHUNK_BYTES));
      if (!range) return offset === 0 ? null : { text: parts.join(""), complete: false };
      parts.push(range.text);
      if (range.eof) break;
      if (range.bytes <= 0) return { text: parts.join(""), complete: false };
      offset = range.offset + range.bytes;
    }
    return { text: parts.join(""), complete: true };
  }
  const tail = yield* io(budget, fs.readFileTail(path, TAIL_READ_LIMIT));
  if (tail === null) return null;
  if (utf8Length2(tail) < TAIL_READ_LIMIT - 4) return { text: tail, complete: true };
  const head = yield* io(budget, fs.readFileHead(path, HEAD_READ_LIMIT));
  logWarning(`${path} exceeds the ${TAIL_READ_LIMIT}-byte read window; its middle is unread (host readFileRange unavailable)`);
  return { text: `${head ?? ""}
${tail}`, complete: false };
}
function parseLines(raw, where) {
  const lines = raw.split("\n");
  const last = lines.length - 1;
  const records = [];
  const sizes = [];
  for (let i = 1; i < last; i++) {
    const text = lines[i];
    if (!text) continue;
    try {
      const record = JSON.parse(text);
      if (!isObject(record) || typeof record.t !== "string") throw new Error("not a record");
      records.push(record);
      sizes.push(text.length + 1);
    } catch {
      logWarning(`skipped a corrupt line ${i + 1} of ${where}`);
    }
  }
  const torn = lines[last] !== "";
  if (torn && last > 0) {
    try {
      const record = JSON.parse(lines[last]);
      if (isObject(record) && typeof record.t === "string") {
        records.push(record);
        sizes.push(lines[last].length + 1);
      }
    } catch {
    }
  }
  return { records, sizes, complete: torn ? raw.slice(0, raw.length - lines[last].length) : raw, torn };
}
function* readSegment(base, id, gen, seg, mustRead = false, budget) {
  const path = segmentPath(base, seg);
  const raw = mustRead ? yield* readExisting(path, () => readWhole(path, budget), budget) : yield* readWhole(path, budget);
  if (!raw) return null;
  const header = parseHeader(raw.text);
  if (!header || header.v !== HISTORY_VERSION || header.id !== id || header.gen !== gen || header.seg !== seg || !isOrdinal(header.tx)) {
    logWarning(`${path} has no matching segment header; skipped`);
    return null;
  }
  const parsed = parseLines(raw.text, path);
  return {
    header,
    records: parsed.records,
    sizes: parsed.sizes,
    bytes: utf8Length2(parsed.complete),
    text: parsed.complete,
    torn: parsed.torn || !raw.complete
  };
}
function* readCheckpoint(base, id, gen, seg, budget) {
  const path = checkpointPath(base, seg);
  const raw = yield* readWhole(path, budget);
  if (!raw) return null;
  try {
    const ckpt = JSON.parse(raw.text);
    if (isObject(ckpt) && ckpt.t === "ckpt" && ckpt.v === HISTORY_VERSION && ckpt.id === id && ckpt.gen === gen && ckpt.seg === seg && isOrdinal(ckpt.tx)) {
      return ckpt;
    }
  } catch {
  }
  logWarning(`${path} is not a valid checkpoint; replaying from an earlier one`);
  return null;
}
function newReplay(id) {
  return {
    h: { version: HISTORY_VERSION, id, turns: [], ledger: {}, callFingerprints: [], run: 0 },
    ctx: { pin: [], from: 0 },
    nextTx: 0,
    usage: [],
    events: [],
    fpIndex: /* @__PURE__ */ new Map(),
    turns: /* @__PURE__ */ new Map(),
    turnBytes: /* @__PURE__ */ new Map(),
    meters: /* @__PURE__ */ new Map(),
    records: []
  };
}
function setOwn(obj, key, value) {
  Object.defineProperty(obj, key, { value, enumerable: true, writable: true, configurable: true });
}
function setLedger(h, key, rec) {
  setOwn(h.ledger, key, rec);
}
function validContextSpec(value) {
  return isObject(value) && isOrdinal(value.from) && Array.isArray(value.pin) && value.pin.every(isOrdinal);
}
function applyCheckpoint(r, c) {
  if (isObject(c.profile)) r.h.profile = c.profile;
  const state = isObject(c.state) ? c.state : {};
  for (const key of STATE_KEYS) {
    if (Object.prototype.hasOwnProperty.call(state, key)) r.h[key] = state[key];
  }
  if (c.occupancy !== void 0) r.h.occupancy = c.occupancy;
  if (c.taskResult !== void 0) r.h.taskResult = c.taskResult;
  if (isObject(c.compaction)) r.h.compaction = c.compaction;
  if (validContextSpec(c.ctx)) r.ctx = { pin: [...c.ctx.pin], from: c.ctx.from };
  if (Array.isArray(c.ledger)) {
    for (const entry of c.ledger) {
      if (Array.isArray(entry) && typeof entry[0] === "string" && isObject(entry[1])) setLedger(r.h, entry[0], entry[1]);
    }
  }
  if (Array.isArray(c.fps)) {
    for (const fp of c.fps) {
      if (isObject(fp) && typeof fp.id === "string") {
        r.fpIndex.set(fp.id, r.h.callFingerprints.length);
        r.h.callFingerprints.push(fp);
      }
    }
  }
  if (Array.isArray(c.usage)) r.usage = c.usage.filter(isObject);
  if (Array.isArray(c.events)) r.events = c.events.filter(isObject);
  r.nextTx = Math.max(r.nextTx, c.tx);
}
function replaySegment(r, seg, opts) {
  const where = `segment ${seg.header.seg}`;
  if (opts.state) r.nextTx = Math.max(r.nextTx, seg.header.tx);
  const skip = (record) => logWarning(`skipped an invalid ${String(record.t)} record in ${where}`);
  seg.records.forEach((rec, i) => {
    switch (rec.t) {
      case "turn": {
        if (!isOrdinal(rec.tx) || !isObject(rec.turn)) return skip(rec);
        if (opts.state) r.nextTx = Math.max(r.nextTx, rec.tx + 1);
        if (opts.want && !opts.want(rec.tx)) return;
        const turn = rec.turn;
        turn.tx = rec.tx;
        r.turns.set(rec.tx, turn);
        r.turnBytes.set(rec.tx, seg.sizes[i]);
        if (opts.rows) r.records.push(isOrdinal(rec.at) ? { turn, at: rec.at } : { turn });
        return;
      }
      case "event": {
        if (!isOrdinal(rec.tx) || !isObject(rec.event)) return skip(rec);
        const event = rec.event;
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
        if (!isOrdinal(rec.tx) || rec.meter !== null && typeof rec.meter !== "string") return skip(rec);
        r.meters.set(rec.tx, rec.meter);
        return;
    }
    if (!opts.state) return;
    switch (rec.t) {
      case "profile":
        if (!isObject(rec.profile)) return skip(rec);
        r.h.profile = rec.profile;
        return;
      case "state": {
        if (rec.unset !== void 0 && (!Array.isArray(rec.unset) || rec.unset.some((key) => !STATE_KEYS.some((allowed) => allowed === key)))) {
          return skip(rec);
        }
        for (const key of STATE_KEYS) {
          if (Object.prototype.hasOwnProperty.call(rec, key)) r.h[key] = rec[key];
        }
        for (const key of rec.unset ?? []) delete r.h[key];
        return;
      }
      case "inbound": {
        const cur = r.h.inbound ? {
          ...r.h.inbound,
          receipts: Object.assign(/* @__PURE__ */ Object.create(null), r.h.inbound.receipts),
          claims: Object.assign(
            /* @__PURE__ */ Object.create(null),
            r.h.inbound.claims
          )
        } : { receipts: /* @__PURE__ */ Object.create(null), claims: /* @__PURE__ */ Object.create(null) };
        if (Object.prototype.hasOwnProperty.call(rec, "ready")) {
          if (rec.ready === null) delete cur.ready;
          else if (isObject(rec.ready)) cur.ready = rec.ready;
          else return skip(rec);
        }
        if (Object.prototype.hasOwnProperty.call(rec, "continuation")) {
          if (rec.continuation === null) delete cur.continuation;
          else if (isObject(rec.continuation)) cur.continuation = rec.continuation;
          else return skip(rec);
        }
        if (rec.rSet !== void 0) {
          if (!isObject(rec.rSet)) return skip(rec);
          for (const key of Object.keys(rec.rSet)) {
            const val = rec.rSet[key];
            if (isObject(val)) setOwn(cur.receipts, key, val);
          }
        }
        if (rec.rDel !== void 0) {
          if (!Array.isArray(rec.rDel)) return skip(rec);
          for (const key of rec.rDel) if (typeof key === "string") delete cur.receipts[key];
        }
        if (rec.cSet !== void 0) {
          if (!isObject(rec.cSet)) return skip(rec);
          for (const key of Object.keys(rec.cSet)) {
            const val = rec.cSet[key];
            if (isObject(val)) setOwn(cur.claims, key, val);
          }
        }
        if (rec.cDel !== void 0) {
          if (!Array.isArray(rec.cDel)) return skip(rec);
          for (const key of rec.cDel) if (typeof key === "string") delete cur.claims[key];
        }
        r.h.inbound = cur;
        return;
      }
      case "compaction":
        if (rec.compaction === null) delete r.h.compaction;
        else if (isObject(rec.compaction)) r.h.compaction = rec.compaction;
        else skip(rec);
        return;
      case "ctx":
        if (!validContextSpec(rec)) return skip(rec);
        r.ctx = { pin: [...rec.pin], from: rec.from };
        return;
      case "usage":
        if (!isObject(rec.usage)) return skip(rec);
        r.usage.push(rec.usage);
        if (r.usage.length > PERSISTED_USAGE_LIMIT * 2) r.usage = r.usage.slice(-PERSISTED_USAGE_LIMIT);
        return;
      case "ledger":
        if (typeof rec.id !== "string") return skip(rec);
        if (rec.del === true) delete r.h.ledger[rec.id];
        else if (isObject(rec.rec)) setLedger(r.h, rec.id, rec.rec);
        else skip(rec);
        return;
      case "fp": {
        const fp = rec.fp;
        if (!isObject(fp) || typeof fp.id !== "string") return skip(rec);
        const at = r.fpIndex.get(fp.id);
        if (at === void 0) {
          r.fpIndex.set(fp.id, r.h.callFingerprints.length);
          r.h.callFingerprints.push(fp);
        } else r.h.callFingerprints[at] = fp;
        return;
      }
      case "fpreset":
        r.h.callFingerprints = [];
        r.fpIndex = /* @__PURE__ */ new Map();
        return;
      default:
        skip(rec);
    }
  });
}
function finishReplay(r) {
  const usage = r.usage.slice(-PERSISTED_USAGE_LIMIT);
  const events = r.events.slice(-MAX_PERSISTED_EVENTS);
  if (usage.length) r.h.usage = usage;
  else delete r.h.usage;
  if (events.length) r.h.events = events;
  else delete r.h.events;
}
function contextTurns(r, txs) {
  return txs.map((tx) => {
    const turn = r.turns.get(tx);
    const meter = r.meters.get(tx);
    if (meter === null) delete turn.meter;
    else if (meter !== void 0) turn.meter = meter;
    return turn;
  });
}
function transcriptRowCount(record) {
  if (record.event) return 1;
  const turn = record.turn;
  return (turn.synthetic ? 0 : 1) + (turn.toolCalls?.length ?? 0);
}
function recordTx(record) {
  return (record.turn ?? record.event).tx ?? Number.MAX_SAFE_INTEGER;
}
function newestRecords(records, maxRows) {
  if (maxRows <= 0) return [];
  let rows = 0;
  let start = records.length;
  while (start > 0 && rows < maxRows) rows += transcriptRowCount(records[--start]);
  return records.slice(start);
}
function mergeBySeq(turns, events) {
  const out = [];
  const pending = [...events].sort((a, b) => a.seq - b.seq);
  let e = 0;
  for (const turn of turns) {
    while (e < pending.length && turn.rowSeq !== void 0 && pending[e].seq < turn.rowSeq) out.push({ event: pending[e++] });
    out.push({ turn });
  }
  while (e < pending.length) out.push({ event: pending[e++] });
  return out;
}
function* listSessionFiles(base, budget) {
  const slash = Math.max(base.lastIndexOf("/"), base.lastIndexOf("\\"));
  const dir = slash > 0 ? base.slice(0, slash) : "";
  const prefix = `${base.slice(slash + 1)}.`;
  const segs = [];
  const segSizes = /* @__PURE__ */ new Map();
  const ckpts = /* @__PURE__ */ new Set();
  const legacy = [];
  if (!dir || typeof logFs().readDir !== "function") return { segs, segSizes, ckpts, legacy };
  let entries;
  try {
    entries = yield* io(budget, logFs().readDir(dir));
  } catch (error) {
    if (error instanceof HistoryIoBudgetError) throw error;
    return { segs, segSizes, ckpts, legacy };
  }
  if (!Array.isArray(entries)) return { segs, segSizes, ckpts, legacy };
  for (const entry of entries) {
    const name = entry && typeof entry === "object" && typeof entry.name === "string" ? entry.name : "";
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
      const size = entry.size;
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
function* probeHeader(base, id, gen, seg, headers, blocked, budget) {
  const known = headers.get(seg);
  if (known) return known;
  const path = segmentPath(base, seg);
  const head = () => io(budget, logFs().readFileHead(path, HEADER_PROBE_BYTES));
  let raw = null;
  if (!blocked) raw = yield* head();
  else {
    try {
      raw = yield* readExisting(path, head, budget);
    } catch (error) {
      if (error instanceof HistoryIoBudgetError) throw error;
      blocked.set(seg, error);
    }
  }
  const header = raw === null ? null : parseHeader(raw);
  if (!header || header.v !== HISTORY_VERSION || header.id !== id || header.gen !== gen || header.seg !== seg || !isOrdinal(header.tx)) {
    return null;
  }
  const found = header;
  headers.set(seg, found);
  return found;
}
function* locateLog(id, base, budget) {
  budget?.setStage("locate");
  const first = segmentPath(base, 0);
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
  const headers = /* @__PURE__ */ new Map([[0, header]]);
  const blocked = /* @__PURE__ */ new Map();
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
    if (hiIdx >= 2 && (yield* probeHeader(base, id, gen, segs[hiIdx - 1], headers, blocked, budget))) {
      loIdx = hiIdx - 1;
    } else {
      while (hiIdx - loIdx > 1) {
        const midIdx = loIdx + hiIdx >> 1;
        if (yield* probeHeader(base, id, gen, segs[midIdx], headers, blocked, budget)) loIdx = midIdx;
        else hiIdx = midIdx;
      }
    }
    let restarts2 = 0;
    for (; ; ) {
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
          if (blocked.has(seg)) throw blocked.get(seg);
        }
        return { gen, last: lastSeg, headers, diskSegs: segs, diskSegSizes: listing.segSizes, diskCkpts: listing.ckpts };
      }
      if (restarts2 >= MAX_LOCATE_GAP_RESTARTS) {
        throw new HistoryIoBudgetError("locate", budget?.limit ?? HISTORY_LOAD_IO_BUDGET, budget?.used ?? 0);
      }
      logWarning(`segment ${lastSeg + 1} of session ${id} is missing or unreadable; continuing from segment ${segs[nextIdx]}`);
      loIdx = nextIdx;
      restarts2++;
      let hi = segs.length - 1;
      while (hi - loIdx > 1) {
        const mid = loIdx + hi >> 1;
        if (yield* probeHeader(base, id, gen, segs[mid], headers, blocked, budget)) loIdx = mid;
        else hi = mid;
      }
    }
  }
  let lo = 0;
  let restarts = 0;
  for (; ; ) {
    let step = 1;
    while (yield* probeHeader(base, id, gen, lo + step, headers, blocked, budget)) {
      lo += step;
      step *= 2;
    }
    let hi = lo + step;
    while (hi - lo > 1) {
      const mid = lo + hi >> 1;
      if (yield* probeHeader(base, id, gen, mid, headers, blocked, budget)) lo = mid;
      else hi = mid;
    }
    let next = -1;
    for (let seg = lo + 2; seg <= lo + LOCATE_GAP_PROBES; seg++) {
      if (yield* probeHeader(base, id, gen, seg, headers, blocked, budget)) {
        next = seg;
        break;
      }
    }
    if (next < 0) {
      for (let seg = lo + 1; seg <= lo + LOCATE_GAP_PROBES; seg++) if (blocked.has(seg)) throw blocked.get(seg);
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
function* segmentOfTx(base, id, loc, tx, hi, budget) {
  let lo = 0;
  let upper = hi;
  let found = null;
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
    const mid = lo + upper >> 1;
    const header = yield* probeHeader(base, id, loc.gen, mid, loc.headers, void 0, budget);
    if (!header) return found;
    if (header.tx <= tx) {
      found = mid;
      lo = mid + 1;
    } else upper = mid - 1;
  }
  return found;
}
function estimatedSegmentReads(sizes, seg) {
  const bytes = sizes?.get(seg);
  return bytes !== void 0 && bytes > 0 ? Math.max(1, Math.ceil(bytes / READ_CHUNK_BYTES)) : 1;
}
function missingSegmentWarning(id, seg) {
  return `History segment session-${id}.t${seg}.jsonl is missing or has an invalid header; older context could not be restored from it.`;
}
function finalizeWindow(id, ctx, turnsMap, turnBytesMap, metersMap, priorByteCut, missingSegments = []) {
  const inWindow = (tx) => tx >= ctx.from;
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
    while (kept.length && turnsMap.get(kept[0]).role === "tool") kept = kept.slice(1);
  }
  const pins = ctx.pin.filter((tx) => tx < ctx.from && turnsMap.has(tx));
  const turns = [...pins, ...kept].map((tx) => {
    const turn = turnsMap.get(tx);
    const meter = metersMap.get(tx);
    if (meter === null) delete turn.meter;
    else if (meter !== void 0) turn.meter = meter;
    return turn;
  });
  const warnings = [];
  for (const seg of missingSegments) warnings.push(missingSegmentWarning(id, seg));
  if (byteBudgetCut) {
    warnings.push(
      `Restored the newest ${kept.length} turns of the model context${pins.length ? ` (plus ${pins.length} pinned)` : ""}; older context exceeds the ${HISTORY_CONTEXT_LOAD_BYTES}-byte load budget and stays in the transcript.`
    );
  }
  return { turns, pins, kept, byteBudgetCut, warnings };
}
function* advanceHydration(pending, isCurrent) {
  const budget = new IoBudget(HISTORY_LOAD_IO_BUDGET, "context");
  const inWindow = (tx) => tx >= pending.ctx.from;
  let progress = false;
  const replayView = () => ({
    h: { version: HISTORY_VERSION, id: pending.id, turns: [], ledger: {}, callFingerprints: [], run: 0 },
    ctx: pending.ctx,
    nextTx: pending.initialNextTx,
    usage: [],
    events: [],
    fpIndex: /* @__PURE__ */ new Map(),
    turns: pending.turns,
    turnBytes: pending.turnBytes,
    meters: pending.meters,
    records: []
  });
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
        pending.byteBudgetCut = true;
        break;
      }
      return { done: false };
    }
    let parsed;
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
    let seg;
    let parsed = null;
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
  if (isSaving(pending.id)) return { done: false };
  if (isCurrent && !isCurrent()) return { done: false };
  const finalized = finalizeWindow(
    pending.id,
    pending.ctx,
    pending.turns,
    pending.turnBytes,
    pending.meters,
    pending.byteBudgetCut,
    pending.missingSegments
  );
  const cursor = cursors.get(pending.id);
  if (cursor && cursor.gen === pending.gen) {
    const expectedPins = pending.ctx.pin.filter((tx) => tx < pending.ctx.from).length;
    const nextCtxTurns = /* @__PURE__ */ new Map();
    for (const turn of finalized.turns) {
      if (typeof turn.tx === "number") {
        nextCtxTurns.set(turn.tx, cursor.state.ctxTurns.get(turn.tx) ?? turn);
      }
    }
    for (const [tx, turn] of cursor.state.ctxTurns) {
      if (tx >= pending.initialNextTx && !nextCtxTurns.has(tx)) nextCtxTurns.set(tx, turn);
    }
    cursor.state = {
      ...cursor.state,
      ctxTurns: nextCtxTurns,
      hydrating: false,
      complete: !finalized.byteBudgetCut && pending.missingSegments.length === 0 && finalized.pins.length === expectedPins,
      loadedFrom: finalized.byteBudgetCut ? finalized.kept[0] ?? pending.initialNextTx : pending.ctx.from
    };
  }
  return {
    done: true,
    turns: finalized.turns,
    ...finalized.warnings.length ? { warnings: finalized.warnings } : {}
  };
}
function* load(id) {
  return (yield* loadSession(id, 0))?.history ?? null;
}
function* peek(id) {
  const loaded = yield* loadSession(id, 0);
  return loaded ? { history: loaded.history, hydration: loaded.hydration, adopt: loaded.adopt } : null;
}
function* loadSession(id, maxRows = HISTORY_FIRST_PAGE_ROWS) {
  const read2 = yield* readLog(id, maxRows, true);
  if (!read2) return null;
  return {
    history: read2.history,
    records: read2.records,
    nextTx: read2.nextTx,
    ...read2.warnings?.length ? { warnings: read2.warnings } : {},
    ...read2.hydration ? { hydration: read2.hydration } : {},
    adopt: () => {
      unconfirmed.delete(id);
      if (!read2.cursor) {
        cursors.delete(id);
        return;
      }
      if ((writeCounts.get(id) ?? 0) !== read2.writes) read2.cursor.broken = true;
      cursors.set(id, read2.cursor);
    }
  };
}
function* readLog(id, maxRows, wait, opts) {
  const base = yield* basePath(id, false);
  if (wait) yield* awaitSaves(id, base);
  const writes = writeCounts.get(id) ?? 0;
  const budget = new IoBudget(HISTORY_LOAD_IO_BUDGET, "locate");
  const loc = yield* locateLog(id, base, budget);
  if (!loc) return yield* loadLegacy(id, base, maxRows, writes, budget);
  const segments = /* @__PURE__ */ new Map();
  const read2 = function* (seg) {
    if (!segments.has(seg)) {
      const parsed = yield* readSegment(base, id, loc.gen, seg, true, budget);
      if (parsed) loc.headers.set(seg, parsed.header);
      segments.set(seg, parsed);
    }
    return segments.get(seg) ?? null;
  };
  budget.setStage("state");
  let start = loc.last;
  let ckpt = null;
  let ckptScanned = 0;
  for (; ; ) {
    const seg = yield* read2(start);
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
  budget.setStage("context");
  const inWindow = (tx) => tx >= r.ctx.from;
  let windowBytes = 0;
  for (const [tx, bytes] of r.turnBytes) if (inWindow(tx)) windowBytes += bytes;
  let rowsLoaded = r.records.reduce((n, record) => n + transcriptRowCount(record), 0);
  const pinsRemaining = opts?.stateOnly ? [] : r.ctx.pin.filter((pin) => pin < r.ctx.from && !r.turns.has(pin));
  const missingSegments = [];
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
      let parsed;
      try {
        parsed = yield* read2(nextSeg);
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
        let seg;
        let parsed = null;
        try {
          seg = yield* segmentOfTx(base, id, loc, pin, Math.max(0, low - 1), budget);
          if (seg !== null) {
            const needed = estimatedSegmentReads(loc.diskSegSizes, seg);
            if (budget.left() < needed) break;
            parsed = yield* read2(seg);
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
  const moreWindowNeeded = !opts?.stateOnly && low > 0 && lowTxFinal > r.ctx.from && !byteBudgetCut && missingSegments.length === 0;
  const morePinsNeeded = !opts?.stateOnly && pinsRemaining.length > 0;
  const hydrating = moreWindowNeeded || morePinsNeeded;
  let turns;
  let byteWarning;
  let missingWarnings = [];
  let finalByteCut = false;
  let loadedFrom = r.ctx.from;
  let complete2 = false;
  if (hydrating) {
    const partialWindow = [...r.turns.keys()].filter(inWindow).sort((a, b) => a - b);
    const loadedPins = r.ctx.pin.filter((tx) => tx < r.ctx.from && r.turns.has(tx));
    turns = contextTurns(r, [...loadedPins, ...partialWindow]);
  } else {
    const finalized = finalizeWindow(id, r.ctx, r.turns, r.turnBytes, r.meters, byteBudgetCut, missingSegments);
    turns = finalized.turns;
    finalByteCut = finalized.byteBudgetCut;
    missingWarnings = missingSegments.map((seg) => missingSegmentWarning(id, seg));
    byteWarning = finalByteCut ? finalized.warnings[finalized.warnings.length - 1] : void 0;
    loadedFrom = finalByteCut ? finalized.kept[0] ?? r.nextTx : r.ctx.from;
    complete2 = !finalByteCut && missingSegments.length === 0 && finalized.pins.length === r.ctx.pin.filter((tx) => tx < r.ctx.from).length;
  }
  finishReplay(r);
  const h = r.h;
  h.turns = turns;
  validated(id, h);
  if (h.occupancy) h.occupancy = { ...h.occupancy, measured: false };
  let nextRow = h.nextRow ?? 0;
  for (const turn of r.turns.values()) if (turn.rowSeq !== void 0 && turn.rowSeq >= nextRow) nextRow = turn.rowSeq + 1;
  for (const event of r.events) if (event.seq >= nextRow) nextRow = event.seq + 1;
  if (nextRow > (h.nextRow ?? 0)) h.nextRow = nextRow;
  const inboundSnap = snapshotInbound(h.inbound);
  const state = {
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
    ctxTurns: new Map(turns.map((turn) => [turn.tx, turn])),
    complete: complete2,
    ...hydrating ? { hydrating: true } : {},
    loadedFrom,
    usage: (h.usage ?? []).slice(),
    events: (h.events ?? []).slice(),
    ledger: new Map(Object.keys(h.ledger).map((key) => [key, h.ledger[key]])),
    fps: (h.callFingerprints ?? []).map(({ id: fpId, argsDigest, state: fpState }) => ({ id: fpId, argsDigest, state: fpState })),
    nextTx: r.nextTx
  };
  const tail = segments.get(loc.last) ?? null;
  const cursor = {
    base,
    gen: loc.gen,
    seg: loc.last,
    segBytes: tail?.bytes ?? 0,
    // A tail read whole and ending in a complete line is the rewrite base on hosts without appendFile.
    ...canAppend() || !tail || tail.torn ? {} : { tail: tail.text },
    // After a torn, partly read or unread tail a save opens a new segment: never append to or rewrite it.
    rotate: !tail || tail.torn,
    headers: loc.headers,
    diskSegSizes: loc.diskSegSizes,
    state
  };
  const replayed = r.records.slice();
  const answered = h.turns.length;
  recover(h);
  for (const turn of h.turns.slice(answered)) r.records.push({ turn });
  if (byteWarning) {
    const seq = h.nextRow ?? 0;
    h.nextRow = seq + 1;
    const event = {
      id: `row_${id}_${seq}`,
      type: "system",
      content: byteWarning,
      systemSubtype: "warning",
      seq
    };
    appendPersistedEvent(h, event);
    r.records.push({ event });
  }
  r.records.sort((a, b) => recordTx(a) - recordTx(b));
  const hydration = hydrating ? {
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
    byteBudgetCut
  } : void 0;
  return {
    history: h,
    records: newestRecords(r.records, maxRows),
    replayed,
    nextTx: r.nextTx,
    ...missingWarnings.length ? { warnings: missingWarnings } : {},
    ...hydration ? { hydration } : {},
    cursor,
    writes
  };
}
function* loadLegacy(id, base, maxRows, writes, budget) {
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
  const maxListed = listedSegs.length ? listedSegs[listedSegs.length - 1] : void 0;
  for (let seg = 1; ; seg++) {
    if (maxListed !== void 0 && seg > maxListed) break;
    const raw = yield* readWhole(legacySegmentPath(base, seg), budget);
    const next = raw === null ? null : parseHeader(raw.text);
    if (!next || next.v !== LEGACY_HISTORY_VERSION || next.id !== id || next.gen !== header.gen || next.seg !== seg) break;
    raws.push(raw.text);
  }
  const h = validated(id, legacyReplay(id, raws));
  if (h.occupancy) h.occupancy = { ...h.occupancy, measured: false };
  recover(h);
  const merged = mergeBySeq(h.turns, h.events ?? []);
  return { history: h, records: newestRecords(merged, maxRows), replayed: [], nextTx: merged.length, writes };
}
function keepRanges(list, ranges) {
  if (!Array.isArray(ranges)) return null;
  const kept = [];
  let last = 0;
  for (const range of ranges) {
    if (!Array.isArray(range) || range.length !== 2) return null;
    const [start, end] = range;
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < last || end <= start || end > list.length) {
      return null;
    }
    for (let i = start; i < end; i++) kept.push(list[i]);
    last = end;
  }
  return kept;
}
function legacyReplay(id, segments) {
  const h = { version: HISTORY_VERSION, id, turns: [], ledger: {}, callFingerprints: [], run: 0 };
  let usage = [];
  let events = [];
  let fpIndex = /* @__PURE__ */ new Map();
  segments.forEach((raw, s) => {
    const where = `legacy segment ${s}`;
    const skip = (record) => logWarning(`skipped an invalid ${String(record.t)} record in ${where}`);
    for (const r of parseLines(raw, where).records) {
      switch (r.t) {
        case "profile":
          if (!isObject(r.profile)) skip(r);
          else h.profile = r.profile;
          break;
        case "state":
          if (r.unset !== void 0 && (!Array.isArray(r.unset) || r.unset.some((key) => !STATE_KEYS.some((allowed) => allowed === key)))) {
            skip(r);
            break;
          }
          for (const key of STATE_KEYS) {
            if (Object.prototype.hasOwnProperty.call(r, key)) h[key] = r[key];
          }
          for (const key of r.unset ?? []) delete h[key];
          break;
        case "compaction":
          if (r.compaction === null) delete h.compaction;
          else if (isObject(r.compaction)) h.compaction = r.compaction;
          else skip(r);
          break;
        case "keep": {
          const lists = { turns: h.turns, usage, events, fps: h.callFingerprints };
          const list = typeof r.list === "string" ? lists[r.list] : void 0;
          const kept = list ? keepRanges(list, r.ranges) : null;
          if (!kept) {
            skip(r);
            break;
          }
          if (r.list === "turns") h.turns = kept;
          else if (r.list === "usage") usage = kept;
          else if (r.list === "events") events = kept;
          else {
            h.callFingerprints = kept;
            fpIndex = new Map(h.callFingerprints.map((fp, i) => [fp.id, i]));
          }
          break;
        }
        case "turn":
          if (!isObject(r.turn)) skip(r);
          else h.turns.push(r.turn);
          break;
        case "usage":
          if (!isObject(r.usage)) skip(r);
          else usage.push(r.usage);
          break;
        case "event":
          if (!isObject(r.event)) skip(r);
          else events.push(r.event);
          break;
        case "ledger":
          if (typeof r.id !== "string") skip(r);
          else if (r.del === true) delete h.ledger[r.id];
          else if (isObject(r.rec)) setLedger(h, r.id, r.rec);
          else skip(r);
          break;
        case "fp": {
          const fp = r.fp;
          if (!isObject(fp) || typeof fp.id !== "string") {
            skip(r);
            break;
          }
          const at = fpIndex.get(fp.id);
          if (at === void 0) {
            fpIndex.set(fp.id, h.callFingerprints.length);
            h.callFingerprints.push(fp);
          } else h.callFingerprints[at] = fp;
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
function decodeHistoryLog(id, raws) {
  const decoded = decodeLog(id, raws);
  return decoded ? decoded.history : null;
}
function decodeTranscript(id, raws) {
  const decoded = decodeLog(id, raws);
  return decoded ? decoded.transcript : [];
}
function decodeLog(id, raws) {
  const first = raws[0];
  if (first === null || first === void 0) return null;
  const header = parseHeader(first);
  if (!header) throw new Error("invalid persisted history");
  if (header.v === LEGACY_HISTORY_VERSION) {
    const legacy = [first];
    for (let seg = 1; seg < raws.length; seg++) {
      const next = raws[seg] ? parseHeader(raws[seg]) : null;
      if (!next || next.gen !== header.gen || next.seg !== seg) break;
      legacy.push(raws[seg]);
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
    const parsed = parseLines(raw, `segment ${seg}`);
    replaySegment(r, {
      header: segHeader,
      records: parsed.records,
      sizes: parsed.sizes,
      bytes: 0,
      text: "",
      torn: parsed.torn
    }, { state: true, rows: false });
  }
  const all = [...r.turns.keys()].sort((a, b) => a - b);
  const pins = new Set(r.ctx.pin);
  const turns = contextTurns(r, all.filter((tx) => tx >= r.ctx.from || pins.has(tx)));
  finishReplay(r);
  r.h.turns = turns;
  return { history: validated(id, r.h), transcript: all.map((tx) => r.turns.get(tx)) };
}
function* readTranscriptPage(id, beforeTx, maxRows, gen) {
  const cursor = cursors.get(id);
  if (!cursor) throw new Error("session is not open");
  if (gen !== void 0 && (gen !== cursor.gen || !isOrdinal(beforeTx) || beforeTx > cursor.state.nextTx)) {
    throw new Error("invalid cursor");
  }
  if (!isOrdinal(beforeTx) || beforeTx === 0) return { records: [], cursor: null, gen: cursor.gen };
  const budget = new IoBudget(HISTORY_PAGE_IO_BUDGET, "page");
  const loc = {
    gen: cursor.gen,
    last: cursor.seg,
    headers: cursor.headers,
    diskSegSizes: cursor.diskSegSizes
  };
  let seg = yield* segmentOfTx(cursor.base, id, loc, beforeTx - 1, cursor.seg, budget);
  const collected = [];
  let rows = 0;
  let full = false;
  let retry = null;
  let emptyStreak = 0;
  let earliestSeenTx = beforeTx;
  let progress = false;
  while (seg !== null && seg >= 0 && !full) {
    let records;
    let segStartTx;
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
      let parsed;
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
    if (segStartTx !== void 0 && segStartTx < earliestSeenTx) earliestSeenTx = segStartTx;
    if (full || seg === 0) break;
    if (addedHere === 0 && segStartTx !== void 0 && segStartTx > 0) {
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
function validated(id, h) {
  if (h.id !== id || !Array.isArray(h.turns) || !h.ledger || typeof h.ledger !== "object" || Array.isArray(h.ledger) || !h.profile) {
    throw new Error("invalid persisted history");
  }
  validateFingerprints(h.callFingerprints);
  if (h.profile.context !== void 0) {
    if (typeof h.profile.context === "string") {
      if (h.profile.context.length > 16384) throw new Error("invalid persisted history context");
    } else {
      validateSpecializationContext(h.profile.context);
    }
  }
  if (h.events !== void 0 && !Array.isArray(h.events)) {
    throw new Error("invalid persisted history events");
  }
  return h;
}

// rotterdom/src/policy.ts
function permitted(profile, name, rootWritable = true) {
  if (profile.decisionOnly) return false;
  if (!profile.allow.includes(name) || profile.deny.includes(name) || profile.deny.includes("*")) return false;
  const spec = TOOL_SPECS.find((tool) => tool.name === name);
  if (spec) {
    if (spec.effect === "write" && profile.readOnly) return false;
    if (!rootWritable && (name === "shell" || name === "write_file" || name === "edit_file")) return false;
    if (spec.domios) {
      if (!profile.ownTab?.bindingNonce) return false;
      if (spec.target && !profile.targets?.[spec.target]?.length) return false;
      if (spec.effect === "write" && (!rootWritable || profile.deny.includes("shell"))) return false;
    }
    return true;
  }
  const ref = parseExternalToolRef(name);
  if (ref?.kind === "plugin") {
    if (!profile.ownTab?.bindingNonce) return false;
    const verb = indexPluginVerbs(profile.pluginVerbs).get(name);
    if (!verb) return false;
    if (profile.readOnly && !verb.readOnly) return false;
    return true;
  }
  return false;
}
function offeredTools(profile, rootWritable = true) {
  if (profile.decisionOnly) return [];
  const out = [];
  const seen = /* @__PURE__ */ new Set();
  if (profile.toolPolicy === "exclusive") {
    for (const name of profile.allow) {
      if (seen.has(name)) continue;
      if (permitted(profile, name, rootWritable)) {
        seen.add(name);
        out.push(name);
      }
    }
    return out;
  }
  for (const spec of TOOL_SPECS) {
    if (permitted(profile, spec.name, rootWritable)) {
      seen.add(spec.name);
      out.push(spec.name);
    }
  }
  for (const name of profile.allow) {
    if (seen.has(name)) continue;
    if (parseExternalToolRef(name)?.kind === "plugin" && permitted(profile, name, rootWritable)) {
      seen.add(name);
      out.push(name);
    }
  }
  return out;
}
function inside(root, path, windows = false) {
  const norm = (s) => {
    const value = s.replace(/\\/g, "/").replace(/\/+$/, "");
    return windows ? value.toLowerCase() : value;
  };
  const r = norm(root), p = norm(path);
  return p === r || p.startsWith(`${r}/`);
}
function relativePath(root, path) {
  if (!path || /[\x00-\x1f]/.test(path) || /^[\\/]|^[A-Za-z]:/.test(path)) throw new Error("path must be root-relative");
  const parts = path.replace(/\\/g, "/").split("/");
  if (parts.some((p) => !p || p === "." || p === ".." || /[:]/.test(p) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(p) || /[. ]$/.test(p))) throw new Error("unsafe path");
  return `${root.replace(/[\\/]+$/, "")}/${parts.join("/")}`;
}
function edited(content, expected, old, replacement) {
  if (content !== expected) throw new Error("stale content");
  if (!old || content.indexOf(old) < 0 || content.indexOf(old) !== content.lastIndexOf(old)) throw new Error("edit requires one unique match");
  return content.replace(old, () => replacement);
}
function applyEdits(content, expected, ops) {
  if (content !== expected) throw new Error("stale content");
  let current = content;
  let replacements = 0;
  for (let i = 0; i < ops.length; i++) {
    const op = ops[i];
    if (!op.old) throw new Error(`edit[${i}] requires non-empty old text`);
    if (op.replace_all) {
      const parts = current.split(op.old);
      if (parts.length < 2) throw new Error(`edit[${i}] target not found`);
      replacements += parts.length - 1;
      current = parts.join(op.new);
    } else {
      const first = current.indexOf(op.old);
      if (first < 0) throw new Error(`edit[${i}] target not found`);
      if (first !== current.lastIndexOf(op.old)) throw new Error(`edit[${i}] requires one unique match (or set replace_all: true)`);
      current = current.slice(0, first) + op.new + current.slice(first + op.old.length);
      replacements += 1;
    }
  }
  return { next: current, replacements };
}
function globPattern(pattern) {
  if (pattern.length > 256) throw new Error("glob too long");
  let out = "^";
  for (let i = 0; i < pattern.length; i++) {
    if (pattern[i] === "*" && pattern[i + 1] === "*") {
      i++;
      if (pattern[i + 1] === "/") {
        i++;
        out += "(?:.*/)?";
      } else out += ".*";
    } else if (pattern[i] === "*") out += "[^/]*";
    else if (pattern[i] === "?") out += "[^/]";
    else if (pattern[i] === "{") {
      const close2 = pattern.indexOf("}", i + 1);
      if (close2 > i + 1 && !pattern.slice(i + 1, close2).includes("{")) {
        const alts = pattern.slice(i + 1, close2).split(",").map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
        out += `(?:${alts.join("|")})`;
        i = close2;
        continue;
      }
      out += "\\{";
    } else out += pattern[i].replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(out + "$");
}

// rotterdom/src/instanceCli.ts
function instanceBinDir() {
  try {
    const dir = stateDir(host.dataDir(), "bin");
    if (!dir) return null;
    return dir;
  } catch {
    return null;
  }
}

// rotterdom/src/domios.ts
function domiosCommand(profile, tool, raw) {
  const externalRef = parseExternalToolRef(tool);
  if (externalRef?.kind === "plugin") {
    if (!permitted(profile, tool)) throw new Error("external plugin action refused before acceptance");
    return buildExternalPluginArgs(tool, raw);
  }
  const spec = TOOL_SPECS.find((entry) => entry.name === tool && entry.domios);
  if (!spec) return null;
  const a = canonicalToolArgs(tool, raw, profile.ownTab?.id);
  if (!permitted(profile, tool)) throw new Error("native Domios action refused before acceptance");
  const scoped = (kind, value) => {
    if (!value || value.startsWith("-") || !(profile.targets?.[kind]?.includes(value) || kind === "tabs" && value === profile.ownTab?.id && profile.targets?.tabs?.includes("self"))) {
      throw new Error(`target outside profile ${kind} scope`);
    }
    return value;
  };
  const id = (value) => {
    if (!value || value.length > 256 || !/^[A-Za-z0-9_.:-]+$/.test(value) || value.startsWith("-")) {
      throw new Error("invalid native identity");
    }
    return value;
  };
  switch (tool) {
    case "identify":
      return { args: ["identify", "--json"] };
    case "tab_list":
      return { args: ["tab", "list", "--json"] };
    case "plan_list":
      return { args: ["plan", "list", "--workspace", "--json"] };
    case "plan_get":
      return { args: ["plan", "get", id(scoped("plans", a.plan)), "--json"] };
    case "mem_search":
      return { args: ["mem", "search", "--json", "--", a.query] };
    case "mem_get":
      return { args: ["mem", "get", id(a.id), "--json"] };
    case "mem_save":
      return { args: ["mem", "save", "--kind", a.kind, "--area", scoped("memoryAreas", a.area), `--title=${a.title}`, "--json", "-"], stdin: a.text };
    case "blueprint_list":
      return { args: ["blueprint", "list", "--json"] };
    case "tab_read":
      return { args: ["tab", "get-text", "--tab", id(scoped("tabs", a.tab))] };
    case "agent_list":
      return { args: ["agent", "ledger", "--json"] };
    case "agent_inspect":
      return { args: ["tab", "inspect", "--tab", id(scoped("tabs", a.tab)), "--json"] };
    case "agent_compact":
      return { args: ["agent", "compact", "--tab", id(scoped("tabs", a.tab)), "--json"] };
    case "agent_spawn":
      return { args: ["agent", "spawn", id(scoped("providers", a.provider)), "--parent-tab", id(profile.ownTab.id), `--description=${a.description}`, "--task-file", "-", ...a.model ? [`--model=${a.model}`] : [], "--json"], stdin: a.task };
    case "tab_describe":
      return { args: ["tab", "describe", "--tab", id(scoped("tabs", a.tab)), "--", a.description] };
    case "send":
      return { args: ["send", "--tab", id(scoped("tabs", a.tab)), "--require-agent", "--from-pad", "-", "--json"], stdin: a.text };
    case "report":
      return { args: ["agent", "report", "--from-pad", "-", "--json"], stdin: a.text };
    case "plan_report":
      return { args: ["agent", "report", "--plan", id(scoped("plans", a.plan)), "--from-pad", "-", "--json"], stdin: a.text };
    case "blueprint_input":
      return { args: ["blueprint", "input", id(scoped("blueprints", a.blueprint)), "--from-pad", "-", "--json"], stdin: a.text };
    case "blueprint_stop":
      return { args: ["blueprint", "stop", id(scoped("blueprints", a.blueprint)), "--json"] };
    case "notify":
      return { args: ["notify", "send", "--from-pad", "-", "--level", a.level, "--severity", a.severity, "--json", "--", a.title], stdin: a.text };
    default:
      return null;
  }
}
function* startDomios(profile, name, rawArgs, deadline) {
  const command = domiosCommand(profile, name, rawArgs);
  if (!command) return null;
  const dir = instanceBinDir();
  if (!dir) throw new Error("instance CLI directory unavailable");
  const bin = `${dir.replace(/[\\/]+$/, "")}/${host.platform() === "windows" ? "codeterm.exe" : "codeterm"}`;
  let result;
  try {
    result = yield* ioValue({
      op: "execStart",
      options: {
        bin,
        args: command.args,
        ...command.stdin === void 0 ? {} : { stdin: command.stdin },
        timeoutMs: Math.max(1, Math.min(3e4, deadline - host.unixNowMs()))
      }
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const preStartRefusal = /not allowed|permission|denied|grant|blocked|disabled/i.test(msg);
    if (!isEffectful(name, profile) || preStartRefusal) {
      throw err instanceof Error ? err : new Error(msg);
    }
    throw new EffectUnconfirmed();
  }
  if (!result.jobId) throw new EffectUnconfirmed();
  return { jobId: result.jobId, domios: true };
}
function nativeOutcome(name, raw) {
  if (!raw || typeof raw !== "object") return "unconfirmed";
  const result = raw;
  if (result.code !== 0 || result.error) return "unconfirmed";
  if (name !== "send") return "confirmed";
  try {
    const envelope = JSON.parse(result.stdout || "null");
    const receipt2 = envelope?.result ?? envelope;
    return receipt2?.ok === true && receipt2.bytes_written === true && receipt2.delivery === "sent" ? "confirmed" : "unconfirmed";
  } catch {
    return "unconfirmed";
  }
}

// rotterdom/src/runtime.ts
var MAX_FILE = 128 * 1024;
var IO_BUDGET = 160;
var SEARCH_WALK_BUDGET = 64;
var SEARCH_TIMEOUT_MS = 3e4;
var MAX_MATCHES = 200;
var SKIP_DIRS = ["node_modules", ".git", "target", "dist", ".next", ".turbo", ".venv", "__pycache__"];
var IoBudget2 = class {
  constructor(limit) {
    this.limit = limit;
    this.used = 0;
  }
  left() {
    return this.limit - this.used;
  }
  *run(steps) {
    let next = steps.next();
    while (!next.done) {
      this.used++;
      let reply;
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
};
function searchArgs(backend, q) {
  const mode = q.regex ? [] : ["-F"];
  const ci = q.ci ? ["-i"] : [];
  const context = q.context ? ["-C", String(q.context)] : [];
  if (backend === "rg") {
    const globs = [
      ...q.rawPattern === "**/*" ? [] : ["-g", q.rawPattern],
      ...q.skipped.flatMap((dir) => ["-g", `!${dir}/`])
    ];
    return [
      "--no-config",
      "--null",
      "--line-number",
      "--column",
      "--no-heading",
      "--color",
      "never",
      "--hidden",
      "--max-filesize",
      `${MAX_FILE / 1024}K`,
      "--max-columns",
      "500",
      "--max-columns-preview",
      "--max-count",
      String(MAX_MATCHES),
      ...mode,
      ...ci,
      ...context,
      ...globs,
      "-e",
      q.text,
      "--",
      q.normRoot
    ];
  }
  return [
    "-c",
    "core.quotepath=off",
    "-C",
    q.normRoot,
    "grep",
    "-z",
    "-n",
    "--column",
    "-I",
    "--untracked",
    "--no-color",
    ...q.regex ? ["-E"] : mode,
    ...ci,
    ...context,
    "-e",
    q.text,
    "--",
    `:(glob)${q.rawPattern}`
  ];
}
function* searchWith(backend, q) {
  let res;
  try {
    res = yield* host.io.exec({ bin: backend, args: searchArgs(backend, q), timeoutMs: q.timeoutMs });
  } catch {
    return null;
  }
  if (!res || typeof res.code !== "number") return null;
  const clipped = Boolean(res.outputTooLarge || res.truncated);
  if (res.error && !clipped) return null;
  const stdout = res.stdout || "";
  if (backend === "git" && res.code !== 0 && res.code !== 1) return null;
  if (backend === "rg" && res.code !== 0 && res.code !== 1 && !stdout.trim()) {
    const detail = (res.stderr || "").trim().split(/\r?\n/)[0] || `exit ${res.code}`;
    throw new Error(`search failed: ${headUnits(detail, 300)}`);
  }
  const windows = host.platform() === "windows";
  const prefix = `${q.normRoot}/`;
  const files = /* @__PURE__ */ new Map();
  const lines = stdout.split("\n");
  if (clipped && !stdout.endsWith("\n")) lines.pop();
  for (const raw of lines) {
    const line2 = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
    const cut = line2.indexOf("\0");
    if (cut < 0) continue;
    let path = line2.slice(0, cut);
    const rest = line2.slice(cut + 1);
    let no;
    let text;
    let hit;
    if (backend === "rg") {
      const m = /^(\d+):\d+:/.exec(rest) || /^(\d+)-/.exec(rest);
      if (!m) continue;
      no = Number(m[1]);
      text = rest.slice(m[0].length);
      hit = m[0].endsWith(":");
      if (windows) path = path.replace(/\\/g, "/");
      const head = path.slice(0, prefix.length);
      if (!(windows ? head.toLowerCase() === prefix.toLowerCase() : head === prefix)) continue;
      path = path.slice(prefix.length);
    } else {
      const parts = rest.split("\0");
      if (parts.length < 2 || !/^\d+$/.test(parts[0])) continue;
      no = Number(parts[0]);
      hit = parts.length >= 3;
      text = hit ? parts.slice(2).join("\0") : parts[1];
    }
    try {
      relativePath(q.root, path);
    } catch {
      continue;
    }
    const segments = path.split("/");
    if (!q.pattern.test(path) || segments.slice(0, -1).some((seg) => q.skipped.includes(seg))) continue;
    let file = files.get(path);
    if (!file) files.set(path, file = /* @__PURE__ */ new Map());
    file.set(no, { text: headUnits(text, 500), hit });
  }
  const matches = [];
  let truncated = clipped;
  for (const path of [...files.keys()].sort()) {
    const file = files.get(path);
    for (const no of [...file.keys()].sort((x, y) => x - y)) {
      if (!file.get(no).hit) continue;
      if (matches.length >= MAX_MATCHES) {
        truncated = true;
        break;
      }
      const hit = { path, line: no, text: file.get(no).text };
      if (q.context > 0) {
        hit.before = [];
        for (let n = Math.max(1, no - q.context); n < no; n++) if (file.has(n)) hit.before.push(file.get(n).text);
        hit.after = [];
        for (let n = no + 1; n <= no + q.context && file.has(n); n++) hit.after.push(file.get(n).text);
      }
      matches.push(hit);
    }
    if (truncated && matches.length >= MAX_MATCHES) break;
  }
  return { matches, truncated };
}
function ownPadDir(profile) {
  const tabId = profile.ownTab?.id || profile.identity?.tabId;
  if (!tabId || !/^[A-Za-z0-9_-]{4,64}$/.test(tabId)) return null;
  const dataDir = typeof host.dataDir === "function" ? host.dataDir() : "";
  if (!dataDir) return null;
  return `${dataDir.replace(/[\\/]+$/, "")}/runtime/agent-pads/${tabId}`;
}
function matchOwnPadRelative(padRoot, name, windows) {
  if (name.startsWith("pad:")) return name.slice(4).replace(/^[\\/]+/, "");
  const norm = (s) => s.replace(/^\\\\\?\\/, "").replace(/\\/g, "/").replace(/\/+$/, "");
  const pNorm = windows ? norm(padRoot).toLowerCase() : norm(padRoot);
  const nNorm = windows ? norm(name).toLowerCase() : norm(name);
  if (nNorm.startsWith(`${pNorm}/`)) return norm(name).slice(norm(padRoot).length + 1);
  return null;
}
function* confinedPath(profile, name, writing = false) {
  const windows = host.platform() === "windows";
  const padDir = ownPadDir(profile);
  const padRel = padDir ? matchOwnPadRelative(padDir, name, windows) : null;
  let root;
  let relName;
  if (padDir && padRel !== null) {
    if (writing) yield* host.io.fs.makeDirs(padDir);
    root = yield* host.io.fs.canonicalPath(padDir);
    if (!root) throw new Error("agent pad unavailable or denied by host");
    relName = padRel;
  } else {
    root = yield* host.io.fs.canonicalPath(profile.root);
    if (!root) throw new Error("root unavailable or denied by host");
    relName = name;
  }
  const path = relativePath(root, relName);
  const parts = path.slice(root.length + 1).split("/");
  let current = root;
  for (let i = 0; i < parts.length; i++) {
    current += `/${parts[i]}`;
    const canonical = yield* host.io.fs.canonicalPath(current);
    if (!canonical) {
      if (writing && !(yield* host.io.fs.fileExists(current))) {
        if (i < parts.length - 1) {
          yield* host.io.fs.makeDirs(current);
          const created = yield* host.io.fs.canonicalPath(current);
          if (!created || !inside(root, created, windows) || (yield* host.io.fs.isSymlink(current)) !== false) {
            throw new Error("symlink or root escape refused");
          }
          continue;
        }
        return current;
      }
      throw new Error("path unavailable or denied by host");
    }
    if (!inside(root, canonical, windows) || (yield* host.io.fs.isSymlink(current)) !== false) {
      throw new Error("symlink or root escape refused");
    }
  }
  return current;
}
function* read(path) {
  const content = yield* host.io.fs.readFileHead(path, MAX_FILE + 1);
  if (content === null) throw new Error("read unavailable or denied by host");
  if (content.length > MAX_FILE || utf8Length(content) > MAX_FILE) {
    throw new Error("file exceeds read limit");
  }
  return content;
}
var WINDOWS_HIDDEN_START_PROCESS = "function Start-Process { if (@($args | Where-Object { $_ -is [string] -and $_ -match '^-(nnw|no\\w*|wi\\w*)(:.*)?$' }).Count) { Microsoft.PowerShell.Management\\Start-Process @args } else { Microsoft.PowerShell.Management\\Start-Process @args -WindowStyle Hidden } }; ";
function* execute(profile, name, raw, deadline) {
  if (!permitted(profile, name, yield* ioValue({ op: "projectWriteAllowed", root: profile.root }))) {
    throw new Error(`tool refused: ${name}`);
  }
  if (parseExternalToolRef(name)?.kind === "plugin") {
    const ext = yield* startDomios(profile, name, raw, deadline);
    if (ext) return ext;
  }
  const a = checkToolArgs(name, raw);
  const domios = yield* startDomios(profile, name, a, deadline);
  if (domios) return domios;
  if (name === "shell") {
    if (!a.command || a.command.length > 32768) throw new Error("invalid shell command");
    const workdir = a.cwd ? yield* confinedPath(profile, a.cwd) : yield* host.io.fs.canonicalPath(profile.root);
    if (!workdir) throw new Error("root unavailable or denied by host");
    const windows = host.platform() === "windows";
    const cmd = windows ? `${WINDOWS_HIDDEN_START_PROCESS}Set-Location -LiteralPath ${host.shell.quoteFor(workdir, "windows")}; if (!$?) { exit 1 }; ${a.command}` : `cd ${host.shell.quoteFor(workdir, host.platform())} && ${a.command}`;
    const reqTimeout = typeof a.timeout_ms === "number" ? Math.max(1e3, Math.min(3e5, a.timeout_ms)) : 12e4;
    let result;
    try {
      result = yield* ioValue({
        op: "execStart",
        options: {
          bin: windows ? "powershell" : "sh",
          args: windows ? ["-NoProfile", "-NonInteractive", "-Command", cmd] : ["-c", cmd],
          timeoutMs: Math.max(1, Math.min(reqTimeout, deadline - host.unixNowMs()))
        }
      });
    } catch {
      throw new EffectUnconfirmed();
    }
    if (!result.jobId) throw new EffectUnconfirmed();
    return { jobId: result.jobId };
  }
  if (name === "read_file") {
    const rawContent = yield* read(yield* confinedPath(profile, a.path));
    const lines = rawContent.split(/\r?\n/);
    const totalLines = lines.length;
    const hasRange = a.offset !== void 0 || a.limit !== void 0 || a.numbered !== void 0;
    if (!hasRange) return { content: rawContent, totalLines };
    const startLine = Math.max(1, Math.min(totalLines, typeof a.offset === "number" ? a.offset : 1));
    const maxLines = Math.max(1, Math.min(2e3, typeof a.limit === "number" ? a.limit : 400));
    const endLine = Math.min(totalLines, startLine + maxLines - 1);
    const slice = lines.slice(startLine - 1, endLine);
    const numbered = a.numbered !== false;
    const content = numbered ? slice.map((line2, idx) => `${startLine + idx}: ${line2}`).join("\n") : slice.join("\n");
    return { content, startLine, endLine, totalLines, truncated: endLine < totalLines };
  }
  if (name === "write_file" || name === "edit_file") {
    const path = yield* confinedPath(profile, a.path, name === "write_file");
    const before = (yield* host.io.fs.fileExists(path)) ? yield* read(path) : "";
    const expected = a.expected !== void 0 ? a.expected : before;
    if (before !== expected) throw new Error("stale content");
    let next;
    let replacements = 0;
    if (name === "edit_file") {
      const ops = Array.isArray(a.edits) ? a.edits : [{ old: a.old, new: a.new, ...a.replace_all ? { replace_all: true } : {} }];
      const applied = applyEdits(before, expected, ops);
      next = applied.next;
      replacements = applied.replacements;
    } else {
      next = a.content;
    }
    if (utf8Length(next) > MAX_FILE) throw new Error("write exceeds limit");
    const windows = host.platform() === "windows";
    const lockPath = windows ? `${path}.rotterdom.lock` : path;
    const lock = yield* host.io.fs.lockFile(lockPath);
    if (!lock) throw new Error("file lock unavailable or denied by host");
    let attempted = false;
    try {
      const content = (yield* host.io.fs.fileExists(path)) ? yield* read(path) : "";
      if (content !== expected) throw new Error("stale content");
      attempted = true;
      if (!(yield* host.io.fs.writeFileAtomic(path, next))) throw new Error("write failed or denied by host");
      return name === "edit_file" ? { path: a.path, written: true, replacements } : { path: a.path, written: true };
    } catch (error) {
      if (attempted) throw new EffectUnconfirmed();
      throw error;
    } finally {
      try {
        yield* host.io.fs.unlockFile(lock);
        if (windows) yield* host.io.fs.removeFile(lockPath);
      } catch (error) {
        if (attempted) throw new EffectUnconfirmed();
        throw error;
      }
    }
  }
  if (name === "glob" || name === "search") {
    const rawPattern = a.pattern || "**/*";
    const pattern = globPattern(rawPattern);
    if (name === "search" && (!a.text || a.text.length > 4096)) throw new Error("invalid search text");
    const budget = new IoBudget2(IO_BUDGET);
    const root = yield* budget.run(host.io.fs.canonicalPath(profile.root));
    if (!root) throw new Error("root unavailable or denied by host");
    const normRoot = root.replace(/^\\\\\?\\/, "").replace(/\\/g, "/").replace(/\/+$/, "");
    const skipped = SKIP_DIRS.filter((dir) => !rawPattern.includes(dir));
    if (name === "search") {
      const query = {
        text: a.text,
        regex: a.regex === true,
        ci: a.case_insensitive === true,
        context: typeof a.context === "number" ? Math.max(0, Math.min(5, a.context)) : 0,
        rawPattern,
        pattern,
        skipped,
        root,
        normRoot,
        timeoutMs: Math.max(1e3, Math.min(SEARCH_TIMEOUT_MS, deadline - host.unixNowMs()))
      };
      for (const backend of ["rg", "git"]) {
        const found = yield* budget.run(searchWith(backend, query));
        if (found) return found;
      }
    }
    const maxDepth = rawPattern.includes("**") ? 8 : Math.min(8, rawPattern.split("/").length - 1);
    const files = [];
    const queue = [{ path: root, depth: 0 }];
    let visited = 0;
    let budgetExceeded = false;
    const walkLimit = name === "glob" ? IO_BUDGET : SEARCH_WALK_BUDGET;
    while (queue.length && !budgetExceeded) {
      if (budget.used >= walkLimit) {
        budgetExceeded = true;
        break;
      }
      const dir = queue.shift();
      const entries = yield* budget.run(host.io.fs.readDir(dir.path));
      if (!Array.isArray(entries)) continue;
      for (const entry of entries.sort((x, y) => x.path.localeCompare(y.path))) {
        const normEntry = entry.path.replace(/^\\\\\?\\/, "").replace(/\\/g, "/");
        const rel = normEntry.startsWith(`${normRoot}/`) ? normEntry.slice(normRoot.length + 1) : normEntry.slice(normRoot.length + 1);
        const seg = entry.name || rel.split("/").pop() || "";
        if (entry.isDir && skipped.includes(seg)) continue;
        if (++visited > 2e3) {
          budgetExceeded = true;
          break;
        }
        try {
          relativePath(root, rel);
        } catch {
          continue;
        }
        if (entry.isDir && dir.depth < maxDepth) queue.push({ path: entry.path, depth: dir.depth + 1 });
        if (entry.isFile && pattern.test(rel)) files.push(rel);
      }
    }
    if (name === "glob") return { files: files.sort().slice(0, 200), truncated: budgetExceeded || files.length > 200 };
    const useRegex = a.regex === true;
    const ci = a.case_insensitive === true;
    const ctxLines = typeof a.context === "number" ? Math.max(0, Math.min(5, a.context)) : 0;
    let matcher;
    if (useRegex) {
      let re;
      try {
        re = new RegExp(a.text, ci ? "i" : "");
      } catch (err) {
        throw new Error(`invalid regex: ${String(err)}`);
      }
      matcher = (line2) => re.test(line2);
    } else if (ci) {
      const needle = a.text.toLowerCase();
      matcher = (line2) => line2.toLowerCase().includes(needle);
    } else {
      matcher = (line2) => line2.includes(a.text);
    }
    const matches = [];
    for (const file of files.sort()) {
      if (budget.left() < 2 * file.split("/").length + 2) return { matches, truncated: true };
      let content;
      try {
        content = yield* budget.run(read(yield* budget.run(confinedPath(profile, file))));
      } catch {
        continue;
      }
      const lines = content.split(/\r?\n/);
      for (let i = 0; i < lines.length; i++) {
        if (matcher(lines[i])) {
          const hit = {
            path: file,
            line: i + 1,
            text: headUnits(lines[i], 500)
          };
          if (ctxLines > 0) {
            hit.before = lines.slice(Math.max(0, i - ctxLines), i).map((l) => headUnits(l, 500));
            hit.after = lines.slice(i + 1, Math.min(lines.length, i + 1 + ctxLines)).map((l) => headUnits(l, 500));
          }
          matches.push(hit);
          if (matches.length >= 200) return { matches, truncated: true };
        }
      }
    }
    return { matches, truncated: budgetExceeded };
  }
  throw new Error(`unknown tool: ${name}`);
}

// rotterdom/src/images.ts
var MAX_IMAGE_ATTACHMENTS_PER_TURN = 16;
var MAX_INBOUND_ATTACHMENT_BYTES = 8 * 1024 * 1024;
var MAX_HYDRATE_IMAGES_PER_CALL = 32;
var IMAGE_ATTACHMENT_ESTIMATED_TOKENS = 1024;
var MIME_BY_EXT = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  bmp: "image/bmp",
  avif: "image/avif",
  svg: "image/svg+xml"
};
var EXT_BY_MIME = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/jpg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
  "image/bmp": "bmp",
  "image/avif": "avif",
  "image/svg+xml": "svg"
};
function parseDataUri(raw) {
  const match = /^data:([a-z0-9.+-]+\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/=\s]+)$/i.exec(raw.trim());
  if (!match) return null;
  return {
    mimeType: match[1].toLowerCase(),
    base64: match[2].replace(/\s+/g, "")
  };
}
function normalizeImageMimeType(rawMime, path) {
  const cleaned = typeof rawMime === "string" ? rawMime.split(";")[0].trim().toLowerCase() : "";
  if (cleaned.startsWith("image/")) {
    return cleaned === "image/jpg" ? "image/jpeg" : cleaned;
  }
  if (cleaned) return null;
  if (typeof path === "string" && path) {
    const ext = path.split(/[\\/]/).pop()?.split(".").pop()?.toLowerCase() ?? "";
    if (ext && MIME_BY_EXT[ext]) return MIME_BY_EXT[ext];
  }
  return null;
}
function isImageAttachment(raw) {
  const mime = raw.mimeType ?? raw.mime_type;
  if (typeof raw.data === "string") {
    const parsed = parseDataUri(raw.data);
    if (parsed) return parsed.mimeType.startsWith("image/");
  }
  if (typeof raw.url === "string") {
    const parsed = parseDataUri(raw.url);
    if (parsed) return parsed.mimeType.startsWith("image/");
  }
  return normalizeImageMimeType(mime, raw.path) !== null;
}
function imageRefCacheKey(ref) {
  return ref.path || ref.sha256 || ref.url || ref.id;
}
function imageRefLabel(ref) {
  if (ref.path) return ref.path;
  if (ref.url && !ref.url.startsWith("data:")) return ref.url;
  if (ref.sha256) return `sha256:${ref.sha256.slice(0, 12)}`;
  return ref.id;
}
function formatImagePlaceholder(ref) {
  return `[image: ${imageRefLabel(ref)}]`;
}
function dropTurnImageParts(turn) {
  if (!turn.attachments?.length) return turn;
  const markers = turn.attachments.map(formatImagePlaceholder).join("\n");
  const content = turn.content ? `${turn.content}
${markers}` : markers;
  const { attachments: _dropped, ...rest } = turn;
  return { ...rest, content };
}
function safeFileSegment(raw) {
  return raw.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 48) || "image";
}
function extensionForMime(mimeType) {
  return EXT_BY_MIME[mimeType.toLowerCase()] ?? "png";
}
function isPathInWorkingArea(profile, candidatePath) {
  const windows = host.platform() === "windows";
  const padDir = ownPadDir(profile);
  if (padDir && inside(padDir, candidatePath, windows)) return true;
  if (profile.root && inside(profile.root, candidatePath, windows)) return true;
  return false;
}
function extractIncomingImageBytes(raw) {
  const declaredMime = normalizeImageMimeType(raw.mimeType ?? raw.mime_type, raw.path);
  if (typeof raw.data === "string" && raw.data.trim()) {
    const uri = parseDataUri(raw.data);
    if (uri) {
      if (!uri.mimeType.startsWith("image/")) return null;
      return uri;
    }
    const base64 = raw.data.replace(/\s+/g, "");
    if (!base64) return null;
    return { mimeType: declaredMime ?? "image/png", base64 };
  }
  if (typeof raw.url === "string" && raw.url.trim()) {
    const uri = parseDataUri(raw.url);
    if (uri && uri.mimeType.startsWith("image/")) return uri;
  }
  return null;
}
function* writeWorkingAreaImage(profile, sessionId, fileName, mimeType, base64) {
  const payload = `data:${mimeType};base64,${base64}`;
  if (ownPadDir(profile)) {
    try {
      const target = yield* confinedPath(profile, `pad:attachments/${fileName}`, true);
      if (yield* host.io.fs.writeFileAtomic(target, payload)) {
        return target;
      }
    } catch {
    }
  }
  try {
    const writable = yield* ioValue({ op: "projectWriteAllowed", root: profile.root });
    if (writable) {
      const target = yield* confinedPath(profile, `.rotterdom-attachments/${fileName}`, true);
      if (yield* host.io.fs.writeFileAtomic(target, payload)) {
        return target;
      }
    }
  } catch {
  }
  const manifest = typeof host.manifestJson === "function" ? host.manifestJson() : null;
  const parsedId = manifest ? JSON.parse(manifest).id : null;
  const pluginId = typeof parsedId === "string" && /^[a-z][a-z0-9-]*$/.test(parsedId) ? parsedId : "rotterdom";
  const dir = `${stateDir(host.dataDir(), pluginId)}/attachments/${safeFileSegment(sessionId)}`;
  yield* host.io.fs.makeDirs(dir);
  const fallbackTarget = `${dir}/${fileName}`;
  yield* host.io.fs.writeFileAtomic(fallbackTarget, payload);
  return fallbackTarget;
}
function* prepareIncomingImages(params) {
  const { profile, sessionId, run, attachments, vision, imageCache } = params;
  const refs = [];
  const savedPaths = [];
  const limited = attachments.slice(0, MAX_IMAGE_ATTACHMENTS_PER_TURN);
  for (let i = 0; i < limited.length; i++) {
    const raw = limited[i];
    if (!raw || typeof raw !== "object" || !isImageAttachment(raw)) continue;
    const extracted = extractIncomingImageBytes(raw);
    const mimeType = extracted?.mimeType ?? normalizeImageMimeType(raw.mimeType ?? raw.mime_type, raw.path) ?? "image/png";
    const id = typeof raw.id === "string" && raw.id.trim() ? headUnits(raw.id.trim(), 256) : `img_${run}_${i}`;
    const sha256 = extracted ? digestCallSignature(extracted.base64) : void 0;
    const rawPath = typeof raw.path === "string" && raw.path.trim() ? raw.path.trim() : void 0;
    const rawUrl = typeof raw.url === "string" && raw.url.trim() && !raw.url.trim().toLowerCase().startsWith("data:") ? raw.url.trim() : void 0;
    let persistedPath = rawPath;
    const ext = extensionForMime(mimeType);
    const fileName = `${safeFileSegment(id)}-${(sha256 ?? safeFileSegment(`${run}_${i}`)).slice(0, 12)}.${ext}`;
    if (!vision) {
      const hostStaged = Boolean(persistedPath) && (isPathInWorkingArea(profile, persistedPath) || (yield* host.io.fs.fileExists(persistedPath)));
      if (!hostStaged) {
        if (extracted) {
          persistedPath = yield* writeWorkingAreaImage(profile, sessionId, fileName, mimeType, extracted.base64);
        } else if (!persistedPath && rawUrl) {
          persistedPath = yield* writeWorkingAreaImage(profile, sessionId, `${safeFileSegment(id)}.txt`, "text/plain", rawUrl);
        }
      }
      if (persistedPath) savedPaths.push(persistedPath);
    } else if (!persistedPath && extracted) {
      persistedPath = yield* writeWorkingAreaImage(profile, sessionId, fileName, mimeType, extracted.base64);
    }
    const ref = {
      id,
      mimeType,
      ...persistedPath ? { path: persistedPath } : {},
      ...sha256 ? { sha256 } : {},
      ...rawUrl ? { url: rawUrl } : {}
    };
    if (extracted) {
      imageCache.set(imageRefCacheKey(ref), { mimeType, base64: extracted.base64 });
      if (sha256) imageCache.set(sha256, { mimeType, base64: extracted.base64 });
      if (persistedPath) imageCache.set(persistedPath, { mimeType, base64: extracted.base64 });
    }
    refs.push(ref);
  }
  return { refs, savedPaths };
}
function resolveImageUrlForWire(ref, vision, imageCache) {
  if (!vision) return null;
  if (imageCache) {
    const hit = imageCache.get(imageRefCacheKey(ref)) ?? (ref.path ? imageCache.get(ref.path) : void 0) ?? (ref.sha256 ? imageCache.get(ref.sha256) : void 0) ?? imageCache.get(ref.id);
    if (hit) {
      return `data:${hit.mimeType};base64,${hit.base64}`;
    }
  }
  if (ref.url && /^https?:\/\//i.test(ref.url)) {
    return ref.url;
  }
  return null;
}
var loggedImageCap = /* @__PURE__ */ new WeakSet();
function countUncachedImagePaths(turns, imageCache, attempted) {
  const seen = /* @__PURE__ */ new Set();
  for (const turn of turns) {
    if (turn.role !== "user" || !turn.attachments?.length) continue;
    for (const ref of turn.attachments) {
      if (resolveImageUrlForWire(ref, true, imageCache)) continue;
      if (!ref.path || attempted?.has(ref.path)) continue;
      seen.add(ref.path);
    }
  }
  return seen.size;
}
function* hydrateCachedImages(turns, vision, imageCache, attempted) {
  if (!vision) return { hydrated: 0, remaining: 0 };
  let reads = 0;
  let hydrated = 0;
  const remainingPaths = /* @__PURE__ */ new Set();
  for (let i = turns.length - 1; i >= 0; i--) {
    const turn = turns[i];
    if (turn.role !== "user" || !turn.attachments?.length) continue;
    for (const ref of turn.attachments) {
      if (resolveImageUrlForWire(ref, true, imageCache)) continue;
      if (!ref.path || attempted?.has(ref.path)) continue;
      if (reads >= MAX_HYDRATE_IMAGES_PER_CALL) {
        remainingPaths.add(ref.path);
        continue;
      }
      reads++;
      attempted?.add(ref.path);
      try {
        const text = yield* host.io.fs.readFile(ref.path);
        if (!text) continue;
        const parsed = parseDataUri(text);
        if (parsed) {
          imageCache.set(imageRefCacheKey(ref), parsed);
          imageCache.set(ref.path, parsed);
          if (ref.sha256) imageCache.set(ref.sha256, parsed);
          hydrated++;
        }
      } catch {
      }
    }
  }
  const remaining = remainingPaths.size;
  if (remaining > 0 && !attempted && !loggedImageCap.has(imageCache)) {
    loggedImageCap.add(imageCache);
    try {
      host.log(
        "warn",
        `[rotterdom.images] ${remaining} older image attachment(s) exceeded per-call hydration cap (${MAX_HYDRATE_IMAGES_PER_CALL}); sending as [image: <path>] placeholders`
      );
    } catch {
    }
  }
  return { hydrated, remaining };
}

// rotterdom/src/toolwire.ts
var TOOL_NAME_RE = /^(?:[A-Za-z0-9_-]{1,128}|plugin:[a-z0-9][a-z0-9_-]{0,63}:[a-z0-9][a-z0-9_-]{0,63})$/;
var TOOL_ID_RE = /^[A-Za-z0-9_.:-]+$/;
function isValidToolName(name) {
  return Boolean(name) && TOOL_NAME_RE.test(name);
}
function isValidToolCallId(id) {
  return Boolean(id) && id.length <= 256 && TOOL_ID_RE.test(id);
}
function pairToolCalls(turns) {
  const answered = /* @__PURE__ */ new Set();
  for (const t of turns) if (t.role === "tool" && t.toolCallId) answered.add(t.toolCallId);
  const out = [];
  let open2 = /* @__PURE__ */ new Set();
  for (const t of turns) {
    if (t.role === "tool") {
      if (t.toolCallId && open2.has(t.toolCallId)) out.push({ ...t });
      continue;
    }
    if (t.role === "assistant" && t.toolCalls && t.toolCalls.length) {
      const kept = t.toolCalls.filter((c) => answered.has(c.id));
      open2 = new Set(kept.map((c) => c.id));
      const turn = { role: "assistant", content: t.content };
      if (kept.length) turn.toolCalls = kept;
      out.push(turn);
      continue;
    }
    if (t.role === "user") open2 = /* @__PURE__ */ new Set();
    out.push({ ...t });
  }
  return out;
}
function toolCallScope(session2, run, round) {
  if (!/^[A-Za-z0-9_-]{1,120}$/.test(session2) || !Number.isSafeInteger(run) || run < 1 || !Number.isSafeInteger(round) || round < 1) {
    throw new Error("invalid tool call scope");
  }
  return `${session2}_run_${run}_round_${round}`;
}
function finishToolCalls(parts, scope) {
  if (parts.length > 16) throw new Error("too many tool calls");
  const ids = /* @__PURE__ */ new Set(), indexes = /* @__PURE__ */ new Set();
  return [...parts].sort((a, b) => a.index - b.index).map((part) => {
    if (!part || !Number.isInteger(part.index) || part.index < 0 || part.index >= 16 || indexes.has(part.index) || !part.name || !TOOL_NAME_RE.test(part.name)) {
      throw new Error("invalid tool call");
    }
    indexes.add(part.index);
    if (!part.id && (!scope || !/^[A-Za-z0-9_-]{1,220}$/.test(scope))) throw new Error("missing scoped tool identity");
    const id = part.id || `call_${scope}_${part.index}`;
    if (!isValidToolCallId(id) || ids.has(id)) throw new Error("invalid or duplicate tool identity");
    ids.add(id);
    const args = JSON.parse(part.args);
    if (!args || typeof args !== "object" || Array.isArray(args)) throw new Error("invalid tool arguments");
    return { id, name: part.name, arguments: part.args };
  });
}
function openAiMessage(t, resolveImageUrl) {
  if (t.role === "tool") {
    return { role: "tool", tool_call_id: t.toolCallId, content: t.meter ? `${t.content}
${t.meter}` : t.content };
  }
  if (t.role === "assistant" && t.toolCalls && t.toolCalls.length) {
    return {
      role: "assistant",
      content: t.content || null,
      tool_calls: t.toolCalls.map((c) => ({ id: c.id, type: "function", function: { name: c.name, arguments: c.arguments } }))
    };
  }
  if (t.role === "user" && t.attachments && t.attachments.length > 0) {
    const parts = [];
    const textPieces = [];
    let hasImagePart = false;
    if (t.content) {
      parts.push({ type: "text", text: t.content });
      textPieces.push(t.content);
    }
    for (const att of t.attachments) {
      const url = resolveImageUrl ? resolveImageUrl(att) : null;
      if (url) {
        hasImagePart = true;
        parts.push({ type: "image_url", image_url: { url } });
      } else {
        const placeholder = formatImagePlaceholder(att);
        parts.push({ type: "text", text: placeholder });
        textPieces.push(placeholder);
      }
    }
    if (!hasImagePart) {
      return { role: "user", content: textPieces.join("\n") };
    }
    return { role: "user", content: parts };
  }
  return { role: t.role, content: t.content };
}
function newPartialJsonScan() {
  return { scanned: 0, inString: false, escaped: false, closers: [], seps: [] };
}
var REPAIR_SEPARATORS = 9;
function scanPartialJson(scan, text) {
  if (text.length < scan.scanned || !scan.seps) Object.assign(scan, newPartialJsonScan());
  let { inString, escaped } = scan;
  const closers = scan.closers;
  const seps = scan.seps;
  for (let i = scan.scanned; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === "{") {
      closers.push("}");
      seps.push(i);
    } else if (ch === "[") closers.push("]");
    else if (ch === "}" || ch === "]") closers.pop();
    else if (ch === ",") seps.push(i);
    if (seps.length > REPAIR_SEPARATORS * 2) seps.splice(0, seps.length - REPAIR_SEPARATORS);
  }
  if (seps.length > REPAIR_SEPARATORS) seps.splice(0, seps.length - REPAIR_SEPARATORS);
  scan.scanned = text.length;
  scan.inString = inString;
  scan.escaped = escaped;
  return scan;
}
var PARTIAL_REPAIR_WINDOW = 4096;
function partialJsonObject(text, scan) {
  const asObject = (value) => value && typeof value === "object" && !Array.isArray(value) ? value : void 0;
  try {
    return asObject(JSON.parse(text));
  } catch {
  }
  const state = scanPartialJson(scan ?? newPartialJsonScan(), text);
  const seps = state.seps;
  const reach = seps.length < REPAIR_SEPARATORS ? 0 : seps[0];
  const cut = Math.max(0, Math.min(text.length - PARTIAL_REPAIR_WINDOW, reach));
  const head = text.slice(0, cut);
  let end = text.slice(cut);
  if (state.inString) {
    if (state.escaped) end = end.slice(0, -1);
    end = end.replace(/\\u[0-9a-fA-F]{0,3}$/, "") + '"';
  }
  const close2 = state.closers.slice().reverse().join("");
  for (let attempt = 0; attempt < 4; attempt += 1) {
    try {
      return asObject(JSON.parse(head + end + close2));
    } catch {
    }
    const trimmed = end.trimEnd().replace(/,$/, "").replace(/(?:,|\{)\s*"(?:[^"\\]|\\.)*"\s*:?$/, (match) => match.startsWith("{") ? "{" : "").replace(/:\s*$/, ": null");
    if (trimmed === end) break;
    end = trimmed;
  }
  return void 0;
}

// rotterdom/src/stream.ts
function usageTokens(value) {
  if (!value || typeof value !== "object") return;
  const usage = value;
  const valid = (count2) => typeof count2 === "number" && Number.isSafeInteger(count2) && count2 >= 0;
  if (!valid(usage.prompt_tokens) || !valid(usage.completion_tokens)) return;
  const cached = usage.prompt_tokens_details?.cached_tokens;
  if (cached !== void 0 && (!valid(cached) || cached > usage.prompt_tokens)) return;
  return { input: usage.prompt_tokens, uncached_input: usage.prompt_tokens - (cached ?? 0), output: usage.completion_tokens };
}
var CompletionStream = class {
  constructor(scope) {
    this.scope = scope;
    this.buffer = "";
    this.data = [];
    this.size = 0;
    this.ended = false;
    this.finish = null;
    this.tokens = null;
    this.calls = [];
    this.content = "";
    /** Reasoning the model streams before its answer (OpenAI-compatible `reasoning_content` / `reasoning`). */
    this.reasoning = "";
  }
  /** Tool calls as they stream, before the response ends: slot index, id and name so far, raw argument text. */
  inflightCalls() {
    return this.calls.flatMap((call, index) => call && call.name ? [{ index, ...call }] : []);
  }
  summary() {
    return { finish: this.finish ?? "pending", calls: this.calls.length };
  }
  /** Extracts a structurally complete SSE stream that terminated with `finish_reason === "length"`. */
  truncated() {
    if (this.buffer || this.data.length || !this.ended || this.finish !== "length" || this.tokens === null) {
      return null;
    }
    const calls = [];
    for (let index = 0; index < this.calls.length; index++) {
      const slot = this.calls[index];
      if (!slot) continue;
      calls.push({ index, id: slot.id, name: slot.name, args: slot.args });
    }
    return {
      content: this.content,
      reasoning: this.reasoning,
      calls,
      tokens: this.tokens,
      ...this.usage ? { usage: this.usage } : {}
    };
  }
  push(chunk) {
    this.size += chunk.length;
    if (this.size > 2 * 1024 * 1024) throw new Error("response exceeds limit");
    this.buffer += chunk;
    let end;
    while ((end = this.buffer.indexOf("\n")) >= 0) {
      let line2 = this.buffer.slice(0, end);
      this.buffer = this.buffer.slice(end + 1);
      if (line2.endsWith("\r")) line2 = line2.slice(0, -1);
      if (!line2) {
        this.event();
        continue;
      }
      if (line2[0] === ":") continue;
      const colon = line2.indexOf(":");
      const field = colon < 0 ? line2 : line2.slice(0, colon);
      let value = colon < 0 ? "" : line2.slice(colon + 1);
      if (value.startsWith(" ")) value = value.slice(1);
      if (field === "data") this.data.push(value);
    }
  }
  event() {
    var _a, _b;
    if (!this.data.length) return;
    const raw = this.data.join("\n");
    this.data = [];
    if (this.ended) throw new Error("data after stream end");
    if (raw === "[DONE]") {
      this.ended = true;
      return;
    }
    const value = JSON.parse(raw);
    if (value.error) throw new Error(String(value.error.message || "endpoint error"));
    if (value.usage != null) {
      const n = value.usage.total_tokens;
      if (!Number.isInteger(n) || n < 0) throw new Error("invalid token usage");
      this.tokens = n;
      this.usage = usageTokens(value.usage);
    }
    if (!Array.isArray(value.choices)) throw new Error("invalid stream choices");
    for (const choice of value.choices) {
      if (choice.index !== void 0 && choice.index !== 0) throw new Error("multiple choices unsupported");
      if (choice.finish_reason != null) {
        if (this.finish || !["stop", "tool_calls", "length"].includes(choice.finish_reason)) throw new Error("invalid finish reason");
        this.finish = choice.finish_reason;
      }
      const delta = choice.delta;
      if (!delta || typeof delta !== "object") throw new Error("invalid stream delta");
      if (delta.content != null) {
        if (typeof delta.content !== "string") throw new Error("invalid stream content");
        this.content += delta.content;
      }
      const reasoning = delta.reasoning_content ?? delta.reasoning;
      if (typeof reasoning === "string") this.reasoning += reasoning;
      if (delta.tool_calls !== void 0) {
        if (!Array.isArray(delta.tool_calls)) throw new Error("invalid tool calls");
        for (const part of delta.tool_calls) {
          if (!Number.isInteger(part.index) || part.index < 0 || part.index >= 16) throw new Error("invalid tool call index");
          const slot = (_a = this.calls)[_b = part.index] || (_a[_b] = { id: "", name: "", args: "" });
          if (part.type != null && part.type !== "function") throw new Error("invalid tool type");
          for (const [key, val] of [["id", part.id], ["name", part.function?.name], ["args", part.function?.arguments]]) {
            if (val != null) {
              if (typeof val !== "string") throw new Error("invalid tool fragment");
              slot[key] += val;
            }
          }
        }
      }
    }
  }
  result() {
    if (this.buffer || this.data.length || !this.ended || !this.finish || this.tokens === null) throw new Error("incomplete stream or missing usage");
    const calls = finishToolCalls(this.calls.map((call, index) => ({ index, id: call.id || void 0, name: call.name, args: call.args })), this.scope);
    if (this.finish === "tool_calls" !== calls.length > 0) throw new Error("tool call finish mismatch");
    if (this.finish === "length" && !this.content && !calls.length) throw new Error("response budget exhausted before visible output");
    return { turn: { role: "assistant", content: this.content, ...calls.length ? { toolCalls: calls } : {} }, tokens: this.tokens, ...this.usage ? { usage: this.usage } : {} };
  }
};

// rotterdom/src/providers/openai.ts
var PROBABILITY_SCHEMA = { type: "number", minimum: 0, maximum: 1 };
function strictObject(properties) {
  return {
    type: "object",
    properties,
    required: Object.keys(properties),
    additionalProperties: false
  };
}
function decisionQuestionSchema(question) {
  const type = { type: "string", enum: [question.type] };
  if (question.type === "noul") return strictObject({ type, p: PROBABILITY_SCHEMA });
  const labels = question.type === "choice" ? Object.keys(question.options) : question.levels.map((_, i) => String(i));
  if (!labels.length) throw new Error("empty decision options");
  return strictObject({
    type,
    ...question.type === "choice" ? { choice: { type: "string", enum: labels } } : { score: { type: "number", minimum: 0, maximum: labels.length - 1 } },
    probabilities: strictObject(Object.fromEntries(labels.map((key) => [key, PROBABILITY_SCHEMA]))),
    confidence: { type: ["number", "null"], minimum: 0, maximum: 1 }
  });
}
function* executeOpenAiDecision(input, batch, decode) {
  if (input.remainingMs !== void 0 && (!Number.isFinite(input.remainingMs) || input.remainingMs < 1)) {
    return { error: "timeout" };
  }
  if (!input.model) return { error: "unavailable" };
  let responseSchema;
  try {
    validateDecisionQuestions(input.questions);
    const properties = Object.fromEntries(
      Object.entries(input.questions).map(([name, spec]) => [name, decisionQuestionSchema(spec.question)])
    );
    responseSchema = batch ? strictObject({ answers: strictObject(properties) }) : properties.single;
  } catch {
    return { error: "invalid_response" };
  }
  const deadline = host.unixNowMs() + Math.min(input.remainingMs ?? 3e4, input.maxDeadlineMs);
  try {
    const req = openaiChatAdapter.buildChatRequest({
      endpoint: input.endpoint,
      model: input.model,
      systemPrompt: "Return only JSON matching the supplied schema. Evaluate each question using the shared state. Probabilities must sum to one; confidence is your estimated certainty, or null when unknown.",
      turns: [{ role: "user", content: JSON.stringify({ state: input.state, questions: input.questions }) }],
      tools: [],
      maxTokens: Math.min(4096, input.maxTokens),
      timeoutMs: input.maxDeadlineMs,
      stream: false,
      params: { temperature: 0 },
      key: input.key
    });
    const body = JSON.parse(req.body);
    body.response_format = {
      type: "json_schema",
      json_schema: { name: "domios_decision", strict: true, schema: responseSchema }
    };
    req.body = wellFormedJson(JSON.stringify(body));
    req.timeoutMs = Math.floor(deadline - host.unixNowMs());
    if (req.timeoutMs < 1) return { error: "timeout" };
    return yield* ioThen(host.io.fetch(req), (result) => {
      if (host.unixNowMs() >= deadline || /timeout|timed out|deadline/i.test(result.error || "")) {
        return { error: "timeout" };
      }
      if (result.error || !result.status || result.status < 200 || result.status >= 300) {
        return { error: "transport" };
      }
      try {
        const completion = JSON.parse(result.body || "{}");
        const choices = completion.choices;
        const message = choices?.[0]?.message;
        if (completion.error || typeof message?.content !== "string" || message.tool_calls?.length || choices?.[0]?.finish_reason === "length") {
          throw new Error("invalid decision completion");
        }
        return decode(JSON.parse(message.content), completion);
      } catch {
        return { error: "invalid_response" };
      }
    });
  } catch {
    return { error: "transport" };
  }
}
function parseTruncatedChatResponse(raw) {
  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!data || typeof data !== "object" || data.error) return null;
  const choice = data.choices?.[0];
  if (choice?.finish_reason !== "length") return null;
  const message = choice.message;
  if (!message || message.content != null && typeof message.content !== "string") return null;
  const tokens = data.usage?.total_tokens;
  if (typeof tokens !== "number" || !Number.isInteger(tokens) || tokens < 0) return null;
  const rawCalls = message.tool_calls;
  if (rawCalls !== void 0 && (!Array.isArray(rawCalls) || rawCalls.length > 16)) return null;
  const calls = [];
  for (let index = 0; index < (rawCalls || []).length; index++) {
    const item = rawCalls[index];
    if (!item || typeof item !== "object") return null;
    const c = item;
    if (c.type != null && c.type !== "function") return null;
    calls.push({
      index,
      id: typeof c.id === "string" ? c.id : "",
      name: typeof c.function?.name === "string" ? c.function.name : "",
      args: typeof c.function?.arguments === "string" ? c.function.arguments : ""
    });
  }
  const reasoningRaw = message.reasoning_content ?? message.reasoning;
  const usage = usageTokens(data.usage);
  return {
    content: typeof message.content === "string" ? message.content : "",
    reasoning: typeof reasoningRaw === "string" ? reasoningRaw : "",
    calls,
    tokens,
    ...usage ? { usage } : {}
  };
}
var openaiChatAdapter = {
  kind: "openai_chat",
  ids: ["openai_chat", "openai"],
  supportsCalibratedChoiceConfidence: false,
  supportsQuestionBatch: true,
  defaultCapabilities() {
    return { toolCalls: true, streaming: true, reasoning: false, decisionOnly: false };
  },
  endpointRequest(endpoint, path, key) {
    return buildEndpointRequest(endpoint, path, key);
  },
  endpointKey(endpoint) {
    return resolveEndpointKey(endpoint);
  },
  *discoverModels(endpoint, key, timeoutMs) {
    if (endpoint.discoverModels === false) return null;
    try {
      const req = buildEndpointRequest(endpoint, "/models", key);
      return yield* ioThen(
        host.io.fetch({ ...req, method: "GET", timeoutMs: Math.max(1, Math.min(3e4, timeoutMs)) }),
        (result) => {
          if (result.error || !result.status || result.status < 200 || result.status >= 300) return null;
          return parseDiscoveredModelsPayload(result.body);
        }
      );
    } catch {
      return null;
    }
  },
  buildChatRequest(input) {
    const base = buildEndpointRequest(input.endpoint, "/chat/completions", input.key);
    const body = {
      temperature: input.params?.temperature,
      top_p: input.params?.top_p,
      seed: input.params?.seed,
      model: input.model,
      stream: input.stream,
      ...input.stream ? { stream_options: { include_usage: true } } : {},
      ...input.params?.enable_thinking === void 0 ? {} : { chat_template_kwargs: { enable_thinking: input.params.enable_thinking } },
      max_tokens: Math.max(1, Math.min(1e7, Math.floor(input.maxTokens))),
      messages: [
        { role: "system", content: input.systemPrompt },
        ...pairToolCalls(input.turns).map((turn) => openAiMessage(turn, input.resolveImageUrl))
      ],
      ...input.tools.length ? { tools: input.tools, tool_choice: "auto" } : {},
      // Opt-in only: OpenAI routes requests sharing a key to the same prompt-cache worker, while strict
      // OpenAI-compatible servers (some gateways, older llama-server builds) reject fields they do not know.
      ...input.endpoint.promptCacheKey === true && input.sessionId ? { prompt_cache_key: input.sessionId } : {}
    };
    return {
      ...base,
      method: "POST",
      // Every chat request is well-formed: a lone surrogate anywhere in the history becomes U+FFFD here.
      body: wellFormedJson(JSON.stringify(body)),
      timeoutMs: input.timeoutMs
    };
  },
  parseChatResponse(raw, scope) {
    const data = JSON.parse(raw);
    if (data.error) throw new Error(String(data.error.message || "endpoint error"));
    const message = data.choices?.[0]?.message;
    if (!message || message.content != null && typeof message.content !== "string") {
      throw new Error("invalid assistant response");
    }
    const calls = message.tool_calls;
    if (calls !== void 0 && (!Array.isArray(calls) || calls.length > 16)) {
      throw new Error("invalid tool calls");
    }
    const parts = (calls || []).map((item, index) => {
      if (!item || typeof item !== "object") throw new Error("invalid tool call");
      const c = item;
      if (c.type !== "function" || c.id !== void 0 && typeof c.id !== "string" || typeof c.function?.name !== "string" || typeof c.function.arguments !== "string") {
        throw new Error("invalid tool call");
      }
      return { index, id: c.id, name: c.function.name, args: c.function.arguments };
    });
    const toolCalls = finishToolCalls(parts, scope);
    const tokens = data.usage?.total_tokens;
    if (typeof tokens !== "number" || !Number.isInteger(tokens) || tokens < 0) {
      throw new Error("endpoint must report token usage for the token budget");
    }
    const finish2 = data.choices?.[0]?.finish_reason;
    if (!["stop", "tool_calls", "length"].includes(String(finish2)) || finish2 === "tool_calls" !== toolCalls.length > 0) {
      throw new Error("incomplete tool response");
    }
    return {
      turn: { role: "assistant", content: message.content || "", ...toolCalls.length ? { toolCalls } : {} },
      tokens,
      usage: usageTokens(data.usage)
    };
  },
  *decide(input) {
    const single = input.questions.single;
    if (!single) return { error: "invalid_response" };
    return yield* executeOpenAiDecision(
      input,
      false,
      (value) => validateDecisionAnswer(single.question, value, { noulKey: "p" })
    );
  },
  *decideQuestions(input) {
    return yield* executeOpenAiDecision(input, true, (value, completion) => {
      const answers = value?.answers;
      if (!answers || typeof answers !== "object" || Array.isArray(answers)) {
        throw new Error("invalid answer set");
      }
      const expectedKeys = Object.keys(input.questions);
      if (Object.keys(answers).length !== expectedKeys.length) throw new Error("invalid answer set");
      const decoded = {};
      for (const [name, spec] of Object.entries(input.questions)) {
        if (!Object.prototype.hasOwnProperty.call(answers, name)) throw new Error("missing answer");
        decoded[name] = validateDecisionAnswer(spec.question, answers[name], { noulKey: "p" });
      }
      return { answers: decoded, usage: parseOpenAiDecisionUsage(completion.usage) };
    });
  }
};

// rotterdom/src/providers/jev.ts
function encodeSystemOneQuestion(spec) {
  const { question, instructions } = spec;
  if (question.type === "choice") {
    return { type: "choice", instructions, criteria: question.options };
  }
  if (question.type === "score") {
    return { type: "score", instructions, criteria: question.levels };
  }
  const encoded = { type: "noul", instructions };
  if (question.criteria != null) {
    encoded.criteria = { true: question.criteria.true, false: question.criteria.false };
  }
  return encoded;
}
function buildSystemOneRequestBody(model, state, questions) {
  const encodedQuestions = {};
  for (const [name, spec] of Object.entries(questions)) {
    encodedQuestions[name] = encodeSystemOneQuestion(spec);
  }
  return { model, state, questions: encodedQuestions };
}
function parseSystemOneResponse(questions, body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new Error("invalid system one response");
  }
  const payload = body;
  if (payload.error) throw new Error("endpoint returned error");
  const rawAnswers = payload.answers;
  if (!rawAnswers || typeof rawAnswers !== "object" || Array.isArray(rawAnswers)) {
    throw new Error("missing system one answers");
  }
  const answersObj = rawAnswers;
  const expectedNames = Object.keys(questions);
  if (Object.keys(answersObj).length !== expectedNames.length) {
    throw new Error("mismatched system one answer count");
  }
  const answers = {};
  for (const [name, spec] of Object.entries(questions)) {
    if (!Object.prototype.hasOwnProperty.call(answersObj, name)) {
      throw new Error(`missing answer: ${name}`);
    }
    answers[name] = validateDecisionAnswer(spec.question, answersObj[name], { noulKey: "noul" });
  }
  const usage = parseSystemOneUsage(payload.usage);
  return { answers, usage };
}
function* executeSystemOne(input, questions) {
  if (input.remainingMs !== void 0 && (!Number.isFinite(input.remainingMs) || input.remainingMs < 1)) {
    return { error: "timeout" };
  }
  if (!input.model) return { error: "unavailable" };
  try {
    validateDecisionQuestions(questions);
  } catch {
    return { error: "invalid_response" };
  }
  const deadline = host.unixNowMs() + Math.min(input.remainingMs ?? 3e4, input.maxDeadlineMs);
  const timeoutMs = Math.floor(deadline - host.unixNowMs());
  if (timeoutMs < 1) return { error: "timeout" };
  try {
    const req = buildEndpointRequest(input.endpoint, input.endpoint.decisionPath ?? "", input.key);
    const body = wellFormedJson(JSON.stringify(buildSystemOneRequestBody(input.model, input.state, questions)));
    return yield* ioThen(
      host.io.fetch({ ...req, method: "POST", body, timeoutMs }),
      (result) => {
        if (host.unixNowMs() >= deadline || /timeout|timed out|deadline/i.test(result.error || "")) {
          return { error: "timeout" };
        }
        if (result.error || !result.status || result.status < 200 || result.status >= 300) {
          return { error: "transport" };
        }
        try {
          return parseSystemOneResponse(questions, JSON.parse(result.body || "{}"));
        } catch {
          return { error: "invalid_response" };
        }
      }
    );
  } catch {
    return { error: "transport" };
  }
}
var jevDecisionAdapter = {
  kind: "decision_only",
  ids: ["jev", "typesafe_system_one", "decision_only"],
  supportsCalibratedChoiceConfidence: true,
  supportsQuestionBatch: true,
  defaultCapabilities() {
    return { toolCalls: false, streaming: false, reasoning: false, decisionOnly: true };
  },
  endpointRequest(endpoint, path, key) {
    return buildEndpointRequest(endpoint, path, key);
  },
  endpointKey(endpoint) {
    return resolveEndpointKey(endpoint);
  },
  *discoverModels(endpoint, key, timeoutMs) {
    if (endpoint.discoverModels !== true) return null;
    try {
      const req = buildEndpointRequest(endpoint, "/models", key);
      return yield* ioThen(
        host.io.fetch({ ...req, method: "GET", timeoutMs: Math.max(1, Math.min(3e4, timeoutMs)) }),
        (result) => {
          if (result.error || !result.status || result.status < 200 || result.status >= 300) return null;
          return parseDiscoveredModelsPayload(result.body);
        }
      );
    } catch {
      return null;
    }
  },
  *decide(input) {
    const single = input.questions.single ?? input.questions.q;
    if (!single) return { error: "invalid_response" };
    const result = yield* executeSystemOne(input, { q: single });
    if ("error" in result) return result;
    return result.answers.q;
  },
  *decideQuestions(input) {
    return yield* executeSystemOne(input, input.questions);
  }
};

// rotterdom/src/providers/registry.ts
var BUILTIN_ADAPTERS = [openaiChatAdapter, jevDecisionAdapter];
var VALID_KINDS = /* @__PURE__ */ new Set(["openai_chat", "decision_only"]);
function resolveEndpointKind(endpoint) {
  const kind = endpoint.kind ?? "openai_chat";
  if (!VALID_KINDS.has(kind)) throw new Error(`unsupported provider kind: ${String(endpoint.kind)}`);
  return kind;
}
function resolveProviderAdapter(endpoint) {
  const kind = resolveEndpointKind(endpoint);
  const adapterId = endpoint.adapter;
  if (adapterId !== void 0) {
    if (typeof adapterId !== "string" || !adapterId) throw new Error("invalid provider adapter id");
    const match = BUILTIN_ADAPTERS.find((a) => a.ids.includes(adapterId));
    if (!match) throw new Error(`unknown provider adapter: ${adapterId}`);
    if (match.kind !== kind) {
      throw new Error(`provider adapter ${adapterId} does not match kind ${kind}`);
    }
    return match;
  }
  const byKind = BUILTIN_ADAPTERS.find((a) => a.kind === kind);
  if (!byKind) throw new Error(`no adapter registered for provider kind: ${kind}`);
  return byKind;
}
function assertChatCapableEndpoint(endpoint, modelId) {
  const adapter = resolveProviderAdapter(endpoint);
  if (adapter.kind === "decision_only" || !adapter.buildChatRequest) {
    const label = modelId ? `${endpoint.id}/${modelId}` : endpoint.id;
    throw new Error(`decision_only provider/model (${label}) does not support chat or tool execution`);
  }
  return adapter;
}

// rotterdom/src/catalog.ts
var CACHE_TTL_MS = 6e4;
var CACHE_MAX_ENTRIES = 16;
var CATALOG_CACHE_TTL_MS = CACHE_TTL_MS;
var MAX_REPORTED_TOKENS = 1e7;
var discoveryCache = /* @__PURE__ */ new Map();
var propsVisionCache = /* @__PURE__ */ new Map();
function clearCatalogCache() {
  discoveryCache.clear();
  propsVisionCache.clear();
}
function normalizeModelDeclaration(entry, endpoint) {
  const kind = resolveEndpointKind(endpoint);
  if (typeof entry === "string") {
    if (!entry) throw new Error("empty model id");
    return { id: entry };
  }
  if (!entry || typeof entry !== "object" || Array.isArray(entry) || typeof entry.id !== "string" || !entry.id) {
    throw new Error("invalid model declaration");
  }
  if (entry.contextWindow !== void 0 && entry.contextWindow !== null && (typeof entry.contextWindow !== "number" || !Number.isSafeInteger(entry.contextWindow) || entry.contextWindow <= 0)) {
    throw new Error(`invalid contextWindow for model ${entry.id}`);
  }
  if (entry.maxOutputTokens !== void 0 && entry.maxOutputTokens !== null && (typeof entry.maxOutputTokens !== "number" || !Number.isSafeInteger(entry.maxOutputTokens) || entry.maxOutputTokens <= 0)) {
    throw new Error(`invalid maxOutputTokens for model ${entry.id}`);
  }
  if (entry.vision !== void 0 && typeof entry.vision !== "boolean") {
    throw new Error(`invalid vision for model ${entry.id}`);
  }
  if (kind === "decision_only" && entry.vision === true) {
    throw new Error(`decision_only model ${entry.id} cannot enable chat or tool capabilities`);
  }
  if (entry.capabilities !== void 0) {
    if (!entry.capabilities || typeof entry.capabilities !== "object" || Array.isArray(entry.capabilities)) {
      throw new Error(`invalid capabilities for model ${entry.id}`);
    }
    for (const key of ["toolCalls", "streaming", "reasoning", "vision", "decisionOnly"]) {
      const value = entry.capabilities[key];
      if (value !== void 0 && typeof value !== "boolean") {
        throw new Error(`invalid capability ${key} for model ${entry.id}`);
      }
    }
    if (kind === "decision_only" && (entry.capabilities.toolCalls === true || entry.capabilities.streaming === true || entry.capabilities.reasoning === true || entry.capabilities.vision === true || entry.capabilities.decisionOnly === false)) {
      throw new Error(`decision_only model ${entry.id} cannot enable chat or tool capabilities`);
    }
  }
  return entry;
}
function isModelDeclaredOnEndpoint(endpoint, modelId) {
  return (endpoint.models || []).some((entry) => declarationId(entry) === modelId);
}
function findDeclaredModel(endpoint, modelId) {
  for (const entry of endpoint.models || []) {
    if (declarationId(entry) === modelId) {
      return normalizeModelDeclaration(entry, endpoint);
    }
  }
  return null;
}
function catalogFingerprint(endpoints, extraFingerprint) {
  const shape = endpoints.map((e) => ({
    id: e.id,
    baseUrl: e.baseUrl,
    kind: e.kind ?? "openai_chat",
    adapter: e.adapter ?? null,
    secret: e.secret ?? null,
    group: e.group ?? null,
    discoverModels: e.discoverModels ?? null,
    models: (e.models || []).map(
      (m) => typeof m === "string" ? m : {
        id: m.id,
        displayName: m.displayName ?? null,
        contextWindow: m.contextWindow ?? null,
        maxOutputTokens: m.maxOutputTokens ?? null,
        vision: m.vision ?? null,
        capabilities: m.capabilities ?? null,
        group: m.group ?? null,
        description: m.description ?? null,
        available: m.available ?? null
      }
    )
  }));
  return JSON.stringify({ extra: extraFingerprint ?? null, endpoints: shape });
}
function getOrCreateCacheBucket(fingerprint) {
  const existing = discoveryCache.get(fingerprint);
  if (existing) {
    discoveryCache.delete(fingerprint);
    discoveryCache.set(fingerprint, existing);
    return existing;
  }
  if (discoveryCache.size >= CACHE_MAX_ENTRIES) {
    const oldest = discoveryCache.keys().next().value;
    if (oldest !== void 0) discoveryCache.delete(oldest);
  }
  const created = { fingerprint, byEndpoint: /* @__PURE__ */ new Map() };
  discoveryCache.set(fingerprint, created);
  return created;
}
function mergeCapabilities(defaults, providerKind, discovered, declared, declaredVision) {
  if (providerKind === "decision_only") {
    return { toolCalls: false, streaming: false, reasoning: false, decisionOnly: true };
  }
  const merged = {
    toolCalls: declared?.toolCalls ?? discovered?.toolCalls ?? defaults.toolCalls,
    streaming: declared?.streaming ?? discovered?.streaming ?? defaults.streaming,
    reasoning: declared?.reasoning ?? discovered?.reasoning ?? defaults.reasoning
  };
  const vision = declaredVision ?? declared?.vision ?? discovered?.vision ?? defaults.vision;
  if (vision !== void 0) merged.vision = vision;
  const decisionOnly = declared?.decisionOnly ?? discovered?.decisionOnly ?? defaults.decisionOnly;
  if (decisionOnly !== void 0) merged.decisionOnly = decisionOnly;
  return merged;
}
function clampPositiveContextTokens(value) {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0) return null;
  return Math.min(MAX_REPORTED_TOKENS, value);
}
function resolveCappedContextWindow(params) {
  const profileCap = clampPositiveContextTokens(params.profileWindowTokens);
  if (profileCap === null && params.declaredContextWindow === null) {
    return null;
  }
  const declaredCap = clampPositiveContextTokens(params.declaredContextWindow);
  const discoveredCap = clampPositiveContextTokens(params.discoveredContextWindow);
  let effective = null;
  for (const candidate of [profileCap, declaredCap, discoveredCap]) {
    if (candidate !== null) {
      effective = effective === null ? candidate : Math.min(effective, candidate);
    }
  }
  return effective;
}
function buildEndpointSpecs(endpoint, discovered, secretAvailable) {
  const adapter = resolveProviderAdapter(endpoint);
  const providerKind = adapter.kind;
  const defaults = adapter.defaultCapabilities();
  const effectiveDiscovered = endpoint.discoverModels === false ? null : discovered;
  const discoveredById = /* @__PURE__ */ new Map();
  if (effectiveDiscovered) {
    for (const item of effectiveDiscovered) discoveredById.set(item.id, item);
  }
  const specs = [];
  const seen = /* @__PURE__ */ new Set();
  for (const rawDecl of endpoint.models || []) {
    const decl = normalizeModelDeclaration(rawDecl, endpoint);
    if (seen.has(decl.id)) continue;
    seen.add(decl.id);
    const live = discoveredById.get(decl.id);
    const contextWindow = resolveCappedContextWindow({
      declaredContextWindow: decl.contextWindow,
      discoveredContextWindow: live?.contextWindow ?? null
    });
    const maxOutputTokens = decl.maxOutputTokens !== void 0 ? decl.maxOutputTokens : live?.maxOutputTokens ?? null;
    const capabilities = mergeCapabilities(defaults, providerKind, live?.capabilities, decl.capabilities, decl.vision);
    const group = decl.group ?? live?.group ?? endpoint.group ?? endpoint.id;
    const description = decl.description ?? live?.description;
    specs.push({
      id: decl.id,
      displayName: decl.displayName ?? live?.displayName ?? decl.id,
      endpointId: endpoint.id,
      providerKind,
      contextWindow,
      ...maxOutputTokens !== null ? { maxOutputTokens } : {},
      capabilities,
      available: secretAvailable && (decl.available ?? true),
      ...group ? { group } : {},
      ...description ? { description } : {}
    });
  }
  if (effectiveDiscovered) {
    for (const live of effectiveDiscovered) {
      if (seen.has(live.id)) continue;
      seen.add(live.id);
      const capabilities = mergeCapabilities(defaults, providerKind, live.capabilities, void 0);
      const group = live.group ?? endpoint.group ?? endpoint.id;
      specs.push({
        id: live.id,
        displayName: live.displayName ?? live.id,
        endpointId: endpoint.id,
        providerKind,
        contextWindow: resolveCappedContextWindow({
          discoveredContextWindow: live.contextWindow ?? null
        }),
        ...live.maxOutputTokens !== void 0 && live.maxOutputTokens !== null ? { maxOutputTokens: live.maxOutputTokens } : {},
        capabilities,
        available: secretAvailable,
        ...group ? { group } : {},
        ...live.description ? { description: live.description } : {}
      });
    }
  }
  return specs;
}
function* listCatalog(endpoints, options = {}) {
  const targetEndpoints = options.endpointId ? endpoints.filter((e) => e.id === options.endpointId) : endpoints;
  if (!targetEndpoints.length) return [];
  const fingerprint = catalogFingerprint(endpoints, options.binaryFingerprint);
  const bucket = getOrCreateCacheBucket(fingerprint);
  const now = host.unixNowMs();
  const timeoutMs = options.timeoutMs ?? 15e3;
  const specs = [];
  for (const endpoint of targetEndpoints) {
    const adapter = resolveProviderAdapter(endpoint);
    let key = null;
    let secretAvailable = true;
    try {
      key = yield* adapter.endpointKey(endpoint);
    } catch {
      secretAvailable = false;
    }
    let discovered = null;
    if (secretAvailable && !options.skipDiscovery && endpoint.discoverModels !== false) {
      const cached = bucket.byEndpoint.get(endpoint.id);
      if (cached && cached.baseUrl === endpoint.baseUrl && now - cached.discoveredAtMs >= 0 && now - cached.discoveredAtMs < CACHE_TTL_MS) {
        discovered = cached.models;
      } else {
        const fresh = yield* adapter.discoverModels(endpoint, key, timeoutMs);
        if (fresh !== null) {
          bucket.byEndpoint.set(endpoint.id, {
            baseUrl: endpoint.baseUrl,
            discoveredAtMs: host.unixNowMs(),
            models: fresh
          });
          discovered = fresh;
        }
      }
    }
    specs.push(...buildEndpointSpecs(endpoint, discovered, secretAvailable));
  }
  return specs;
}
function formatModelDescription(spec) {
  const facts = [];
  if (spec.contextWindow !== null) {
    facts.push(`${spec.contextWindow} ctx`);
  }
  if (spec.providerKind === "decision_only" || spec.capabilities.decisionOnly) {
    facts.push("decision-only, no tools");
  } else {
    const caps = [];
    if (spec.capabilities.toolCalls) caps.push("tools");
    if (spec.capabilities.streaming) caps.push("streaming");
    if (spec.capabilities.reasoning) caps.push("reasoning");
    if (spec.capabilities.vision) caps.push("vision");
    facts.push(caps.length ? caps.join(", ") : "chat");
  }
  const summary = facts.join(" \xB7 ");
  return spec.description ? `${spec.description} (${summary})` : summary;
}
function projectPluginModel(spec) {
  return {
    id: spec.id,
    displayName: spec.displayName,
    description: formatModelDescription(spec),
    available: spec.available,
    group: spec.group ?? null
  };
}
function projectDecisionModel(spec) {
  return {
    id: spec.id,
    display_name: spec.displayName
  };
}
function* listPluginModels(endpoints, options = {}) {
  const specs = yield* listCatalog(endpoints, options);
  const declaredCounts = /* @__PURE__ */ new Map();
  for (const endpoint of endpoints) {
    for (const raw of endpoint.models || []) {
      const id = typeof raw === "string" ? raw : raw?.id;
      if (typeof id === "string" && id) {
        declaredCounts.set(id, (declaredCounts.get(id) ?? 0) + 1);
      }
    }
  }
  const seen = /* @__PURE__ */ new Set();
  const out = [];
  for (const spec of specs) {
    const qualifiedId = (declaredCounts.get(spec.id) ?? 0) > 1 ? `${spec.endpointId}/${spec.id}` : spec.id;
    if (seen.has(qualifiedId)) continue;
    seen.add(qualifiedId);
    out.push({
      ...projectPluginModel(spec),
      id: qualifiedId
    });
  }
  return out;
}
function* listDecisionModels(endpoints, options = {}) {
  const specs = yield* listCatalog(endpoints, options);
  const seen = /* @__PURE__ */ new Set();
  const out = [];
  for (const spec of specs) {
    if (!spec.available || seen.has(spec.id)) continue;
    seen.add(spec.id);
    out.push(projectDecisionModel(spec));
  }
  return out;
}
function isDecisionOnlyModel(endpoint, modelId) {
  if (resolveEndpointKind(endpoint) === "decision_only") return true;
  if (!modelId) return false;
  const declared = findDeclaredModel(endpoint, modelId);
  return declared?.capabilities?.decisionOnly === true;
}
function assertModelChatCapable(endpoint, modelId) {
  if (isDecisionOnlyModel(endpoint, modelId)) {
    throw new Error(`decision_only model (${endpoint.id}/${modelId}) cannot be used in chat or tool sessions`);
  }
}
function findFreshEndpointDiscovery(endpoint, allEndpoints) {
  if (endpoint.discoverModels === false) return void 0;
  const now = host.unixNowMs();
  const buckets = allEndpoints?.length ? [discoveryCache.get(catalogFingerprint(allEndpoints))].filter(Boolean) : [...discoveryCache.values()].reverse();
  for (const bucket of buckets) {
    const cached = bucket.byEndpoint.get(endpoint.id);
    if (!cached || cached.baseUrl !== endpoint.baseUrl || now - cached.discoveredAtMs < 0 || now - cached.discoveredAtMs >= CACHE_TTL_MS) {
      continue;
    }
    return cached;
  }
  return void 0;
}
function cachedDiscoveredContextWindow(endpoint, modelId, allEndpoints) {
  const cached = findFreshEndpointDiscovery(endpoint, allEndpoints);
  if (!cached) return void 0;
  const found = cached.models.find((m) => m.id === modelId);
  return found ? found.contextWindow : null;
}
function cachedDiscoveredMaxOutputTokens(endpoint, modelId, allEndpoints) {
  const cached = findFreshEndpointDiscovery(endpoint, allEndpoints);
  if (!cached) return void 0;
  const found = cached.models.find((m) => m.id === modelId);
  if (found && found.maxOutputTokens !== void 0) return found.maxOutputTokens;
  return void 0;
}
function resolveModelMaxOutputTokens(endpoint, modelId, allEndpoints) {
  const declared = findDeclaredModel(endpoint, modelId);
  if (declared && declared.maxOutputTokens !== void 0) {
    return declared.maxOutputTokens;
  }
  const cached = cachedDiscoveredMaxOutputTokens(endpoint, modelId, allEndpoints);
  return cached ?? null;
}
function cachedDiscoveredVision(endpoint, modelId, allEndpoints) {
  const cached = findFreshEndpointDiscovery(endpoint, allEndpoints);
  if (!cached) return void 0;
  const found = cached.models.find((m) => m.id === modelId);
  if (found && typeof found.capabilities?.vision === "boolean") return found.capabilities.vision;
  return void 0;
}
function* resolveModelVision(endpoint, modelId, allEndpoints) {
  if (resolveEndpointKind(endpoint) === "decision_only") return false;
  const declared = findDeclaredModel(endpoint, modelId);
  if (declared?.vision !== void 0) return declared.vision;
  if (declared?.capabilities?.vision !== void 0) return declared.capabilities.vision;
  const cachedModelVision = cachedDiscoveredVision(endpoint, modelId, allEndpoints);
  if (cachedModelVision !== void 0) return cachedModelVision;
  const cacheKey = `${endpoint.id}|${endpoint.baseUrl}`;
  const now = host.unixNowMs();
  const cachedProps = propsVisionCache.get(cacheKey);
  if (cachedProps && now - cachedProps.discoveredAtMs >= 0 && now - cachedProps.discoveredAtMs < CACHE_TTL_MS) {
    return cachedProps.vision;
  }
  try {
    const adapter = resolveProviderAdapter(endpoint);
    const key = yield* adapter.endpointKey(endpoint);
    const url = propsUrlForEndpoint(endpoint.baseUrl);
    const headers = {
      accept: "application/json",
      ...key ? { authorization: `Bearer ${key}` } : {}
    };
    const discovered = yield* ioThen(
      host.io.fetch({ url, method: "GET", headers, timeoutMs: 3e3 }),
      (result) => {
        if (result.error || !result.status || result.status < 200 || result.status >= 300) return null;
        return parseEndpointPropsVision(result.body);
      }
    );
    if (discovered !== null) {
      if (propsVisionCache.size >= CACHE_MAX_ENTRIES) {
        const oldest = propsVisionCache.keys().next().value;
        if (oldest !== void 0) propsVisionCache.delete(oldest);
      }
      propsVisionCache.set(cacheKey, { discoveredAtMs: now, vision: discovered });
      return discovered;
    }
  } catch {
  }
  return false;
}
function* resolveDiscoveredContextWindow(endpoint, modelId, allEndpoints) {
  if (endpoint.discoverModels === false) return null;
  const cached = cachedDiscoveredContextWindow(endpoint, modelId, allEndpoints);
  if (cached !== void 0) return cached;
  const endpoints = allEndpoints && allEndpoints.length ? allEndpoints : [endpoint];
  yield* listCatalog(endpoints, { endpointId: endpoint.id, timeoutMs: 3e3 });
  const afterProbe = cachedDiscoveredContextWindow(endpoint, modelId, endpoints);
  return afterProbe ?? null;
}

// rotterdom/src/config.ts
function settings() {
  const value = JSON.parse(host.settingsJson() || "{}");
  if (!Array.isArray(value.endpoints)) throw new Error("configure endpoints first");
  const defaultEndpoint = value.endpoints[0];
  const firstModel = defaultEndpoint?.models?.[0];
  const defaultModelId = value.model || (typeof firstModel === "string" ? firstModel : firstModel?.id || "");
  if (value.profiles === void 0) {
    value.profiles = predefinedProfiles(defaultEndpoint?.id || "", defaultModelId, value.root || "");
    value.defaultProfile || (value.defaultProfile = "coding");
  } else if (Array.isArray(value.profiles)) {
    value.profiles = value.profiles.map((item) => ({
      ...item,
      source: item?.source ?? "user",
      revision: item?.revision ?? 1
    }));
  }
  if (!Array.isArray(value.profiles)) throw new Error("invalid profiles");
  for (const group of [value.endpoints, value.profiles]) {
    const ids = /* @__PURE__ */ new Set();
    for (const item of group) {
      if (!item || typeof item.id !== "string" || !/^[a-z0-9_-]+$/.test(item.id) || ids.has(item.id)) {
        throw new Error("invalid or duplicate config id");
      }
      ids.add(item.id);
    }
  }
  for (const endpoint of value.endpoints) {
    if (typeof endpoint.baseUrl !== "string" || !Array.isArray(endpoint.models)) {
      throw new Error("unknown or invalid endpoint");
    }
    if (endpoint.promptCacheKey !== void 0 && typeof endpoint.promptCacheKey !== "boolean") {
      throw new Error("invalid endpoint promptCacheKey");
    }
    resolveProviderAdapter(endpoint);
    for (const entry of endpoint.models) normalizeModelDeclaration(entry, endpoint);
  }
  if (value.statusLine !== void 0 && typeof value.statusLine !== "boolean") throw new Error("invalid statusLine");
  for (const item of value.profiles) {
    if (item.statusLine !== void 0 && typeof item.statusLine !== "boolean") throw new Error("invalid profile statusLine");
  }
  return value;
}
function applyRevisionToProfile(profile, stored) {
  if (!stored || profile.source !== "user") return profile;
  const p = stored.patch;
  return {
    ...profile,
    revision: stored.revision,
    ...p.displayName !== void 0 ? { name: p.displayName } : {},
    ...p.summary !== void 0 ? { summary: p.summary } : {},
    ...p.basePrompt !== void 0 ? { basePrompt: p.basePrompt } : {},
    ...p.systemPrompt !== void 0 ? { systemPrompt: p.systemPrompt } : {},
    ...p.customPrompt !== void 0 ? { customPrompt: p.customPrompt } : {},
    ...p.promptMode !== void 0 ? { promptMode: p.promptMode } : {},
    ...p.readOnly !== void 0 ? { readOnly: p.readOnly } : {},
    ...p.toolPolicy !== void 0 ? { toolPolicy: p.toolPolicy } : {},
    ...p.allow !== void 0 ? { allow: [...p.allow] } : {},
    ...p.deny !== void 0 ? { deny: [...p.deny] } : {},
    ...p.model !== void 0 ? { model: p.model } : {},
    ...p.context !== void 0 ? { context: { ...p.context } } : {},
    ...p.params !== void 0 ? { params: { ...profile.params ?? {}, ...p.params } } : {},
    ...p.budgets !== void 0 ? { budgets: { ...profile.budgets, ...p.budgets } } : {},
    ...p.targets !== void 0 ? { targets: { ...profile.targets ?? {}, ...p.targets } } : {}
  };
}
function applyHostSpecialization(base, spec, sessionPromptMode) {
  const validated2 = validateSpecialization(spec);
  const baseAllowSet = new Set(base.allow);
  const verifiedVerbs = indexPluginVerbs(validated2.pluginVerbs);
  let nextAllow;
  if (!validated2.tools) {
    nextAllow = [...base.allow];
  } else if (validated2.tools.policy === "exclusive") {
    const seen = /* @__PURE__ */ new Set();
    nextAllow = [];
    for (const name of validated2.tools.allow) {
      if (seen.has(name)) continue;
      const ext = parseExternalToolRef(name);
      const allowed = ext ? ext.kind === "plugin" && verifiedVerbs.has(name) : baseAllowSet.has(name);
      if (allowed) {
        seen.add(name);
        nextAllow.push(name);
      }
    }
  } else {
    const seen = new Set(base.allow);
    nextAllow = [...base.allow];
    for (const name of validated2.tools.allow) {
      if (seen.has(name)) continue;
      const ext = parseExternalToolRef(name);
      if (ext?.kind === "plugin" && verifiedVerbs.has(name)) {
        seen.add(name);
        nextAllow.push(name);
      }
    }
  }
  const nextDeny = validated2.tools?.deny ? [.../* @__PURE__ */ new Set([...base.deny, ...validated2.tools.deny])] : [...base.deny];
  const nextPolicy = validated2.tools?.policy ?? base.toolPolicy ?? "default";
  const nextPromptMode = resolvePromptMode(sessionPromptMode, validated2.promptMode, base.promptMode ?? "normal");
  return {
    ...base,
    name: validated2.displayName ?? base.name,
    summary: validated2.summary ?? base.summary,
    source: validated2.source,
    revision: validated2.revision ?? base.revision ?? 1,
    specializationId: validated2.id,
    ...validated2.basePrompt !== void 0 ? { basePrompt: validated2.basePrompt } : {},
    promptMode: nextPromptMode,
    toolPolicy: nextPolicy,
    allow: nextAllow,
    deny: nextDeny,
    ...validated2.context !== void 0 ? { context: validated2.context } : {},
    ...validated2.pluginVerbs !== void 0 ? { pluginVerbs: [...validated2.pluginVerbs] } : {}
  };
}
function resolve(idOrOptions, model, customPrompt, hostContext, promptMode) {
  const opts = typeof idOrOptions === "object" && idOrOptions !== null ? idOrOptions : { id: idOrOptions, model, customPrompt, hostContext, promptMode };
  const s = settings();
  const rawProfile = s.profiles.find((p) => p.id === (opts.id || s.defaultProfile));
  if (!rawProfile) throw new Error("unknown profile");
  let working = applyRevisionToProfile(rawProfile, opts.revisions?.[rawProfile.id]);
  const validatedIdentity = opts.identity !== void 0 ? validateSessionIdentity(opts.identity) : void 0;
  if (opts.specialization !== void 0) {
    working = applyHostSpecialization(working, opts.specialization, opts.promptMode);
  }
  const effectivePromptMode = resolvePromptMode(
    opts.promptMode,
    opts.specialization?.promptMode,
    working.promptMode ?? "normal"
  );
  const rawModel = opts.model || working.model;
  let normalizedModel = typeof rawModel === "string" ? rawModel.replace(/^rotterdom:/, "") : rawModel;
  let explicitEndpointId;
  if (typeof normalizedModel === "string") {
    const slash = normalizedModel.indexOf("/");
    if (slash > 0) {
      const candidateEndpoint = normalizedModel.slice(0, slash);
      const restModel = normalizedModel.slice(slash + 1);
      if (restModel && s.endpoints.some((e) => e.id === candidateEndpoint)) {
        explicitEndpointId = candidateEndpoint;
        normalizedModel = restModel;
      }
    }
  }
  const profile = withPromptSettings(
    {
      ...working,
      ...explicitEndpointId ? { endpoint: explicitEndpointId } : {},
      model: normalizedModel,
      root: validatedIdentity?.cwd ?? working.root,
      ownTab: void 0,
      hostContext: void 0,
      identity: validatedIdentity,
      decisionOnly: void 0,
      ...(working.statusLine ?? s.statusLine) === false ? { statusLine: false } : {}
    },
    {
      ...opts.customPrompt === void 0 ? {} : { customPrompt: opts.customPrompt },
      hostContext: opts.hostContext,
      promptMode: effectivePromptMode
    }
  );
  let endpoint = s.endpoints.find((e) => e.id === (explicitEndpointId ?? working.endpoint));
  if (rawProfile.source === "bundled" && endpoint && Array.isArray(endpoint.models) && !isModelDeclaredOnEndpoint(endpoint, profile.model)) {
    const owner = s.endpoints.find(
      (e) => typeof e.baseUrl === "string" && Array.isArray(e.models) && e.kind !== "decision_only" && isModelDeclaredOnEndpoint(e, profile.model)
    );
    if (owner) {
      endpoint = owner;
      profile.endpoint = owner.id;
    }
  }
  if (!endpoint || typeof endpoint.baseUrl !== "string" || !Array.isArray(endpoint.models)) {
    throw new Error("unknown or invalid endpoint");
  }
  assertChatCapableEndpoint(endpoint, profile.model);
  assertModelChatCapable(endpoint, profile.model);
  if (!isModelDeclaredOnEndpoint(endpoint, profile.model)) {
    throw new Error("model is not configured on the selected profile endpoint");
  }
  if (!profile.model || typeof profile.systemPrompt !== "string" || typeof profile.root !== "string" || !/^(\/|[A-Za-z]:[\\/])/.test(profile.root) || !Array.isArray(profile.allow) || !Array.isArray(profile.deny)) {
    throw new Error("invalid profile");
  }
  for (const [key, ceiling] of [
    ["tokens", 1e7],
    ["turns", 100],
    ["deadlineMs", 36e5]
  ]) {
    const budget = profile.budgets?.[key];
    if (!Number.isInteger(budget) || budget <= 0 || budget > ceiling) throw new Error(`invalid ${key} budget`);
  }
  if (profile.context !== void 0) {
    if (typeof profile.context === "string") {
      if (profile.context.length > 16384) throw new Error("project context exceeds limit");
    } else {
      validateSpecializationContext(profile.context);
    }
  }
  if (profile.targets) {
    for (const values of Object.values(profile.targets)) {
      if (!Array.isArray(values) || values.length > 128 || values.some(
        (value) => typeof value !== "string" || !value || value.length > 256 || value.startsWith("-") || /[\x00-\x1f]/.test(value)
      )) {
        throw new Error("invalid target scope");
      }
    }
  }
  if (profile.params) {
    for (const [key, value] of Object.entries(profile.params)) {
      if (key === "enable_thinking") {
        if (typeof value !== "boolean") throw new Error("invalid thinking parameter");
        continue;
      }
      if (!["temperature", "top_p", "seed"].includes(key) || typeof value !== "number" || !Number.isFinite(value) || key === "temperature" && (value < 0 || value > 2) || key === "top_p" && (value < 0 || value > 1) || key === "seed" && !Number.isInteger(value)) {
        throw new Error("invalid sampling parameter");
      }
    }
  }
  return { profile, endpoint };
}

// rotterdom/src/decision.ts
var selectedModel = "";
function resolveDecisionSelection() {
  const s = settings();
  const endpoints = s.endpoints;
  const decisionCfg = s.decision ?? {};
  if (decisionCfg.endpoint) {
    const endpoint2 = endpoints.find((e) => e.id === decisionCfg.endpoint);
    if (!endpoint2) throw new Error("decision endpoint unavailable");
    const adapter2 = resolveProviderAdapter(endpoint2);
    const deadlineMs = decisionCfg.deadlineMs ?? 3e4;
    const tokens = decisionCfg.tokens ?? 4096;
    if (!Number.isInteger(deadlineMs) || deadlineMs <= 0 || deadlineMs > 36e5 || !Number.isInteger(tokens) || tokens <= 0 || tokens > 1e6) {
      throw new Error("invalid decision budget");
    }
    const defaultModel = endpoint2.models?.[0] ? declarationId(endpoint2.models[0]) : "";
    return {
      endpoints,
      endpoint: endpoint2,
      adapter: adapter2,
      model: selectedModel || decisionCfg.model || defaultModel,
      maxDeadlineMs: deadlineMs,
      maxTokens: tokens
    };
  }
  const profile = s.profiles.find((p) => p.id === (decisionCfg.profile || s.defaultProfile));
  const endpoint = endpoints.find((e) => e.id === profile?.endpoint);
  if (!profile || !endpoint) throw new Error("decision profile unavailable");
  if (!Number.isInteger(profile.budgets?.deadlineMs) || profile.budgets.deadlineMs <= 0 || profile.budgets.deadlineMs > 36e5 || !Number.isInteger(profile.budgets?.tokens) || profile.budgets.tokens <= 0 || profile.budgets.tokens > 1e6) {
    throw new Error("invalid decision budget");
  }
  const adapter = resolveProviderAdapter(endpoint);
  return {
    endpoints,
    endpoint,
    adapter,
    model: selectedModel || decisionCfg.model || profile.model,
    maxDeadlineMs: profile.budgets.deadlineMs,
    maxTokens: profile.budgets.tokens
  };
}
function* models(binaryFingerprint) {
  try {
    const selected = resolveDecisionSelection();
    return yield* listDecisionModels(selected.endpoints, {
      endpointId: selected.endpoint.id,
      timeoutMs: Math.min(3e4, selected.maxDeadlineMs),
      binaryFingerprint
    });
  } catch {
    return [];
  }
}
var decisionModel = {
  supportsCalibratedChoiceConfidence() {
    try {
      return resolveDecisionSelection().adapter.supportsCalibratedChoiceConfidence;
    } catch {
      return false;
    }
  },
  supportsQuestionBatch() {
    try {
      return resolveDecisionSelection().adapter.supportsQuestionBatch;
    } catch {
      return true;
    }
  },
  primitives() {
    return { choice: true, noul: true, score: true };
  },
  models,
  modelId() {
    try {
      return resolveDecisionSelection().model || null;
    } catch {
      return null;
    }
  },
  selectModel(id) {
    if (typeof id !== "string" || !id) return false;
    selectedModel = id;
    return true;
  },
  metadata() {
    try {
      const selected = resolveDecisionSelection();
      return {
        display_name: selected.endpoint.displayName || "Rotterdom",
        server_address: selected.endpoint.baseUrl
      };
    } catch {
      return { display_name: "Rotterdom" };
    }
  },
  *decide(input, remainingMs) {
    if (remainingMs !== void 0 && (!Number.isFinite(remainingMs) || remainingMs < 1)) {
      return { error: "timeout" };
    }
    let selected;
    let key;
    try {
      selected = resolveDecisionSelection();
      key = yield* selected.adapter.endpointKey(selected.endpoint);
    } catch {
      return { error: "unavailable" };
    }
    if (!selected.model) return { error: "unavailable" };
    return yield* selected.adapter.decide({
      endpoint: selected.endpoint,
      model: selected.model,
      state: input.state,
      questions: { single: { instructions: input.instructions, question: input.question } },
      remainingMs,
      maxDeadlineMs: selected.maxDeadlineMs,
      maxTokens: selected.maxTokens,
      key
    });
  },
  *decideQuestions(input, remainingMs) {
    if (remainingMs !== void 0 && (!Number.isFinite(remainingMs) || remainingMs < 1)) {
      return { error: "timeout" };
    }
    let selected;
    let key;
    try {
      selected = resolveDecisionSelection();
      key = yield* selected.adapter.endpointKey(selected.endpoint);
    } catch {
      return { error: "unavailable" };
    }
    if (!selected.model) return { error: "unavailable" };
    return yield* selected.adapter.decideQuestions({
      endpoint: selected.endpoint,
      model: selected.model,
      state: input.state,
      questions: input.questions,
      remainingMs,
      maxDeadlineMs: selected.maxDeadlineMs,
      maxTokens: selected.maxTokens,
      key
    });
  }
};
var decision_default = decisionModel;

// rotterdom/src/meter.ts
var TOOL_RESULT_CHARS = 32768;
var count = (value) => typeof value === "number" && Number.isFinite(value) && value >= 0;
function formatStatusLine(parts) {
  const out = [`[rotterdom] turn ${Math.max(0, Math.floor(parts.turn))}`];
  if (count(parts.contextTokens) && parts.contextTokens > 0) {
    const used = Math.round(parts.contextTokens);
    const window = count(parts.windowTokens) && parts.windowTokens > 0 ? Math.round(parts.windowTokens) : void 0;
    out.push(
      window !== void 0 ? `context ${used} / ${window} tokens (${Math.round(used * 100 / window)}%)` : `context ${used} tokens`
    );
  }
  if (count(parts.cachedTokens) && count(parts.promptTokens) && parts.promptTokens > 0) {
    const percent = Math.round(Math.min(parts.cachedTokens, parts.promptTokens) * 100 / parts.promptTokens);
    if (percent > 0) out.push(`cached ${percent}%`);
  }
  if (count(parts.elapsedMs)) out.push(`elapsed ${(parts.elapsedMs / 1e3).toFixed(1)}s`);
  return out.join(" | ");
}
function statusLineParts(turn, usage, windowTokens, elapsedMs) {
  return {
    turn,
    ...usage ? { contextTokens: usage.input + usage.output, cachedTokens: usage.input - usage.uncached_input, promptTokens: usage.input } : {},
    windowTokens,
    ...elapsedMs !== void 0 ? { elapsedMs } : {}
  };
}
function truncateMiddle(text, budget) {
  if (text.length <= budget) return text;
  const keep = Math.max(0, Math.floor(budget));
  const head = headUnits(text, Math.floor(keep / 2));
  const tail = tailUnits(text, keep - Math.floor(keep / 2));
  const omittedChars = text.length - head.length - tail.length;
  let lines = 0;
  for (let i = head.length; i < text.length - tail.length; i++) if (text.charCodeAt(i) === 10) lines++;
  return `${head}
\u2026[${omittedChars} chars, ${lines} lines omitted]\u2026
${tail}`;
}
function isShellValue(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const v = value;
  return typeof v.stdout === "string" || typeof v.stderr === "string";
}
function splitBudget(out, err, budget) {
  if (out + err <= budget) return [out, err];
  if (err <= Math.floor(budget / 3)) return [budget - err, err];
  if (out <= Math.floor(budget * 2 / 3)) return [out, budget - out];
  const outBudget = Math.floor(budget * 2 / 3);
  return [outBudget, budget - outBudget];
}
function shrinkShellValue(value, note, limit = TOOL_RESULT_CHARS) {
  const stdout = typeof value.stdout === "string" ? value.stdout : "";
  const stderr = typeof value.stderr === "string" ? value.stderr : "";
  let budget = Math.max(0, limit - 1024 - note.length);
  let candidate = value;
  for (let attempt = 0; attempt < 8; attempt++) {
    const [outBudget, errBudget] = splitBudget(stdout.length, stderr.length, budget);
    candidate = {
      ...value,
      ...typeof value.stdout === "string" ? { stdout: truncateMiddle(stdout, outBudget) } : {},
      ...typeof value.stderr === "string" ? { stderr: truncateMiddle(stderr, errBudget) } : {},
      note
    };
    const size = JSON.stringify(candidate).length;
    if (size <= limit) return candidate;
    budget = Math.max(0, Math.floor(budget * limit * 0.9 / size));
  }
  return candidate;
}
function spillText(value, maxBytes = MAX_FILE) {
  const stdout = typeof value.stdout === "string" ? value.stdout : "";
  const stderr = typeof value.stderr === "string" ? value.stderr : "";
  const full = stderr ? `${stdout}${stdout && !stdout.endsWith("\n") ? "\n" : ""}--- stderr ---
${stderr}` : stdout;
  let text = full;
  for (let attempt = 0; attempt < 8; attempt++) {
    const bytes = utf8Length(text);
    if (bytes <= maxBytes) break;
    text = truncateMiddle(text, Math.max(0, Math.floor(text.length * maxBytes * 0.95 / bytes) - 64));
  }
  return { text, truncated: text !== full };
}
function safeName(text) {
  return text.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 120) || "call";
}
function* boundShellResult(profile, turn, callId, value, limit = TOOL_RESULT_CHARS) {
  if (!isShellValue(value)) return value;
  if (JSON.stringify(value).length <= limit) return value;
  const rel = `outputs/turn-${Math.max(0, Math.floor(turn))}-${safeName(callId)}.txt`;
  let note = "[full output not saved: agent pad unavailable]";
  if (ownPadDir(profile)) {
    try {
      const spill = spillText(value);
      const path = yield* confinedPath(profile, `pad:${rel}`, true);
      if (!(yield* host.io.fs.writeFileAtomic(path, spill.text))) throw new Error("write failed");
      note = `[full output${spill.truncated ? " (middle-truncated to fit the read limit)" : ""} saved to pad:${rel}; use read_file with offset/limit to inspect]`;
    } catch {
      note = "[full output not saved: agent pad write failed]";
    }
  }
  return shrinkShellValue(value, note, limit);
}

// rotterdom/src/context.ts
var DEFAULT_CONTEXT_MODE = "compact";
var DEFAULT_COMPACT_THRESHOLD = 0.8;
var DEFAULT_RESERVE_OUTPUT_TOKENS = 4096;
var DEFAULT_MAX_OUTPUT_TOKENS = 32768;
var DEFAULT_KEEP_RECENT_TURNS = 4;
var MAX_SUMMARY_CHARS = 16384;
var MAX_COMPACTION_OUTPUT_TOKENS = 1024;
var MAX_COMPACTION_TIMEOUT_MS = 3e4;
var MAX_COMPACTION_INPUT_TOKENS = 24e3;
var ELIDED_TOOL_MARKER_PREFIX = "[tool output elided";
var COMPACTION_TOOL_EXCERPT_CHARS = 1200;
var COMPACTION_ARGS_EXCERPT_CHARS = 400;
var COMPACTION_TEXT_EXCERPT_CHARS = 2400;
var MIN_COMPACTION_ENTRY_CHARS = 120;
var MIN_ELIDE_TOOL_CHARS = 160;
var ContextWindowError = class extends Error {
  constructor(message) {
    super(message);
    this.name = "ContextWindowError";
  }
};
var CompactionError = class extends Error {
  constructor(message) {
    super(message);
    this.name = "CompactionError";
  }
};
var byteLength4 = utf8Length;
function clampReportedTokens(value) {
  if (!Number.isFinite(value) || value <= 0) return 0;
  return Math.min(MAX_REPORTED_TOKENS, Math.round(value));
}
function extractContextConfig(profile) {
  if (profile.context && typeof profile.context === "object") {
    return profile.context;
  }
  return null;
}
function resolveMaxOutputTokens(profile, endpoint) {
  const declared = resolveModelMaxOutputTokens(endpoint, profile.model);
  if (declared !== null && Number.isSafeInteger(declared) && declared > 0) {
    return clampReportedTokens(declared);
  }
  const cfg = extractContextConfig(profile);
  if (cfg?.reserveOutputTokens !== void 0 && Number.isSafeInteger(cfg.reserveOutputTokens) && cfg.reserveOutputTokens > DEFAULT_MAX_OUTPUT_TOKENS) {
    return clampReportedTokens(cfg.reserveOutputTokens);
  }
  return DEFAULT_MAX_OUTPUT_TOKENS;
}
function resolveContextWindow(profile, endpoint, discoveredContextWindow = null) {
  const cfg = extractContextConfig(profile);
  const declared = findDeclaredModel(endpoint, profile.model);
  return resolveCappedContextWindow({
    profileWindowTokens: cfg?.windowTokens,
    declaredContextWindow: declared?.contextWindow,
    discoveredContextWindow: endpoint.discoverModels === false ? null : discoveredContextWindow
  });
}
function* resolveEffectiveContextWindow(profile, endpoint, allEndpoints) {
  const cfg = extractContextConfig(profile);
  const declared = findDeclaredModel(endpoint, profile.model);
  const hasProfileCap = cfg?.windowTokens !== void 0 && Number.isSafeInteger(cfg.windowTokens) && cfg.windowTokens > 0;
  if (!hasProfileCap && declared?.contextWindow === null) {
    return null;
  }
  const discovered = yield* resolveDiscoveredContextWindow(endpoint, profile.model, allEndpoints);
  return resolveContextWindow(profile, endpoint, discovered);
}
function resolveContextSettings(profile, endpoint, discoveredContextWindow = null) {
  const cfg = extractContextConfig(profile);
  const mode = cfg?.mode ?? DEFAULT_CONTEXT_MODE;
  const compactThreshold = cfg?.compactThreshold ?? DEFAULT_COMPACT_THRESHOLD;
  const contextWindow = resolveContextWindow(profile, endpoint, discoveredContextWindow);
  const explicitReserveOutputTokens = cfg?.reserveOutputTokens !== void 0;
  let reserveOutputTokens;
  if (cfg?.reserveOutputTokens !== void 0) {
    reserveOutputTokens = cfg.reserveOutputTokens;
  } else if (contextWindow !== null) {
    const desiredOutputTokens = resolveMaxOutputTokens(profile, endpoint);
    reserveOutputTokens = Math.min(desiredOutputTokens, Math.max(1, Math.floor(contextWindow * 0.25)));
  } else {
    reserveOutputTokens = DEFAULT_RESERVE_OUTPUT_TOKENS;
  }
  let usableWindow = null;
  let compactionThresholdTokens = null;
  if (contextWindow !== null) {
    usableWindow = contextWindow - reserveOutputTokens;
    if (usableWindow <= 0) {
      throw new ContextWindowError(
        `context reserveOutputTokens (${reserveOutputTokens}) must be smaller than effective contextWindow (${contextWindow})`
      );
    }
    if (mode === "compact") {
      compactionThresholdTokens = Math.max(1, Math.min(contextWindow, Math.floor(usableWindow * compactThreshold)));
    }
  }
  return {
    mode,
    contextWindow,
    compactThreshold,
    reserveOutputTokens,
    explicitReserveOutputTokens,
    usableWindow,
    compactionThresholdTokens,
    keepRecentTurns: cfg?.keepRecentTurns,
    pinnedState: cfg?.pinnedState,
    pinInitialUserTurn: cfg?.pinInitialUserTurn === true,
    compactInstructions: cfg?.compactInstructions
  };
}
function assertContextConfiguration(resolved) {
  if (resolved.mode === "limited" && resolved.contextWindow === null) {
    throw new ContextWindowError(
      "limited context mode requires a known contextWindow (set profile.context.windowTokens or configure model contextWindow)"
    );
  }
  if (resolved.contextWindow !== null && (resolved.usableWindow === null || resolved.usableWindow <= 0)) {
    throw new ContextWindowError("usable context window must be positive");
  }
}
function buildTurnContext(occupancy, resolved, tokensPerSec) {
  const speed = tokensPerSec !== void 0 && Number.isFinite(tokensPerSec) && tokensPerSec > 0 ? { tokens_per_sec: Math.round(tokensPerSec * 10) / 10 } : {};
  if (resolved.contextWindow !== null) {
    const windowTokens = clampReportedTokens(resolved.contextWindow);
    const used = occupancy ? clampReportedTokens(occupancy.usedTokens) : 0;
    const rawThreshold = resolved.mode === "compact" && resolved.compactionThresholdTokens !== null ? Math.min(clampReportedTokens(resolved.compactionThresholdTokens), windowTokens) : void 0;
    const threshold = rawThreshold !== void 0 && rawThreshold > 0 ? rawThreshold : void 0;
    return {
      used_tokens: used,
      window_tokens: windowTokens,
      ...threshold !== void 0 ? { compaction_threshold_tokens: threshold } : {},
      cost_usd: null,
      ...speed,
      source: "rotterdom"
    };
  }
  if (occupancy !== void 0) {
    return {
      used_tokens: clampReportedTokens(occupancy.usedTokens),
      window_tokens: 0,
      cost_usd: null,
      ...speed,
      source: "rotterdom"
    };
  }
  return void 0;
}
function estimateTextTokens(text) {
  if (!text) return 0;
  return Math.ceil(byteLength4(text) / 3);
}
function estimateTurnTokens(turn) {
  let tokens = 6 + estimateTextTokens(turn.content);
  if (turn.meter) tokens += estimateTextTokens(turn.meter) + 1;
  if (turn.toolCallId) tokens += estimateTextTokens(turn.toolCallId);
  if (turn.attachments?.length) tokens += turn.attachments.length * IMAGE_ATTACHMENT_ESTIMATED_TOKENS;
  for (const call of turn.toolCalls ?? []) {
    tokens += 8 + estimateTextTokens(call.id) + estimateTextTokens(call.name) + estimateTextTokens(call.arguments);
  }
  return tokens;
}
function estimateToolsTokens(tools) {
  if (!tools.length) return 0;
  return estimateTextTokens(JSON.stringify(tools));
}
function estimateGroupTokens(group) {
  let total = 0;
  for (const turn of group.turns) total += estimateTurnTokens(turn);
  return total;
}
function groupAtomicTurns(turns) {
  const groups = [];
  let i = 0;
  while (i < turns.length) {
    const current = turns[i];
    if (current.role === "assistant" && current.toolCalls?.length) {
      const start = i;
      const expectedIds = new Set(current.toolCalls.map((call) => call.id));
      const answeredIds = /* @__PURE__ */ new Set();
      const unit = [current];
      i++;
      while (i < turns.length && turns[i].role === "tool") {
        const toolTurn = turns[i];
        unit.push(toolTurn);
        if (toolTurn.toolCallId && expectedIds.has(toolTurn.toolCallId)) {
          answeredIds.add(toolTurn.toolCallId);
        }
        i++;
      }
      groups.push({
        turns: unit,
        hasUnresolvedToolCalls: answeredIds.size < expectedIds.size,
        hasToolCalls: true,
        startIndex: start,
        endIndex: i
      });
      continue;
    }
    if (current.role === "tool" && groups.length > 0) {
      const prev = groups[groups.length - 1];
      prev.turns.push(current);
      prev.endIndex = i + 1;
      i++;
      continue;
    }
    groups.push({
      turns: [current],
      hasUnresolvedToolCalls: false,
      hasToolCalls: false,
      startIndex: i,
      endIndex: i + 1
    });
    i++;
  }
  return groups;
}
function buildWireTurns(turns, resolved, compaction) {
  const out = [];
  if (resolved.pinnedState) {
    out.push({ role: "user", content: `[Pinned session state]
${resolved.pinnedState}` });
  }
  const hasSummary = resolved.mode === "compact" && Boolean(compaction?.summary);
  if (resolved.pinInitialUserTurn && turns.length > 0 && turns[0].role === "user") {
    out.push(turns[0]);
    if (hasSummary) {
      out.push({ role: "user", content: `[Compacted conversation summary]
${compaction.summary}` });
    }
    for (let i = 1; i < turns.length; i++) out.push(turns[i]);
    return out;
  }
  if (hasSummary) {
    out.push({ role: "user", content: `[Compacted conversation summary]
${compaction.summary}` });
  }
  for (const turn of turns) out.push(turn);
  return out;
}
function estimateFullPromptTokens(systemPrompt, wireTurns, tools) {
  const systemPromptTokens = 8 + estimateTextTokens(systemPrompt) + estimateToolsTokens(tools);
  let turnTokens = 0;
  for (const turn of wireTurns) turnTokens += estimateTurnTokens(turn);
  return { total: systemPromptTokens + turnTokens, systemPromptTokens };
}
function estimateRequestPromptTokens(systemPrompt, wireTurns, tools, history) {
  const full = estimateFullPromptTokens(systemPrompt, wireTurns, tools);
  const lastOcc = history.occupancy;
  const epoch = history.compaction?.epoch ?? 0;
  if (lastOcc && lastOcc.measured && lastOcc.compactionEpoch === epoch && lastOcc.atTurnCount <= history.turns.length) {
    let deltaTokens = 0;
    for (let i = lastOcc.atTurnCount; i < history.turns.length; i++) {
      deltaTokens += estimateTurnTokens(history.turns[i]);
    }
    const sysDelta = lastOcc.systemPromptTokens !== void 0 ? Math.max(0, full.systemPromptTokens - lastOcc.systemPromptTokens) : 0;
    const prefixEstimated = Math.max(1, full.total - deltaTokens - sysDelta);
    const densityScale = Math.max(1, Math.min(4, lastOcc.usedTokens / prefixEstimated));
    return {
      estimatedPromptTokens: lastOcc.usedTokens + deltaTokens + sysDelta,
      systemPromptTokens: full.systemPromptTokens,
      deltaTokens,
      densityScale
    };
  }
  return {
    estimatedPromptTokens: full.total,
    systemPromptTokens: full.systemPromptTokens,
    deltaTokens: 0,
    densityScale: 1
  };
}
function findMandatoryTailStart(groups) {
  if (!groups.length) return 0;
  let start = groups.length - 1;
  if (groups[start].turns.length === 1 && groups[start].turns[0].role === "user" && start > 0 && groups[start - 1].hasToolCalls) {
    start -= 1;
  }
  for (let i = 0; i < start; i++) {
    if (groups[i].hasUnresolvedToolCalls) {
      start = i;
      break;
    }
  }
  return start;
}
function planLimitedWindow(groups, resolved, fixedOverheadTokens) {
  if (resolved.usableWindow === null) {
    throw new ContextWindowError("limited context mode requires a known contextWindow");
  }
  const hasPinnedInitial = resolved.pinInitialUserTurn && groups.length > 0 && groups[0].turns.length === 1 && groups[0].turns[0].role === "user";
  const pinnedInitial = hasPinnedInitial ? groups[0] : null;
  const rest = hasPinnedInitial ? groups.slice(1) : [...groups];
  const pinnedTokens = fixedOverheadTokens + (pinnedInitial ? estimateGroupTokens(pinnedInitial) : 0);
  if (!rest.length) {
    if (pinnedTokens > resolved.usableWindow) {
      throw new ContextWindowError(
        `context window exceeded: pinned prompt and state require ~${pinnedTokens} tokens, exceeding usable window ${resolved.usableWindow}`
      );
    }
    return { pinnedInitial, droppedGroups: [], keptTail: [] };
  }
  const mandatoryStart = findMandatoryTailStart(rest);
  const mandatoryTail = rest.slice(mandatoryStart);
  let tailTokens = 0;
  for (const g of mandatoryTail) tailTokens += estimateGroupTokens(g);
  if (pinnedTokens + tailTokens > resolved.usableWindow) {
    throw new ContextWindowError(
      `context window exceeded: pinned prompt/state and indivisible active turn group require ~${pinnedTokens + tailTokens} tokens, exceeding usable window ${resolved.usableWindow}`
    );
  }
  const maxGroups = resolved.keepRecentTurns !== void 0 ? Math.max(resolved.keepRecentTurns, mandatoryTail.length) : rest.length;
  let keptStart = mandatoryStart;
  for (let i = mandatoryStart - 1; i >= 0; i--) {
    const keptCount = rest.length - keptStart;
    if (keptCount >= maxGroups) break;
    const cost = estimateGroupTokens(rest[i]);
    if (pinnedTokens + tailTokens + cost > resolved.usableWindow) break;
    tailTokens += cost;
    keptStart = i;
  }
  return {
    pinnedInitial,
    droppedGroups: rest.slice(0, keptStart),
    keptTail: rest.slice(keptStart)
  };
}
function planCompactionPartition(groups, resolved, fixedOverheadTokens, densityScale = 1) {
  if (resolved.usableWindow === null) {
    throw new ContextWindowError("compaction requires a known contextWindow");
  }
  const hasPinnedInitial = resolved.pinInitialUserTurn && groups.length > 0 && groups[0].turns.length === 1 && groups[0].turns[0].role === "user";
  const pinnedInitial = hasPinnedInitial ? groups[0] : null;
  const rest = hasPinnedInitial ? groups.slice(1) : [...groups];
  const scale = Number.isFinite(densityScale) && densityScale > 1 ? densityScale : 1;
  const pinnedTokens = Math.ceil((fixedOverheadTokens + (pinnedInitial ? estimateGroupTokens(pinnedInitial) : 0)) * scale);
  if (!rest.length) {
    return { pinnedInitial, droppedGroups: [], keptTail: [] };
  }
  const mandatoryStart = findMandatoryTailStart(rest);
  const mandatoryTail = rest.slice(mandatoryStart);
  let tailTokens = 0;
  for (const g of mandatoryTail) tailTokens += Math.ceil(estimateGroupTokens(g) * scale);
  const keepTarget = Math.max(resolved.keepRecentTurns ?? DEFAULT_KEEP_RECENT_TURNS, mandatoryTail.length);
  const thresholdCeiling = resolved.compactionThresholdTokens ?? resolved.usableWindow;
  const summaryReserve = Math.min(MAX_COMPACTION_OUTPUT_TOKENS, resolved.reserveOutputTokens);
  const tailBudget = Math.max(
    tailTokens,
    Math.floor(Math.max(0, thresholdCeiling - pinnedTokens - summaryReserve) * 0.65)
  );
  let keptStart = mandatoryStart;
  for (let i = mandatoryStart - 1; i >= 0; i--) {
    const keptCount = rest.length - keptStart;
    if (keptCount >= keepTarget) break;
    const cost = Math.ceil(estimateGroupTokens(rest[i]) * scale);
    if (tailTokens + cost > tailBudget) break;
    tailTokens += cost;
    keptStart = i;
  }
  if (keptStart === 0 && mandatoryStart > 0) {
    keptStart = Math.max(1, Math.ceil(mandatoryStart / 2));
  }
  return {
    pinnedInitial,
    droppedGroups: rest.slice(0, keptStart),
    keptTail: rest.slice(keptStart)
  };
}
function formatTurnEntryForSummary(turn, caps) {
  if (turn.role === "assistant" && turn.toolCalls?.length) {
    const calls = turn.toolCalls.map((c) => {
      const args = caps ? truncateMiddle(c.arguments, caps.argsChars) : c.arguments;
      return `${c.name}(${args})`;
    }).join("; ");
    const content2 = turn.content ? `${caps ? truncateMiddle(turn.content, caps.textChars) : turn.content}
` : "";
    return `ASSISTANT: ${content2}[tool_calls: ${calls}]`;
  }
  if (turn.role === "tool") {
    const content2 = caps ? truncateMiddle(turn.content, caps.toolChars) : turn.content;
    return `TOOL(${turn.toolCallId ?? ""}): ${content2}`;
  }
  const content = caps ? truncateMiddle(turn.content, caps.textChars) : turn.content;
  const images = turn.attachments?.length ? turn.attachments.map(formatImagePlaceholder).join(" ") : "";
  const combined = content && images ? `${content} ${images}` : content || images;
  return `${turn.role.toUpperCase()}: ${combined}`;
}
function formatTurnsForSummary(priorSummary, groups) {
  const parts = [];
  if (priorSummary) {
    parts.push("Prior summary:\n" + priorSummary);
  }
  parts.push("Conversation turns to fold into the updated summary:");
  for (const group of groups) {
    for (const turn of group.turns) {
      parts.push(formatTurnEntryForSummary(turn));
    }
  }
  return parts.join("\n\n");
}
function computeCompactionInputBudget(contextWindow, systemPrompt, maxOutputTokens) {
  const effectiveMaxOutput = Math.max(1, Math.min(MAX_COMPACTION_OUTPUT_TOKENS, maxOutputTokens));
  if (contextWindow === null) {
    return MAX_COMPACTION_INPUT_TOKENS;
  }
  const systemTokens = 16 + estimateTextTokens(systemPrompt);
  const margin = Math.max(32, Math.floor(contextWindow * 0.15));
  const hardAvailable = Math.max(64, contextWindow - effectiveMaxOutput - systemTokens - margin);
  const scaledWindowBudget = Math.max(64, Math.floor((contextWindow - effectiveMaxOutput) * 0.75) - systemTokens);
  return Math.max(64, Math.min(MAX_COMPACTION_INPUT_TOKENS, hardAvailable, scaledWindowBudget));
}
function clampToTokenBudget(text, tokenBudget) {
  let result = text;
  for (let attempt = 0; attempt < 8 && estimateTextTokens(result) > tokenBudget; attempt++) {
    const est = estimateTextTokens(result);
    const ratio = tokenBudget * 0.9 / Math.max(1, est);
    const nextChars = Math.max(32, Math.floor(result.length * ratio) - 48);
    if (nextChars >= result.length) {
      result = headUnits(result, Math.max(1, Math.floor(result.length * 0.8)));
    } else {
      result = truncateMiddle(result, nextChars);
    }
  }
  if (estimateTextTokens(result) > tokenBudget) {
    let lo = 0;
    let hi = result.length;
    while (lo < hi) {
      const mid = lo + hi + 1 >> 1;
      if (estimateTextTokens(headUnits(result, mid)) <= tokenBudget) lo = mid;
      else hi = mid - 1;
    }
    result = headUnits(result, lo);
  }
  return result;
}
function formatTurnsForSummaryBounded(priorSummary, groups, inputTokenBudget) {
  const budget = Math.max(64, Math.floor(inputTokenBudget));
  const raw = formatTurnsForSummary(priorSummary, groups);
  if (estimateTextTokens(raw) <= budget) {
    return raw;
  }
  const headerParts = [];
  if (priorSummary) {
    const priorCharCap = Math.max(200, Math.floor(budget * 0.35 * 2.5));
    headerParts.push("Prior summary:\n" + truncateMiddle(priorSummary, priorCharCap));
  }
  headerParts.push("Conversation turns to fold into the updated summary:");
  const allTurns = groups.flatMap((g) => g.turns);
  const pass1Parts = [
    ...headerParts,
    ...allTurns.map(
      (turn) => formatTurnEntryForSummary(turn, {
        toolChars: COMPACTION_TOOL_EXCERPT_CHARS,
        argsChars: COMPACTION_ARGS_EXCERPT_CHARS,
        textChars: COMPACTION_TEXT_EXCERPT_CHARS
      })
    )
  ];
  const pass1 = pass1Parts.join("\n\n");
  if (estimateTextTokens(pass1) <= budget) {
    return pass1;
  }
  const headerText = headerParts.join("\n\n");
  const remainingTokens = Math.max(32, budget - estimateTextTokens(headerText) - 8);
  const perEntryChars = Math.floor(remainingTokens * 2.4 / Math.max(1, allTurns.length));
  if (perEntryChars >= MIN_COMPACTION_ENTRY_CHARS) {
    const pass2Parts = [
      ...headerParts,
      ...allTurns.map(
        (turn) => formatTurnEntryForSummary(turn, {
          toolChars: perEntryChars,
          argsChars: Math.max(80, Math.floor(perEntryChars * 0.4)),
          textChars: perEntryChars
        })
      )
    ];
    const pass2 = pass2Parts.join("\n\n");
    if (estimateTextTokens(pass2) <= budget) {
      return pass2;
    }
    return clampToTokenBudget(pass2, budget);
  }
  const maxEntries = Math.max(2, Math.floor(remainingTokens * 2.4 / (MIN_COMPACTION_ENTRY_CHARS + 32)));
  const entryCaps = {
    toolChars: MIN_COMPACTION_ENTRY_CHARS,
    argsChars: 80,
    textChars: MIN_COMPACTION_ENTRY_CHARS
  };
  let selectedParts;
  if (allTurns.length <= maxEntries) {
    selectedParts = allTurns.map((turn) => formatTurnEntryForSummary(turn, entryCaps));
  } else {
    const headCount = Math.max(1, Math.ceil(maxEntries / 2));
    const tailCount = Math.max(1, maxEntries - headCount);
    const omitted = allTurns.length - headCount - tailCount;
    selectedParts = [
      ...allTurns.slice(0, headCount).map((turn) => formatTurnEntryForSummary(turn, entryCaps)),
      `[${omitted} intermediate turns omitted to fit compaction input budget]`,
      ...allTurns.slice(allTurns.length - tailCount).map((turn) => formatTurnEntryForSummary(turn, entryCaps))
    ];
  }
  return clampToTokenBudget([...headerParts, ...selectedParts].join("\n\n"), budget);
}
function allocateEvent(history, spec) {
  const seq = history.nextRow ?? 0;
  history.nextRow = seq + 1;
  const event = {
    id: `row_${history.id}_${seq}`,
    type: "system",
    content: spec.content,
    systemSubtype: spec.systemSubtype,
    ...spec.timelineMarker ? { timelineMarker: spec.timelineMarker } : {},
    seq
  };
  appendPersistedEvent(history, event);
  return event;
}
var DEFAULT_COMPACTION_SYSTEM_PROMPT = "Produce one concise, factual continuation summary for this session. Preserve active goals, decisions, touched file paths and edits, command/Domios outcomes, and open items. Do not invent facts or call tools.";
var STRICT_COMPACTION_SYSTEM_PROMPT = "Write the continuation summary of the conversation below now. Output only short plain bullet points under the headings Goals, Decisions, Files, Open tasks; at most 250 words. No preamble, no reasoning, no tool calls.";
function buildCompactionSystemPrompt(compactInstructions) {
  const custom = compactInstructions?.trim();
  if (!custom) return DEFAULT_COMPACTION_SYSTEM_PROMPT;
  return `${DEFAULT_COMPACTION_SYSTEM_PROMPT}

Domain-specific compaction instructions:
${custom}`;
}
var SummaryFailure = class extends CompactionError {
  constructor(message, answered, reasoned = false, tokens = 0, usage) {
    super(message);
    this.answered = answered;
    this.reasoned = reasoned;
    this.tokens = tokens;
    this.usage = usage;
  }
};
function stripThinking(text) {
  return text.replace(/<think>[\s\S]*?<\/think>/g, "").replace(/<think>[\s\S]*$/, "").trim();
}
function responseShape(body) {
  try {
    const data = JSON.parse(body);
    const choice = data.choices?.[0];
    const message = choice?.message ?? {};
    const reasoning = [message.reasoning_content, message.reasoning].some((value) => typeof value === "string" && value.trim() !== "");
    return { reasoning, finish: typeof choice?.finish_reason === "string" ? choice.finish_reason : null };
  } catch {
    return { reasoning: false, finish: null };
  }
}
function* runSummarizationRequest(endpoint, profile, key, priorSummary, groups, maxTokens, timeoutMs, contextWindow, compactInstructions, strict) {
  const adapter = assertChatCapableEndpoint(endpoint, profile.model);
  const systemPrompt = strict ? STRICT_COMPACTION_SYSTEM_PROMPT : buildCompactionSystemPrompt(compactInstructions);
  const effectiveMaxTokens = Math.max(1, Math.min(MAX_COMPACTION_OUTPUT_TOKENS, maxTokens));
  const fullBudget = computeCompactionInputBudget(contextWindow, systemPrompt, effectiveMaxTokens);
  const inputBudget = strict ? Math.max(64, Math.floor(fullBudget / 2)) : fullBudget;
  const userContent = formatTurnsForSummaryBounded(priorSummary, groups, inputBudget);
  const noThinking = strict?.noThinking || profile.params?.enable_thinking !== void 0;
  const req = adapter.buildChatRequest({
    endpoint,
    model: profile.model,
    systemPrompt,
    turns: [{ role: "user", content: userContent }],
    tools: [],
    maxTokens: effectiveMaxTokens,
    timeoutMs: Math.max(1, Math.min(MAX_COMPACTION_TIMEOUT_MS, timeoutMs)),
    stream: false,
    params: { temperature: 0, ...noThinking ? { enable_thinking: false } : {} },
    key
  });
  if (strict) req.body = repairJsonBody(req.body);
  let result;
  try {
    result = yield* ioThen(host.io.fetch(req), (reply) => reply);
  } catch (error) {
    throw new SummaryFailure(`compaction request failed: ${String(error)}`, false);
  }
  if (result.error || !result.status || result.status < 200 || result.status >= 300) {
    const retryable = result.error ? /^job not found$/i.test(result.error.trim()) : result.status === 400 || result.status === 413 || result.status === 422 || malformedBodyRejection(result.status, result.body);
    throw new SummaryFailure(
      result.error ? `compaction failed: ${result.error}` : `compaction failed with HTTP ${result.status ?? "unknown"}`,
      retryable
    );
  }
  const shape = responseShape(result.body || "");
  let parsed;
  try {
    parsed = adapter.parseChatResponse(result.body || "");
  } catch (error) {
    throw new SummaryFailure(`compaction response invalid: ${String(error)}`, true, shape.reasoning);
  }
  if (parsed.turn.toolCalls?.length) {
    throw new SummaryFailure("compaction response unexpectedly emitted tool calls", true, shape.reasoning, parsed.tokens, parsed.usage);
  }
  const raw = parsed.turn.content ?? "";
  const reasoned = shape.reasoning || raw.includes("<think>");
  const summary = headUnits(stripThinking(raw), MAX_SUMMARY_CHARS);
  if (!summary) {
    const why = reasoned ? `only reasoning${shape.finish === "length" ? " before the output limit" : ""}` : shape.finish === "length" ? "nothing before the output limit" : "an empty summary";
    throw new SummaryFailure(`compaction response returned ${why}`, true, reasoned, parsed.tokens, parsed.usage);
  }
  return { summary, tokens: parsed.tokens, usage: parsed.usage };
}
var EXTRACT_TEXT_CHARS = 280;
var EXTRACT_ITEMS = 8;
var EXTRACT_FILES = 40;
var EXTRACT_PRIOR_CHARS = MAX_SUMMARY_CHARS;
var EXTRACT_MAX_CHARS = 8e3;
var EXTRACT_MIN_NEW_TOKENS = 128;
var EXTRACT_HEAD_TOKENS = 32;
var FALLBACK_SUMMARY_MIN_TOKENS = 64;
var PATH_ARG_KEYS = ["path", "file_path", "filePath", "file", "target", "cwd"];
function oneLine(text, chars) {
  return truncateMiddle(text.replace(/\s+/g, " ").trim(), chars);
}
function extractiveSummary(priorSummary, groups, maxTokens = MAX_COMPACTION_OUTPUT_TOKENS) {
  const turns = groups.flatMap((group) => group.turns);
  const asks = turns.filter((turn) => turn.role === "user" && !turn.synthetic && turn.content.trim());
  const answers = turns.filter((turn) => turn.role === "assistant" && turn.content.trim());
  const files = /* @__PURE__ */ new Map();
  const commands = [];
  const failures = [];
  const names = /* @__PURE__ */ new Map();
  for (const turn of turns) {
    for (const call of turn.toolCalls ?? []) {
      names.set(call.id, call.name);
      let args;
      try {
        args = JSON.parse(call.arguments);
      } catch {
        continue;
      }
      if (!args || typeof args !== "object") continue;
      const record = args;
      for (const key of PATH_ARG_KEYS) {
        const value = record[key];
        if (typeof value === "string" && value.trim() && value.length <= 400) {
          if (!files.has(value)) files.set(value, /* @__PURE__ */ new Set());
          files.get(value).add(call.name);
        }
      }
      for (const key of ["command", "cmd"]) {
        const value = record[key];
        if (typeof value === "string" && value.trim()) commands.push(oneLine(value, 160));
      }
    }
    if (turn.role === "tool" && turn.toolCallId && /^\s*\{\s*"error"/.test(turn.content)) {
      failures.push(`${names.get(turn.toolCallId) ?? "tool"}: ${oneLine(turn.content, 160)}`);
    }
  }
  const parts = [];
  if (asks.length) {
    const picked = asks.length > EXTRACT_ITEMS ? [asks[0], ...asks.slice(-(EXTRACT_ITEMS - 1))] : asks;
    parts.push(`Goals and requests:
${picked.map((turn) => `- ${oneLine(turn.content, EXTRACT_TEXT_CHARS)}`).join("\n")}`);
  }
  if (answers.length) {
    parts.push(`Decisions and findings:
${answers.slice(-EXTRACT_ITEMS).map((turn) => `- ${oneLine(turn.content, EXTRACT_TEXT_CHARS)}`).join("\n")}`);
  }
  if (files.size) {
    const listed = [...files].slice(-EXTRACT_FILES).map(([path, tools]) => `- ${path} (${[...tools].join(", ")})`);
    parts.push(`Files touched:
${listed.join("\n")}`);
  }
  if (commands.length) parts.push(`Commands run:
${commands.slice(-EXTRACT_ITEMS).map((command) => `- ${command}`).join("\n")}`);
  if (failures.length) parts.push(`Failed tool calls:
${failures.slice(-EXTRACT_ITEMS).map((line2) => `- ${line2}`).join("\n")}`);
  const last = asks[asks.length - 1];
  if (last) parts.push(`Open task (latest request in this span): ${oneLine(last.content, EXTRACT_TEXT_CHARS * 2)}`);
  const head = `Extractive summary of ${turns.length} earlier turns (the model returned no summary).`;
  const prior = priorSummary?.trim();
  const fixed = prior ? `${head}

Earlier summary:
${truncateMiddle(prior, EXTRACT_PRIOR_CHARS)}` : head;
  const room = maxTokens - estimateTextTokens(fixed) - 1;
  if (!parts.length || room < 8) return clampToTokenBudget(fixed, Math.max(1, maxTokens));
  return `${fixed}

${clampToTokenBudget(truncateMiddle(parts.join("\n\n"), EXTRACT_MAX_CHARS), room)}`;
}
function extractiveBudget(priorSummary, maxTokens) {
  const limit = Math.max(1, Math.min(MAX_COMPACTION_OUTPUT_TOKENS, maxTokens));
  const prior = priorSummary?.trim();
  return prior ? Math.max(limit, estimateTextTokens(prior) + EXTRACT_MIN_NEW_TOKENS) : limit;
}
function* summarizeWithFallback(args, budget) {
  let first;
  try {
    const done = yield* runSummarizationRequest(...args);
    return { summary: done.summary, tokens: done.tokens, usage: done.usage ? [done.usage] : [] };
  } catch (error) {
    if (!(error instanceof SummaryFailure)) throw error;
    first = error;
  }
  if (!first.answered) throw first;
  let tokens = first.tokens;
  const usage = first.usage ? [first.usage] : [];
  const extractive = (failure) => ({
    summary: extractiveSummary(args[3], args[4], extractiveBudget(args[3], args[5])),
    tokens,
    usage,
    failure
  });
  const tokensLeft = budget.tokens === null ? null : budget.tokens - tokens;
  const msLeft = budget.deadline === null ? args[6] : budget.deadline - host.unixNowMs();
  if (tokensLeft !== null && tokensLeft <= 0 || msLeft <= 0) {
    return extractive(`${first.message}; no ${msLeft <= 0 ? "time" : "tokens"} left for a retry`);
  }
  const strictArgs = [...args];
  if (tokensLeft !== null) strictArgs[5] = Math.min(args[5], tokensLeft);
  strictArgs[6] = Math.min(args[6], msLeft);
  strictArgs[9] = { noThinking: first.reasoned };
  try {
    const done = yield* runSummarizationRequest(...strictArgs);
    return { summary: done.summary, tokens: tokens + done.tokens, usage: done.usage ? [...usage, done.usage] : usage };
  } catch (error) {
    if (!(error instanceof SummaryFailure)) throw error;
    tokens += error.tokens;
    if (error.usage) usage.push(error.usage);
    return extractive(error.answered ? error.message : first.message);
  }
}
function elideToolOutput(turn) {
  if (turn.role !== "tool") return { turn, elided: false };
  if (turn.content.startsWith(ELIDED_TOOL_MARKER_PREFIX)) return { turn, elided: false };
  if (turn.content.length <= MIN_ELIDE_TOOL_CHARS) return { turn, elided: false };
  const marker = `${ELIDED_TOOL_MARKER_PREFIX} (${turn.content.length} chars) after compaction failed; re-read if needed]`;
  return { turn: { ...turn, content: marker }, elided: true };
}
function truncateOversizedTailTools(turns, resolved, compaction, promptText, tools, usableWindow) {
  let candidate = [...turns];
  let postFull = estimateFullPromptTokens(promptText, buildWireTurns(candidate, resolved, compaction), tools);
  let truncatedCount = 0;
  if (postFull.total <= usableWindow) {
    return { turns: candidate, postFull, truncatedCount };
  }
  const toolIndices = [];
  for (let i = 0; i < candidate.length; i++) {
    if (candidate[i].role === "tool" && candidate[i].content.length > MIN_ELIDE_TOOL_CHARS) {
      toolIndices.push(i);
    }
  }
  if (!toolIndices.length) {
    return { turns: candidate, postFull, truncatedCount };
  }
  const touched = /* @__PURE__ */ new Set();
  for (let attempt = 0; attempt < 8 && postFull.total > usableWindow; attempt++) {
    const excessTokens = postFull.total - usableWindow;
    const totalToolTokens = toolIndices.reduce((sum, idx) => sum + estimateTextTokens(candidate[idx].content), 0);
    if (totalToolTokens <= 0) break;
    const targetToolTokens = Math.max(toolIndices.length * 40, totalToolTokens - excessTokens - 64);
    const ratio = Math.max(0.05, Math.min(0.85, targetToolTokens / totalToolTokens));
    let changed = false;
    const next = [...candidate];
    for (const idx of toolIndices) {
      const cur = next[idx].content;
      const nextBudget = Math.max(MIN_ELIDE_TOOL_CHARS, Math.floor(cur.length * ratio));
      if (nextBudget < cur.length) {
        next[idx] = { ...next[idx], content: truncateMiddle(cur, nextBudget) };
        touched.add(idx);
        changed = true;
      }
    }
    if (!changed) break;
    candidate = next;
    postFull = estimateFullPromptTokens(promptText, buildWireTurns(candidate, resolved, compaction), tools);
  }
  truncatedCount = touched.size;
  return { turns: candidate, postFull, truncatedCount };
}
function planManualUnknownWindowPartition(groups, resolved) {
  const hasPinnedInitial = resolved.pinInitialUserTurn && groups.length > 0 && groups[0].turns.length === 1 && groups[0].turns[0].role === "user";
  const pinnedInitial = hasPinnedInitial ? groups[0] : null;
  const rest = hasPinnedInitial ? groups.slice(1) : [...groups];
  if (!rest.length) {
    return { pinnedInitial, droppedGroups: [], keptTail: [] };
  }
  const mandatoryStart = findMandatoryTailStart(rest);
  const keepTarget = Math.max(resolved.keepRecentTurns ?? DEFAULT_KEEP_RECENT_TURNS, rest.length - mandatoryStart);
  let keptStart = Math.max(0, rest.length - keepTarget);
  if (keptStart > mandatoryStart) keptStart = mandatoryStart;
  if (keptStart === 0 && mandatoryStart > 0) {
    keptStart = Math.max(1, Math.ceil(mandatoryStart / 2));
  }
  return {
    pinnedInitial,
    droppedGroups: rest.slice(0, keptStart),
    keptTail: rest.slice(keptStart)
  };
}
function mergeCompactInstructions(base, extra) {
  const a = base?.trim();
  const b = extra?.trim();
  if (!a && !b) return void 0;
  if (!b) return a;
  if (!a) return headUnits(b, 4096);
  return headUnits(`${a}
${b}`, 4096);
}
function* applyDeterministicFallbackTrimming(params) {
  const { history, groups, plan, resolved, promptText, tools, densityScale, reason, onHistoryCommit } = params;
  const usableWindow = resolved.usableWindow;
  const hasPinnedInitial = plan.pinnedInitial !== null;
  const rest = hasPinnedInitial ? groups.slice(1) : [...groups];
  const mandatoryStart = findMandatoryTailStart(rest);
  const olderBeforeMandatory = rest.slice(0, mandatoryStart);
  const mandatoryTail = rest.slice(mandatoryStart);
  const nextEpoch = (history.compaction?.epoch ?? 0) + 1;
  const now = host.unixNowMs();
  const baseCompaction = {
    mode: "compact",
    epoch: nextEpoch,
    ...history.compaction?.summary !== void 0 ? { summary: history.compaction.summary } : {},
    compactedTurnCount: history.compaction?.compactedTurnCount ?? 0,
    ...history.compaction?.compactedAt !== void 0 ? { compactedAt: history.compaction.compactedAt } : {},
    ...history.compaction?.evictedTurnCount !== void 0 ? { evictedTurnCount: history.compaction.evictedTurnCount, evictedAt: history.compaction.evictedAt } : {}
  };
  let elidedCount = 0;
  let droppedImagesCount = 0;
  const newlyElidedPerGroup = [];
  const pinnedInitialTurns = plan.pinnedInitial ? plan.pinnedInitial.turns.map((turn) => {
    if (turn.attachments?.length) {
      droppedImagesCount += turn.attachments.length;
      return dropTurnImageParts(turn);
    }
    return turn;
  }) : [];
  const elidedOlderGroups = olderBeforeMandatory.map((group) => {
    let groupElided = 0;
    const turns = group.turns.map((turn) => {
      if (turn.attachments?.length) {
        droppedImagesCount += turn.attachments.length;
        return dropTurnImageParts(turn);
      }
      const res = elideToolOutput(turn);
      if (res.elided) {
        elidedCount++;
        groupElided++;
      }
      return res.turn;
    });
    newlyElidedPerGroup.push(groupElided);
    return { ...group, turns };
  });
  const buildCandidateTurns = (dropBefore) => [
    ...pinnedInitialTurns,
    ...elidedOlderGroups.slice(dropBefore).flatMap((g) => g.turns),
    ...mandatoryTail.flatMap((g) => g.turns)
  ];
  let dropEnd = 0;
  let droppedCount = 0;
  let candidateTurns = buildCandidateTurns(0);
  let postFull = estimateFullPromptTokens(promptText, buildWireTurns(candidateTurns, resolved, baseCompaction), tools);
  const targetTokens = resolved.compactionThresholdTokens !== null ? Math.max(1, Math.floor(resolved.compactionThresholdTokens * 0.85)) : usableWindow;
  const scale = Number.isFinite(densityScale) && densityScale > 1 ? densityScale : 1;
  const exceedsTarget = () => targetTokens !== null && Math.ceil(postFull.total * scale) > targetTokens || usableWindow !== null && postFull.total > usableWindow;
  if (olderBeforeMandatory.length > 0 && (elidedCount + droppedImagesCount === 0 || exceedsTarget())) {
    const initialDrop = Math.min(mandatoryStart, plan.droppedGroups.length);
    if (initialDrop > 0) {
      dropEnd = initialDrop;
      droppedCount = olderBeforeMandatory.slice(0, dropEnd).reduce((acc, g) => acc + g.turns.length, 0);
      candidateTurns = buildCandidateTurns(dropEnd);
      postFull = estimateFullPromptTokens(promptText, buildWireTurns(candidateTurns, resolved, baseCompaction), tools);
    }
    while (dropEnd < mandatoryStart && exceedsTarget()) {
      droppedCount += olderBeforeMandatory[dropEnd].turns.length;
      dropEnd++;
      candidateTurns = buildCandidateTurns(dropEnd);
      postFull = estimateFullPromptTokens(promptText, buildWireTurns(candidateTurns, resolved, baseCompaction), tools);
    }
  }
  const droppedGroups = elidedOlderGroups.slice(0, dropEnd);
  const priorTokens = estimateTextTokens(baseCompaction.summary?.trim() ?? "");
  const spare = targetTokens === null ? MAX_COMPACTION_OUTPUT_TOKENS : targetTokens - postFull.total;
  const summaryTokens = priorTokens + EXTRACT_HEAD_TOKENS + Math.min(MAX_COMPACTION_OUTPUT_TOKENS, Math.max(FALLBACK_SUMMARY_MIN_TOKENS, spare));
  const summarized = (tokens) => droppedCount === 0 ? baseCompaction : {
    ...baseCompaction,
    summary: extractiveSummary(baseCompaction.summary, droppedGroups, tokens),
    compactedTurnCount: (baseCompaction.compactedTurnCount ?? 0) + droppedCount,
    compactedAt: now
  };
  let nextCompaction = summarized(summaryTokens);
  let truncatedTailTools = 0;
  if (usableWindow !== null) {
    const tailTrim = truncateOversizedTailTools(candidateTurns, resolved, nextCompaction, promptText, tools, usableWindow);
    candidateTurns = tailTrim.turns;
    postFull = tailTrim.postFull;
    truncatedTailTools = tailTrim.truncatedCount;
    let tokens = summaryTokens;
    for (let attempt = 0; attempt < 4 && droppedCount > 0 && postFull.total > usableWindow && tokens > EXTRACT_HEAD_TOKENS; attempt++) {
      tokens = Math.max(EXTRACT_HEAD_TOKENS, tokens - (postFull.total - usableWindow) - 8);
      nextCompaction = summarized(tokens);
      postFull = estimateFullPromptTokens(promptText, buildWireTurns(candidateTurns, resolved, nextCompaction), tools);
    }
    if (postFull.total > usableWindow) {
      throw new ContextWindowError(
        `context window exceeded after fallback trimming (~${postFull.total} > ${usableWindow})`
      );
    }
  }
  const nextWireTurns = buildWireTurns(candidateTurns, resolved, nextCompaction);
  const finalFull = estimateFullPromptTokens(promptText, nextWireTurns, tools);
  const keptElidedCount = newlyElidedPerGroup.slice(dropEnd).reduce((sum, n) => sum + n, 0);
  const actions = [];
  if (keptElidedCount > 0) {
    actions.push(`elided ${keptElidedCount} older tool ${keptElidedCount === 1 ? "output" : "outputs"}`);
  }
  if (droppedCount > 0) {
    actions.push(`folded ${droppedCount} older ${droppedCount === 1 ? "turn" : "turns"} into an extractive summary`);
  }
  if (truncatedTailTools > 0) {
    actions.push(
      `shortened ${truncatedTailTools} oversized recent tool ${truncatedTailTools === 1 ? "output" : "outputs"}`
    );
  }
  const actionSummary = actions.length ? actions.join(" and ") : "trimmed older context";
  const nextHistory = {
    ...history,
    turns: candidateTurns,
    compaction: nextCompaction,
    occupancy: {
      usedTokens: finalFull.total,
      windowTokens: resolved.contextWindow,
      compactionThresholdTokens: resolved.compactionThresholdTokens,
      mode: "compact",
      updatedAt: now,
      atTurnCount: candidateTurns.length,
      compactionEpoch: nextEpoch,
      measured: false,
      systemPromptTokens: finalFull.systemPromptTokens
    },
    events: [...history.events ?? []]
  };
  const warningEvent = allocateEvent(nextHistory, {
    content: `Context compaction failed (${reason}); ${actionSummary} to stay within the context window and continue.`,
    systemSubtype: "warning"
  });
  yield* save(nextHistory);
  onHistoryCommit?.(nextHistory, [warningEvent]);
  return {
    history: nextHistory,
    wireTurns: nextWireTurns,
    estimatedPromptTokens: finalFull.total,
    systemPromptTokens: finalFull.systemPromptTokens,
    droppedCount,
    elidedCount: keptElidedCount
  };
}
function* runCompactModeStep(params) {
  const {
    endpoint,
    key,
    deadline,
    round,
    completedUsageLimit,
    unlimitedBudgets,
    resolved,
    groups,
    baseOverheadTokens,
    promptText,
    tools,
    manual,
    extraInstructions,
    onHistoryCommit,
    onTokensSpent
  } = params;
  let history = params.history;
  let wireTurns = params.wireTurns;
  let estimate = params.estimate;
  let tokensUsed = params.tokensUsed;
  const plan = resolved.usableWindow !== null ? planCompactionPartition(groups, resolved, baseOverheadTokens, estimate.densityScale) : planManualUnknownWindowPartition(groups, resolved);
  if (plan.droppedGroups.length > 0) {
    const remainingTokens = unlimitedBudgets ? resolved.reserveOutputTokens : history.profile.budgets.tokens - tokensUsed;
    if (!unlimitedBudgets && remainingTokens <= 0) {
      throw new CompactionError("token budget exhausted before compaction");
    }
    const remainingMs = unlimitedBudgets ? history.profile.budgets.deadlineMs : deadline - host.unixNowMs();
    if (!unlimitedBudgets && remainingMs <= 0) {
      throw new CompactionError("deadline budget exhausted before compaction");
    }
    let summarized = null;
    let compactionFailureReason = null;
    try {
      summarized = yield* summarizeWithFallback(
        [
          endpoint,
          history.profile,
          key,
          history.compaction?.summary,
          plan.droppedGroups,
          Math.min(remainingTokens, resolved.reserveOutputTokens),
          remainingMs,
          resolved.contextWindow,
          mergeCompactInstructions(resolved.compactInstructions, extraInstructions)
        ],
        unlimitedBudgets ? { tokens: null, deadline: null } : { tokens: remainingTokens, deadline }
      );
    } catch (error) {
      compactionFailureReason = error instanceof CompactionError ? error.message : `compaction failed: ${error instanceof Error ? error.message : String(error)}`;
    }
    if (compactionFailureReason !== null || summarized === null) {
      const trimmed = yield* applyDeterministicFallbackTrimming({
        history,
        groups,
        plan,
        resolved,
        promptText,
        tools,
        densityScale: estimate.densityScale,
        reason: compactionFailureReason ?? "compaction failed",
        onHistoryCommit
      });
      return {
        history: trimmed.history,
        wireTurns: trimmed.wireTurns,
        estimate: {
          estimatedPromptTokens: trimmed.estimatedPromptTokens,
          systemPromptTokens: trimmed.systemPromptTokens,
          deltaTokens: 0,
          densityScale: 1
        },
        tokensUsed,
        compacted: true,
        fallbackTrimmed: true,
        compactedTurnCount: 0,
        droppedTurnCount: trimmed.droppedCount
      };
    }
    tokensUsed += summarized.tokens;
    onTokensSpent?.(summarized.tokens);
    const updatedUsage = [...history.usage ?? []];
    const usageId = `${history.run}:${round}:compact:${(history.compaction?.epoch ?? 0) + 1}`;
    summarized.usage.forEach((tokens, attempt) => {
      updatedUsage.push({
        response_id: attempt ? `${usageId}:${attempt + 1}` : usageId,
        timestamp: Math.floor(host.unixNowMs() / 1e3),
        model: history.profile.model,
        tokens
      });
    });
    const boundedUsage = updatedUsage.slice(-completedUsageLimit);
    if (!unlimitedBudgets && tokensUsed > history.profile.budgets.tokens) {
      if (summarized.usage.length) {
        const withUsage = { ...history, usage: boundedUsage };
        yield* save(withUsage);
        onHistoryCommit?.(withUsage, []);
      }
      throw new CompactionError("token budget exhausted during compaction");
    }
    const compactedCount = plan.droppedGroups.reduce((acc, g) => acc + g.turns.length, 0);
    const restAll = plan.pinnedInitial ? groups.slice(1) : [...groups];
    const mandatoryStartInRest = findMandatoryTailStart(restAll);
    const mandatoryCount = restAll.length - mandatoryStartInRest;
    const keptOlderCount = Math.max(0, plan.keptTail.length - mandatoryCount);
    let nextTurns = [
      ...plan.pinnedInitial ? plan.pinnedInitial.turns.map(dropTurnImageParts) : [],
      ...plan.keptTail.slice(0, keptOlderCount).flatMap((g) => g.turns.map(dropTurnImageParts)),
      ...plan.keptTail.slice(keptOlderCount).flatMap((g) => g.turns)
    ];
    const nextEpoch = (history.compaction?.epoch ?? 0) + 1;
    const now = host.unixNowMs();
    const nextCompaction = {
      mode: "compact",
      epoch: nextEpoch,
      summary: summarized.summary,
      compactedTurnCount: (history.compaction?.compactedTurnCount ?? 0) + compactedCount,
      compactedAt: now,
      ...history.compaction?.evictedTurnCount !== void 0 ? { evictedTurnCount: history.compaction.evictedTurnCount, evictedAt: history.compaction.evictedAt } : {}
    };
    let nextWireTurns = buildWireTurns(nextTurns, resolved, nextCompaction);
    let postFull = estimateFullPromptTokens(promptText, nextWireTurns, tools);
    let shortenedTailTools = 0;
    if (resolved.usableWindow !== null && postFull.total > resolved.usableWindow) {
      const tailTrim = truncateOversizedTailTools(
        nextTurns,
        resolved,
        nextCompaction,
        promptText,
        tools,
        resolved.usableWindow
      );
      if (tailTrim.truncatedCount > 0 && tailTrim.postFull.total <= resolved.usableWindow) {
        nextTurns = tailTrim.turns;
        nextWireTurns = buildWireTurns(nextTurns, resolved, nextCompaction);
        postFull = estimateFullPromptTokens(promptText, nextWireTurns, tools);
        shortenedTailTools = tailTrim.truncatedCount;
      }
    }
    if (resolved.usableWindow !== null && postFull.total > resolved.usableWindow) {
      if (summarized.usage.length) {
        const withUsage = { ...history, usage: boundedUsage };
        yield* save(withUsage);
        onHistoryCommit?.(withUsage, []);
      }
      throw new ContextWindowError(
        `context window exceeded after compaction (~${postFull.total} > ${resolved.usableWindow})`
      );
    }
    const nextHistory = {
      ...history,
      turns: nextTurns,
      compaction: nextCompaction,
      occupancy: {
        usedTokens: postFull.total,
        windowTokens: resolved.contextWindow,
        compactionThresholdTokens: resolved.compactionThresholdTokens,
        mode: "compact",
        updatedAt: now,
        atTurnCount: nextTurns.length,
        compactionEpoch: nextEpoch,
        measured: false,
        systemPromptTokens: postFull.systemPromptTokens
      },
      ...boundedUsage.length ? { usage: boundedUsage } : {},
      events: [...history.events ?? []]
    };
    const dividerEvent = allocateEvent(nextHistory, {
      content: `Context compacted (${compactedCount} turns summarized)`,
      systemSubtype: "contextCompaction",
      timelineMarker: { kind: "context_compaction" }
    });
    const summaryEvent = allocateEvent(nextHistory, {
      content: summarized.summary,
      systemSubtype: "compact_summary"
    });
    const committedEvents = [dividerEvent, summaryEvent];
    if (summarized.failure) {
      committedEvents.push(
        allocateEvent(nextHistory, {
          content: `The model returned no usable compaction summary (${summarized.failure}), even on a stricter retry; ${compactedCount} older turns were compacted into an extractive summary (goals, decisions, files, open tasks).`,
          systemSubtype: "warning"
        })
      );
    }
    if (shortenedTailTools > 0) {
      committedEvents.push(
        allocateEvent(nextHistory, {
          content: `Shortened ${shortenedTailTools} oversized recent tool ${shortenedTailTools === 1 ? "output" : "outputs"} after compaction to fit within the context window.`,
          systemSubtype: "warning"
        })
      );
    }
    yield* save(nextHistory);
    onHistoryCommit?.(nextHistory, committedEvents);
    return {
      history: nextHistory,
      wireTurns: nextWireTurns,
      estimate: {
        estimatedPromptTokens: postFull.total,
        systemPromptTokens: postFull.systemPromptTokens,
        deltaTokens: 0,
        densityScale: 1
      },
      tokensUsed,
      compacted: true,
      fallbackTrimmed: false,
      compactedTurnCount: compactedCount,
      droppedTurnCount: 0
    };
  }
  if (resolved.usableWindow !== null && estimate.estimatedPromptTokens > resolved.usableWindow) {
    const full = estimateFullPromptTokens(promptText, wireTurns, tools);
    if (full.total > resolved.usableWindow) {
      const tailTrim = truncateOversizedTailTools(
        history.turns,
        resolved,
        history.compaction,
        promptText,
        tools,
        resolved.usableWindow
      );
      if (tailTrim.truncatedCount > 0 && tailTrim.postFull.total <= resolved.usableWindow) {
        const nextEpoch = (history.compaction?.epoch ?? 0) + 1;
        const now = host.unixNowMs();
        const nextCompaction = {
          mode: "compact",
          epoch: nextEpoch,
          ...history.compaction?.summary !== void 0 ? { summary: history.compaction.summary } : {},
          compactedTurnCount: history.compaction?.compactedTurnCount ?? 0,
          ...history.compaction?.compactedAt !== void 0 ? { compactedAt: history.compaction.compactedAt } : {},
          ...history.compaction?.evictedTurnCount !== void 0 ? { evictedTurnCount: history.compaction.evictedTurnCount, evictedAt: history.compaction.evictedAt } : {}
        };
        const nextWireTurns = buildWireTurns(tailTrim.turns, resolved, nextCompaction);
        const nextFull = estimateFullPromptTokens(promptText, nextWireTurns, tools);
        const nextHistory = {
          ...history,
          turns: tailTrim.turns,
          compaction: nextCompaction,
          occupancy: {
            usedTokens: nextFull.total,
            windowTokens: resolved.contextWindow,
            compactionThresholdTokens: resolved.compactionThresholdTokens,
            mode: "compact",
            updatedAt: now,
            atTurnCount: tailTrim.turns.length,
            compactionEpoch: nextEpoch,
            measured: false,
            systemPromptTokens: nextFull.systemPromptTokens
          },
          events: [...history.events ?? []]
        };
        const warningEvent = allocateEvent(nextHistory, {
          content: `Recent tool outputs exceeded the context window; shortened ${tailTrim.truncatedCount} oversized tool ${tailTrim.truncatedCount === 1 ? "output" : "outputs"} to stay within the window and continue.`,
          systemSubtype: "warning"
        });
        yield* save(nextHistory);
        onHistoryCommit?.(nextHistory, [warningEvent]);
        return {
          history: nextHistory,
          wireTurns: nextWireTurns,
          estimate: {
            estimatedPromptTokens: nextFull.total,
            systemPromptTokens: nextFull.systemPromptTokens,
            deltaTokens: 0,
            densityScale: 1
          },
          tokensUsed,
          compacted: true,
          fallbackTrimmed: true,
          compactedTurnCount: 0,
          droppedTurnCount: 0
        };
      }
      throw new ContextWindowError(
        `context window exceeded with no older completed turns to compact (~${full.total} > ${resolved.usableWindow})`
      );
    }
    estimate = {
      estimatedPromptTokens: full.total,
      systemPromptTokens: full.systemPromptTokens,
      deltaTokens: 0,
      densityScale: 1
    };
  }
  return {
    history,
    wireTurns,
    estimate,
    tokensUsed,
    compacted: false,
    fallbackTrimmed: false,
    compactedTurnCount: 0,
    droppedTurnCount: 0,
    ...manual ? { reason: "nothing older to compact" } : {}
  };
}
function* compactContextNow(input) {
  const { endpoint, key, deadline, round, completedUsageLimit, unlimitedBudgets, instructions } = input;
  const history = input.history;
  const resolved = resolveContextSettings(history.profile, endpoint, input.contextWindow);
  assertContextConfiguration(resolved);
  const rootWritable = yield* ioValue({ op: "projectWriteAllowed", root: history.profile.root });
  const offeredNames = offeredTools(history.profile, rootWritable);
  const tools = openAiTools(offeredNames, history.profile);
  const prompt = composedPrompt(history.profile, offeredNames);
  const baseOverheadTokens = 8 + estimateTextTokens(prompt.text) + estimateToolsTokens(tools) + (resolved.pinnedState ? estimateTurnTokens({ role: "user", content: `[Pinned session state]
${resolved.pinnedState}` }) : 0);
  const wireTurns = buildWireTurns(history.turns, resolved, history.compaction);
  const estimate = estimateRequestPromptTokens(prompt.text, wireTurns, tools, history);
  const groups = groupAtomicTurns(history.turns);
  if (groups.some((g) => g.hasUnresolvedToolCalls)) {
    throw new CompactionError("cannot compact while tool calls are unresolved");
  }
  if (!history.turns.length) {
    return {
      compacted: false,
      fallbackTrimmed: false,
      usedTokens: estimate.estimatedPromptTokens,
      windowTokens: resolved.contextWindow,
      compactedTurnCount: 0,
      droppedTurnCount: 0,
      reason: "nothing older to compact"
    };
  }
  if (resolved.mode === "limited") {
    const plan = planLimitedWindow(groups, resolved, baseOverheadTokens);
    const hasPinnedInitial = plan.pinnedInitial !== null;
    const rest = hasPinnedInitial ? groups.slice(1) : [...groups];
    const mandatoryStart = findMandatoryTailStart(rest);
    const droppedGroups = plan.droppedGroups.length > 0 ? plan.droppedGroups : mandatoryStart > 0 ? rest.slice(0, Math.max(1, Math.ceil(mandatoryStart / 2))) : [];
    if (!droppedGroups.length) {
      return {
        compacted: false,
        fallbackTrimmed: false,
        usedTokens: estimate.estimatedPromptTokens,
        windowTokens: resolved.contextWindow,
        compactedTurnCount: 0,
        droppedTurnCount: 0,
        reason: "nothing older to compact"
      };
    }
    const keptTail = rest.slice(droppedGroups.length);
    const evictedCount = droppedGroups.reduce((acc, g) => acc + g.turns.length, 0);
    const nextTurns = [
      ...plan.pinnedInitial ? plan.pinnedInitial.turns.map(dropTurnImageParts) : [],
      ...keptTail.flatMap((g) => g.turns)
    ];
    const nextEpoch = (history.compaction?.epoch ?? 0) + 1;
    const now = host.unixNowMs();
    const nextCompaction = {
      mode: "limited",
      epoch: nextEpoch,
      compactedTurnCount: history.compaction?.compactedTurnCount ?? 0,
      evictedTurnCount: (history.compaction?.evictedTurnCount ?? 0) + evictedCount,
      evictedAt: now
    };
    const nextWireTurns = buildWireTurns(nextTurns, resolved, nextCompaction);
    const postFull = estimateFullPromptTokens(prompt.text, nextWireTurns, tools);
    if (resolved.usableWindow !== null && postFull.total > resolved.usableWindow) {
      throw new ContextWindowError(
        `context window exceeded after eviction (~${postFull.total} > ${resolved.usableWindow})`
      );
    }
    const nextHistory = {
      ...history,
      turns: nextTurns,
      compaction: nextCompaction,
      occupancy: {
        usedTokens: postFull.total,
        windowTokens: resolved.contextWindow,
        compactionThresholdTokens: null,
        mode: "limited",
        updatedAt: now,
        atTurnCount: nextTurns.length,
        compactionEpoch: nextEpoch,
        measured: false,
        systemPromptTokens: postFull.systemPromptTokens
      },
      events: [...history.events ?? []]
    };
    const event = allocateEvent(nextHistory, {
      content: `Context trimmed (${evictedCount} older turns evicted without summarization)`,
      systemSubtype: "context_epoch_boundary"
    });
    yield* save(nextHistory);
    input.onHistoryCommit?.(nextHistory, [event]);
    return {
      compacted: true,
      fallbackTrimmed: true,
      usedTokens: postFull.total,
      windowTokens: resolved.contextWindow,
      compactedTurnCount: 0,
      droppedTurnCount: evictedCount
    };
  }
  const out = yield* runCompactModeStep({
    history,
    endpoint,
    key,
    deadline,
    tokensUsed: input.tokensUsed,
    round,
    completedUsageLimit,
    unlimitedBudgets,
    resolved,
    groups,
    baseOverheadTokens,
    promptText: prompt.text,
    tools,
    wireTurns,
    estimate,
    manual: true,
    extraInstructions: instructions,
    onHistoryCommit: input.onHistoryCommit,
    onTokensSpent: input.onTokensSpent
  });
  return {
    compacted: out.compacted,
    fallbackTrimmed: out.fallbackTrimmed,
    usedTokens: out.estimate.estimatedPromptTokens,
    windowTokens: resolved.contextWindow,
    compactedTurnCount: out.compactedTurnCount,
    droppedTurnCount: out.droppedTurnCount,
    ...out.reason ? { reason: out.reason } : {}
  };
}
function* prepareContextForRequest(input) {
  const { endpoint, key, deadline, round, completedUsageLimit } = input;
  let history = input.history;
  let tokensUsed = input.tokensUsed;
  const resolved = resolveContextSettings(history.profile, endpoint, input.contextWindow);
  assertContextConfiguration(resolved);
  const rootWritable = yield* ioValue({ op: "projectWriteAllowed", root: history.profile.root });
  const offeredNames = offeredTools(history.profile, rootWritable);
  const tools = openAiTools(offeredNames, history.profile);
  const prompt = composedPrompt(history.profile, offeredNames);
  const layerSummary = prompt.layers.map((layer) => `${layer.name}:${layer.bytes}B/${layer.chars}c`).join(",");
  const baseOverheadTokens = 8 + estimateTextTokens(prompt.text) + estimateToolsTokens(tools) + (resolved.pinnedState ? estimateTurnTokens({ role: "user", content: `[Pinned session state]
${resolved.pinnedState}` }) : 0);
  let wireTurns = buildWireTurns(history.turns, resolved, history.compaction);
  let estimate = estimateRequestPromptTokens(prompt.text, wireTurns, tools, history);
  const groups = groupAtomicTurns(history.turns);
  if (resolved.mode === "limited") {
    const plan = planLimitedWindow(groups, resolved, baseOverheadTokens);
    if (plan.droppedGroups.length > 0) {
      const evictedCount = plan.droppedGroups.reduce((acc, g) => acc + g.turns.length, 0);
      const nextTurns = [
        ...plan.pinnedInitial ? plan.pinnedInitial.turns.map(dropTurnImageParts) : [],
        ...plan.keptTail.flatMap((g) => g.turns)
      ];
      const nextEpoch = (history.compaction?.epoch ?? 0) + 1;
      const now = host.unixNowMs();
      const nextCompaction = {
        mode: "limited",
        epoch: nextEpoch,
        compactedTurnCount: history.compaction?.compactedTurnCount ?? 0,
        evictedTurnCount: (history.compaction?.evictedTurnCount ?? 0) + evictedCount,
        evictedAt: now
      };
      const nextWireTurns = buildWireTurns(nextTurns, resolved, nextCompaction);
      const postFull = estimateFullPromptTokens(prompt.text, nextWireTurns, tools);
      if (postFull.total > resolved.usableWindow) {
        throw new ContextWindowError(
          `context window exceeded after eviction (~${postFull.total} > ${resolved.usableWindow})`
        );
      }
      const nextHistory = {
        ...history,
        turns: nextTurns,
        compaction: nextCompaction,
        occupancy: {
          usedTokens: postFull.total,
          windowTokens: resolved.contextWindow,
          compactionThresholdTokens: null,
          mode: "limited",
          updatedAt: now,
          atTurnCount: nextTurns.length,
          compactionEpoch: nextEpoch,
          measured: false,
          systemPromptTokens: postFull.systemPromptTokens
        },
        events: [...history.events ?? []]
      };
      const event = allocateEvent(nextHistory, {
        content: `Context window limit reached (${evictedCount} older turns evicted without summarization)`,
        systemSubtype: "context_epoch_boundary"
      });
      yield* save(nextHistory);
      history = nextHistory;
      input.onHistoryCommit?.(nextHistory, [event]);
      wireTurns = nextWireTurns;
      estimate = {
        estimatedPromptTokens: postFull.total,
        systemPromptTokens: postFull.systemPromptTokens,
        deltaTokens: 0,
        densityScale: 1
      };
    } else if (estimate.estimatedPromptTokens > resolved.usableWindow) {
      const full = estimateFullPromptTokens(prompt.text, wireTurns, tools);
      if (full.total > resolved.usableWindow) {
        throw new ContextWindowError(
          `context window exceeded: active prompt requires ~${full.total} tokens, exceeding usable window ${resolved.usableWindow}`
        );
      }
      estimate = {
        estimatedPromptTokens: full.total,
        systemPromptTokens: full.systemPromptTokens,
        deltaTokens: 0,
        densityScale: 1
      };
    }
  } else if (!groups.some((g) => g.hasUnresolvedToolCalls) && (Boolean(input.forceCompact) || resolved.contextWindow !== null && resolved.compactionThresholdTokens !== null && (estimate.estimatedPromptTokens >= resolved.compactionThresholdTokens || estimate.estimatedPromptTokens + resolved.reserveOutputTokens > resolved.contextWindow))) {
    const out = yield* runCompactModeStep({
      history,
      endpoint,
      key,
      deadline,
      tokensUsed,
      round,
      completedUsageLimit,
      unlimitedBudgets: input.unlimitedBudgets,
      resolved,
      groups,
      baseOverheadTokens,
      promptText: prompt.text,
      tools,
      wireTurns,
      estimate,
      manual: Boolean(input.forceCompact),
      extraInstructions: input.forceCompact?.instructions,
      onHistoryCommit: input.onHistoryCommit,
      onTokensSpent: input.onTokensSpent
    });
    history = out.history;
    wireTurns = out.wireTurns;
    estimate = out.estimate;
    tokensUsed = out.tokensUsed;
  }
  const remainingRunBudget = input.unlimitedBudgets ? Number.MAX_SAFE_INTEGER : history.profile.budgets.tokens - tokensUsed;
  if (!input.unlimitedBudgets && remainingRunBudget <= 0) {
    throw new Error("token budget exhausted");
  }
  const desiredOutputTokens = resolveMaxOutputTokens(history.profile, endpoint);
  const remainingContext = resolved.contextWindow !== null ? Math.max(1, resolved.contextWindow - estimate.estimatedPromptTokens) : Number.MAX_SAFE_INTEGER;
  const maxOutputTokens = Math.max(1, Math.min(remainingRunBudget, remainingContext, desiredOutputTokens));
  return {
    resolved,
    offeredNames,
    tools,
    systemPrompt: prompt.text,
    systemPromptTokens: estimate.systemPromptTokens,
    wireTurns,
    estimatedPromptTokens: estimate.estimatedPromptTokens,
    maxOutputTokens,
    layerSummary
  };
}

// rotterdom/src/adapters.ts
function* endpointKey(endpoint) {
  return yield* resolveEndpointKey(endpoint);
}
function buildPreparedRequest(endpoint, profile, key, prepared, stream = false, sessionId, resolveImageUrl) {
  const adapter = assertChatCapableEndpoint(endpoint, profile.model);
  assertModelChatCapable(endpoint, profile.model);
  host.log(
    "debug",
    `[rotterdom.request] tools=${prepared.tools.length} tab_list=${Number(prepared.offeredNames.includes("tab_list"))}`
  );
  host.log("debug", `[rotterdom.prompt] layers=${prepared.layerSummary}`);
  return adapter.buildChatRequest({
    endpoint,
    model: profile.model,
    systemPrompt: prepared.systemPrompt,
    turns: prepared.wireTurns,
    tools: prepared.tools,
    maxTokens: prepared.maxOutputTokens,
    timeoutMs: profile.budgets.deadlineMs,
    stream,
    params: profile.params,
    key,
    ...sessionId ? { sessionId } : {},
    ...resolveImageUrl ? { resolveImageUrl } : {}
  });
}
function* request(endpoint, profile, turns, key, remainingTokens, enableTools = true, stream = false) {
  const adapter = assertChatCapableEndpoint(endpoint, profile.model);
  assertModelChatCapable(endpoint, profile.model);
  const names = enableTools ? offeredTools(profile, yield* ioValue({ op: "projectWriteAllowed", root: profile.root })) : [];
  const tools = openAiTools(names, profile);
  host.log("debug", `[rotterdom.request] tools=${tools.length} tab_list=${Number(names.includes("tab_list"))}`);
  const prompt = composedPrompt(profile, names);
  host.log(
    "debug",
    `[rotterdom.prompt] layers=${prompt.layers.map((layer) => `${layer.name}:${layer.bytes}B/${layer.chars}c`).join(",")}`
  );
  return adapter.buildChatRequest({
    endpoint,
    model: profile.model,
    systemPrompt: prompt.text,
    turns,
    tools,
    maxTokens: Math.max(1, Math.min(resolveMaxOutputTokens(profile, endpoint), remainingTokens)),
    timeoutMs: profile.budgets.deadlineMs,
    stream,
    params: profile.params,
    key
  });
}
function response(raw, scope) {
  return openaiChatAdapter.parseChatResponse(raw, scope);
}
function truncatedResponse(raw) {
  return parseTruncatedChatResponse(raw);
}

// rotterdom/src/loop.ts
var COMPLETED_USAGE_LIMIT = 1024;
var MAX_CONSECUTIVE_TRUNCATIONS = 3;
var TRUNCATED_TEXT_CONTINUE_PROMPT = "continue exactly where you stopped";
var TRANSIENT_RETRY_DELAYS_MS = [5e3, 15e3, 3e4, 6e4];
function transientModelFailure(classification, hostError) {
  switch (classification) {
    case "transport_failed":
      if (hostError && /refused/i.test(hostError)) return "connection refused";
      if (hostError && /reset/i.test(hostError)) return "connection reset";
      if (hostError && /timed? ?out/i.test(hostError)) return "timed out";
      return "no connection";
    case "body_read_failed":
      return "connection lost mid-response";
    case "invalid_sse":
      return "invalid event stream";
    case "incomplete_response":
      return "incomplete response";
    case "http_status_unavailable":
      return "no response status";
  }
  const http = /^http_(\d+)$/.exec(classification);
  const status = http ? Number(http[1]) : 0;
  return status === 429 || status >= 500 && status <= 599 ? `HTTP ${status}` : null;
}
function modelServerFailureText(baseUrl, model, cause) {
  const origin = /^[a-z][a-z0-9+.-]*:\/\/[^/?#]*/i.exec(baseUrl)?.[0] ?? baseUrl;
  const what = /^(?:connection|no connection|timed out)/.test(cause) ? "Model server unreachable" : "Model server failed";
  return `${what} (${origin}, ${model}): ${cause}`;
}
function truncatedToolErrorText(limitTokens) {
  return `your tool call was cut off at the output limit (${limitTokens} tokens); nothing was executed; split the content into smaller calls (for example write a skeleton, then edit_file section by section)`;
}
function truncatedReasoningRetryPrompt(limitTokens) {
  return `Your previous response hit the output token limit (${limitTokens} tokens) before producing visible output or a tool call. Keep reasoning brief and emit your answer or next small tool call directly.`;
}
function effectiveOutputLimit(requestedMaxTokens, usage) {
  return usage?.output && usage.output > 0 ? Math.min(requestedMaxTokens, usage.output) : requestedMaxTokens;
}
function collectKnownCallIds(history) {
  const known = new Set(Object.keys(history.ledger));
  for (const fp of history.callFingerprints ?? []) known.add(fp.id);
  for (const turn of history.turns) {
    for (const call of turn.toolCalls ?? []) known.add(call.id);
    if (turn.toolCallId) known.add(turn.toolCallId);
  }
  return known;
}
function buildSyntheticTruncatedCalls(calls, scope, existingIds) {
  const used = new Set(existingIds);
  const out = [];
  for (const slot of calls) {
    if (!isValidToolName(slot.name)) continue;
    let id = slot.id && isValidToolCallId(slot.id) && !used.has(slot.id) ? slot.id : `call_${scope}_${slot.index}`;
    let suffix = 1;
    while (used.has(id)) {
      id = `call_${scope}_${slot.index}_${suffix++}`;
    }
    used.add(id);
    out.push({
      slotIndex: slot.index,
      call: { id, name: slot.name, arguments: "{}" }
    });
  }
  return out;
}
function syncOccupancyContextWindow(history, resolved) {
  if (!history.occupancy) return;
  history.occupancy = {
    ...history.occupancy,
    windowTokens: resolved.contextWindow,
    compactionThresholdTokens: resolved.compactionThresholdTokens,
    mode: resolved.mode
  };
}
function* refreshSessionContextWindow(state) {
  const now = host.unixNowMs();
  const profile = state.history.profile;
  const endpoint = state.endpoint;
  const allEndpoints = state.allEndpoints;
  const lastResolvedAt = state.contextResolvedAtMs;
  const ttlExpired = lastResolvedAt === void 0 || now - lastResolvedAt < 0 || now - lastResolvedAt >= CATALOG_CACHE_TTL_MS;
  if (!ttlExpired) {
    const cached = cachedDiscoveredContextWindow(endpoint, profile.model, allEndpoints);
    if (cached !== void 0) {
      const nextWindow2 = resolveContextWindow(profile, endpoint, cached);
      if (nextWindow2 !== state.contextWindow || state.history.occupancy && state.history.occupancy.windowTokens !== nextWindow2) {
        const nextResolved2 = resolveContextSettings(profile, endpoint, cached);
        assertContextConfiguration(nextResolved2);
        state.contextWindow = nextWindow2;
        syncOccupancyContextWindow(state.history, nextResolved2);
      }
    }
    return;
  }
  const nextWindow = yield* resolveEffectiveContextWindow(profile, endpoint, allEndpoints);
  const nextResolved = resolveContextSettings(profile, endpoint, nextWindow);
  assertContextConfiguration(nextResolved);
  state.contextWindow = nextWindow;
  state.contextResolvedAtMs = host.unixNowMs();
  syncOccupancyContextWindow(state.history, nextResolved);
}
function attachStatusLine(state, completedRound) {
  const history = state.history;
  if (history.profile.statusLine === false) return;
  const last = history.turns[history.turns.length - 1];
  if (!last || last.role !== "tool" || last.meter !== void 0) return;
  const lastUsage = history.usage?.[history.usage.length - 1];
  const usage = lastUsage && lastUsage.response_id === `${history.run}:${completedRound}` ? lastUsage.tokens : void 0;
  let windowTokens = null;
  try {
    windowTokens = resolveContextSettings(history.profile, state.endpoint, state.contextWindow).contextWindow;
  } catch {
    windowTokens = null;
  }
  const startedAt = state.deadline - history.profile.budgets.deadlineMs;
  const elapsed = host.unixNowMs() - startedAt;
  const meter = formatStatusLine(
    statusLineParts(completedRound, usage, windowTokens, Number.isFinite(elapsed) && elapsed >= 0 ? elapsed : void 0)
  );
  history.turns[history.turns.length - 1] = { ...last, meter };
}
function* prepareModelRequest(state, stream) {
  if (host.unixNowMs() >= state.deadline) throw new Error("deadline budget exhausted");
  const completedRound = state.rounds;
  if (!state.unlimitedBudgets) {
    if (++state.rounds > state.history.profile.budgets.turns) throw new Error("turn budget exhausted");
    if (state.history.profile.budgets.tokens - state.tokens <= 0) throw new Error("token budget exhausted");
  } else {
    state.rounds++;
  }
  assertChatCapableEndpoint(state.endpoint, state.history.profile.model);
  assertModelChatCapable(state.endpoint, state.history.profile.model);
  yield* refreshSessionContextWindow(state);
  attachStatusLine(state, completedRound);
  const forceCompact = state.forceCompact;
  state.forceCompact = void 0;
  const key = yield* endpointKey(state.endpoint);
  const prepared = yield* prepareContextForRequest({
    history: state.history,
    endpoint: state.endpoint,
    key,
    contextWindow: state.contextWindow,
    deadline: state.deadline,
    tokensUsed: state.tokens,
    round: state.rounds,
    completedUsageLimit: COMPLETED_USAGE_LIMIT,
    unlimitedBudgets: state.unlimitedBudgets,
    ...forceCompact ? { forceCompact } : {},
    onHistoryCommit: (next, events) => {
      state.history = next;
      state.onHistoryCommit?.(next, events);
    },
    onTokensSpent: (spent) => {
      state.tokens += spent;
    }
  });
  state.lastSystemPromptTokens = prepared.systemPromptTokens;
  if (!state.unlimitedBudgets && state.history.profile.budgets.tokens - state.tokens <= 0) {
    throw new Error("token budget exhausted");
  }
  const hasImageAttachments = prepared.wireTurns.some((t) => t.role === "user" && Boolean(t.attachments?.length));
  let resolveImageUrl;
  if (hasImageAttachments) {
    const vision = yield* resolveModelVision(state.endpoint, state.history.profile.model, state.allEndpoints);
    const cache = state.imageCache ?? (state.imageCache = /* @__PURE__ */ new Map());
    if (vision) {
      yield* hydrateCachedImages(prepared.wireTurns, true, cache);
    }
    resolveImageUrl = (ref) => resolveImageUrlForWire(ref, vision, cache);
  }
  const opts = buildPreparedRequest(
    state.endpoint,
    state.history.profile,
    key,
    prepared,
    stream,
    state.history.id,
    resolveImageUrl
  );
  opts.timeoutMs = Math.max(1, Math.min(opts.timeoutMs, state.deadline - host.unixNowMs()));
  const scope = toolCallScope(state.history.id, state.history.run, state.rounds);
  return { opts, scope, maxOutputTokens: prepared.maxOutputTokens, promptTokens: prepared.estimatedPromptTokens };
}
function* recordAssistantCompletion(state, completed) {
  var _a;
  state.tokens += completed.tokens;
  if (completed.usage) {
    ((_a = state.history).usage ?? (_a.usage = [])).push({
      response_id: `${state.history.run}:${state.rounds}`,
      timestamp: Math.floor(host.unixNowMs() / 1e3),
      model: state.history.profile.model,
      tokens: completed.usage
    });
    state.history.usage = state.history.usage.slice(-COMPLETED_USAGE_LIMIT);
    const resolved = resolveContextSettings(state.history.profile, state.endpoint, state.contextWindow);
    state.history.occupancy = {
      usedTokens: completed.usage.input,
      windowTokens: resolved.contextWindow,
      compactionThresholdTokens: resolved.compactionThresholdTokens,
      mode: resolved.mode,
      updatedAt: host.unixNowMs(),
      atTurnCount: state.history.turns.length,
      compactionEpoch: state.history.compaction?.epoch ?? 0,
      measured: true,
      ...state.lastSystemPromptTokens !== void 0 ? { systemPromptTokens: state.lastSystemPromptTokens } : {}
    };
  }
  if (!state.unlimitedBudgets && state.tokens > state.history.profile.budgets.tokens) {
    if (completed.usage) yield* save(state.history);
    throw new Error("token budget exhausted");
  }
}
function* claimAndExecuteTool(state, call, protectedIds) {
  const previous = claim(
    state.history,
    call.id,
    callSignature(call.name, call.arguments, state.history.profile),
    void 0,
    protectedIds
  );
  if (previous !== null) return { kind: "cached", raw: previous };
  yield* save(state.history);
  let value;
  let effectUnconfirmed = false;
  try {
    value = yield* execute(state.history.profile, call.name, JSON.parse(call.arguments), state.deadline);
  } catch (error) {
    effectUnconfirmed = error instanceof EffectUnconfirmed;
    value = { error: String(error) };
  }
  if (value && typeof value === "object" && "jobId" in value) {
    return {
      kind: "pending",
      jobId: String(value.jobId),
      domios: "domios" in value && value.domios === true
    };
  }
  return { kind: "immediate", value, effectUnconfirmed };
}
function* finalizeToolOutcome(state, call, value, opts) {
  const outcome = value && typeof value === "object" ? value : {};
  host.log(
    "debug",
    `[rotterdom.executor] result=${outcome.error || typeof outcome.code === "number" && outcome.code !== 0 ? "failed" : "returned"}`
  );
  const bounded = call.name === "shell" && opts.process && !opts.domios ? yield* boundShellResult(state.history.profile, state.rounds, call.id, value) : value;
  const raw = headUnits(JSON.stringify(bounded), TOOL_RESULT_CHARS);
  const confirmedNative = opts.domios && nativeOutcome(call.name, value) === "confirmed";
  const unconfirmed2 = isEffectful(call.name, state.history.profile) && (opts.effectUnconfirmed || opts.process && (opts.domios ? !confirmedNative : outcome.code !== 0 || Boolean(outcome.error)));
  complete(state.history, call.id, raw, unconfirmed2);
  const rowMeta = opts.onRow ? opts.onRow(raw, unconfirmed2) : void 0;
  state.history.turns.push({
    role: "tool",
    toolCallId: call.id,
    content: raw,
    ...rowMeta ? { sourceId: rowMeta.id, rowSeq: rowMeta.seq } : {}
  });
  yield* save(state.history);
  return { raw, confirmedNative, unconfirmed: unconfirmed2 };
}
function recoverLoopHistory(history) {
  recover(history);
}

// rotterdom/src/inbound.ts
var identityKeys = ["sessionId", "bindingNonce", "boundaryId", "run", "round", "kind", "callId", "resultId"];
function sameIdentity(a, b) {
  return identityKeys.every((key) => a[key] === b[key]);
}
function own(record, key) {
  return Object.prototype.hasOwnProperty.call(record, key) ? record[key] : void 0;
}
function receipt(identity, sendIds, state) {
  const { sessionId, bindingNonce, boundaryId, run, round, kind, callId, resultId } = identity;
  return { sessionId, bindingNonce, boundaryId, run, round, kind, ...callId ? { callId } : {}, ...resultId ? { resultId } : {}, sendIds, state };
}
var INBOUND_CLAIM_LIMIT = 1024;
var INBOUND_RECEIPT_LIMIT = 2048;
var RELEASED_RECEIPTS_KEPT = 64;
function kindRank(kind) {
  return kind === "idle" ? 0 : 1;
}
function protectedBoundaries(s, inbound, extraBoundaryId) {
  const ids = /* @__PURE__ */ new Set();
  if (s.frozen) ids.add(s.frozen.boundaryId);
  if (s.boundary) ids.add(s.boundary.boundaryId);
  if (inbound.ready) ids.add(inbound.ready.boundaryId);
  if (extraBoundaryId) ids.add(extraBoundaryId);
  return ids;
}
function isSettledReceipt(id, entry, protectedIds) {
  if (protectedIds.has(id) || protectedIds.has(entry.boundaryId)) return false;
  return entry.state === "consumed" || entry.state === "released" || entry.state === "refused_before_acceptance";
}
function evictSettledReceipts(receipts, limit, protectedIds) {
  const keys = Object.keys(receipts);
  const overflow = keys.length - limit;
  if (overflow <= 0) return receipts;
  const settled = [];
  for (let index = 0; index < keys.length; index++) {
    const id = keys[index];
    const entry = receipts[id];
    if (!isSettledReceipt(id, entry, protectedIds)) continue;
    settled.push({
      id,
      run: typeof entry.run === "number" ? entry.run : 0,
      round: typeof entry.round === "number" ? entry.round : 0,
      kind: kindRank(entry.kind),
      index
    });
  }
  if (settled.length < overflow) return null;
  settled.sort((a, b) => a.run - b.run || a.round - b.round || a.kind - b.kind || a.index - b.index);
  const evictCount = Math.min(settled.length, overflow + Math.floor(INBOUND_RECEIPT_LIMIT / 8));
  const next = { ...receipts };
  for (let i = 0; i < evictCount; i++) delete next[settled[i].id];
  return next;
}
function evictSettledClaims(claims, receipts, incomingCount, protectedBoundaryIds, protectedSendIds) {
  const keys = Object.keys(claims);
  const overflow = keys.length + incomingCount - INBOUND_CLAIM_LIMIT;
  if (overflow <= 0) return { ...claims };
  const settled = [];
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
      index
    });
  }
  if (settled.length < overflow) return null;
  settled.sort(
    (a, b) => a.hasReceipt - b.hasReceipt || a.run - b.run || a.round - b.round || a.kind - b.kind || a.index - b.index
  );
  const evictCount = Math.min(settled.length, overflow + Math.floor(INBOUND_CLAIM_LIMIT / 8));
  const next = { ...claims };
  for (let i = 0; i < evictCount; i++) delete next[settled[i].id];
  return next;
}
function withReceipt(receipts, boundaryId, accepted, protectedIds) {
  const next = { ...receipts, [boundaryId]: accepted };
  if (!accepted.sendIds.length) {
    const empty = Object.keys(next).filter(
      (id) => !protectedIds.has(id) && next[id].state === "released" && next[id].sendIds.length === 0
    );
    const keepOlder = Math.max(0, RELEASED_RECEIPTS_KEPT - (accepted.state === "released" ? 1 : 0));
    for (const id of empty.slice(0, Math.max(0, empty.length - keepOlder))) delete next[id];
  }
  return evictSettledReceipts(next, INBOUND_RECEIPT_LIMIT, protectedIds);
}
function inboundBoundary(s) {
  const caller = s.history.profile.ownTab;
  if (!caller || s.frozen) return null;
  if (s.boundary) return s.boundary;
  if (!s.done) return null;
  return { sessionId: s.history.id, bindingNonce: caller.bindingNonce, boundaryId: `${s.history.id}:idle:${s.history.run + 1}`, run: s.history.run + 1, round: 0, kind: "idle", state: "ready" };
}
function* pauseForResult(s, callId, resultId) {
  const caller = s.history.profile.ownTab;
  if (!caller) return;
  const ready = { sessionId: s.history.id, bindingNonce: caller.bindingNonce, boundaryId: `${s.history.id}:result:${s.history.run}:${s.rounds}:${callId}`, run: s.history.run, round: s.rounds, kind: "domios_result", callId, resultId, state: "ready" };
  const inbound = s.history.inbound ?? { receipts: /* @__PURE__ */ Object.create(null), claims: /* @__PURE__ */ Object.create(null) };
  let receipts = inbound.receipts;
  if (Object.keys(receipts).length >= INBOUND_RECEIPT_LIMIT) {
    const trimmed = evictSettledReceipts(receipts, INBOUND_RECEIPT_LIMIT - 1, protectedBoundaries(s, inbound, ready.boundaryId));
    if (!trimmed) throw new Error("inbound receipt limit reached");
    receipts = trimmed;
  }
  const next = { ...s.history, inbound: { ...inbound, receipts, ready, continuation: { round: s.rounds, tokens: s.tokens, deadline: s.deadline } } };
  yield* save(next);
  s.history = next;
  s.boundary = ready;
}
var ATTACHMENT_KEYS = /* @__PURE__ */ new Set(["id", "mimeType", "data", "url", "path"]);
function validateAttachments(raw, budget) {
  if (raw === void 0) return [];
  if (!Array.isArray(raw) || raw.length > MAX_IMAGE_ATTACHMENTS_PER_TURN) {
    throw new Error("invalid inbound attachments");
  }
  const tokens = [];
  for (const item of raw) {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      throw new Error("invalid inbound attachment");
    }
    const rec = item;
    if (Object.keys(rec).some((k) => !ATTACHMENT_KEYS.has(k))) {
      throw new Error("invalid inbound attachment field");
    }
    if (typeof rec.id !== "string" || !rec.id || rec.id.length > 2048) {
      throw new Error("invalid inbound attachment id");
    }
    if (typeof rec.mimeType !== "string" || !rec.mimeType || rec.mimeType.length > 128) {
      throw new Error("invalid inbound attachment mimeType");
    }
    for (const opt of ["data", "url", "path"]) {
      if (rec[opt] !== void 0 && typeof rec[opt] !== "string") {
        throw new Error(`invalid inbound attachment ${opt}`);
      }
    }
    let dataHash = "";
    if (typeof rec.data === "string" && rec.data.length > 0) {
      budget.attachmentBytes += rec.data.length;
      if (budget.attachmentBytes > MAX_INBOUND_ATTACHMENT_BYTES) {
        throw new Error("inbound attachment budget exceeded");
      }
      dataHash = host.sha256(rec.data);
    }
    tokens.push(`${rec.id}|${rec.mimeType}|${typeof rec.path === "string" ? rec.path : ""}|${typeof rec.url === "string" ? rec.url : ""}|${dataHash}`);
  }
  return tokens;
}
function hashes(claims) {
  if (!Array.isArray(claims) || claims.length > 32 || claims.length > 0 && !host.sha256) throw new Error("invalid inbound batch");
  const values = /* @__PURE__ */ new Map();
  let bytes = 0;
  const budget = { attachmentBytes: 0 };
  for (const claim2 of claims) {
    if (!claim2 || Object.keys(claim2).some((key) => key !== "sendId" && key !== "text" && key !== "attachments") || typeof claim2.sendId !== "string" || !claim2.sendId || claim2.sendId.length > 256 || typeof claim2.text !== "string" || claim2.text.length > 32768 || values.has(claim2.sendId)) throw new Error("invalid inbound claim");
    const attTokens = validateAttachments(claim2.attachments, budget);
    if (!claim2.text && attTokens.length === 0) throw new Error("invalid inbound claim");
    bytes += utf8Length(claim2.text);
    if (bytes > 32 * 1024) throw new Error("inbound batch exceeds limit");
    const hashInput = attTokens.length ? `${claim2.text}\0att:${attTokens.join("\0")}` : claim2.text;
    const hash = host.sha256(hashInput);
    if (!/^[a-f0-9]{64}$/i.test(hash)) throw new Error("claim identity unavailable");
    values.set(claim2.sendId, hash);
  }
  return values;
}
function* consumeInboundBoundary(s, request2, prepareTurns) {
  const sendIds = Array.isArray(request2?.claims) ? request2.claims.map((claim2) => claim2?.sendId).filter((id) => typeof id === "string") : [];
  const ready = inboundBoundary(s);
  const identity = { ...request2, sessionId: s.history.id };
  const reject = () => receipt(identity, sendIds, "refused_before_acceptance");
  if (s.frozen) return s.frozen;
  if (!request2 || Object.keys(request2).some((key) => key !== "claims" && !identityKeys.some((allowed) => allowed === key)) || request2.sessionId !== void 0 && request2.sessionId !== s.history.id || request2.bindingNonce !== s.history.profile.ownTab?.bindingNonce) return reject();
  let digests;
  try {
    digests = hashes(request2.claims);
  } catch {
    return reject();
  }
  const inbound = s.history.inbound ?? { receipts: /* @__PURE__ */ Object.create(null), claims: /* @__PURE__ */ Object.create(null) };
  const previous = own(inbound.receipts, request2.boundaryId);
  if (previous) {
    if (!sameIdentity(previous, identity) || previous.sendIds.length !== sendIds.length || previous.sendIds.some((id, i) => id !== sendIds[i] || own(inbound.claims, id)?.hash !== digests.get(id))) return reject();
    return previous;
  }
  if (!ready || !sameIdentity(ready, identity)) return reject();
  if (sendIds.some((id) => own(inbound.claims, id) || s.history.turns.some((turn) => turn.sourceId === id || turn.toolCalls?.some((call) => call.sourceId === id)))) return reject();
  if (ready.kind === "idle" && !sendIds.length) return receipt(ready, [], "released");
  const accepted = receipt(ready, sendIds, sendIds.length ? "consumed" : "released");
  const protectedIds = protectedBoundaries(s, inbound, ready.boundaryId);
  const protectedSends = /* @__PURE__ */ new Set();
  for (const id of Object.keys(inbound.receipts)) {
    const rec = inbound.receipts[id];
    if (!isSettledReceipt(id, rec, protectedIds)) {
      for (const sendId of rec.sendIds) protectedSends.add(sendId);
    }
  }
  const nextReceipts = withReceipt(inbound.receipts, ready.boundaryId, accepted, protectedIds);
  if (!nextReceipts) return reject();
  const nextClaims = evictSettledClaims(inbound.claims, inbound.receipts, digests.size, protectedIds, protectedSends);
  if (!nextClaims) return reject();
  for (const [id, hash] of digests) Object.defineProperty(nextClaims, id, { value: { hash, boundaryId: ready.boundaryId }, enumerable: true, writable: true, configurable: true });
  const nextInbound = { ...inbound, ready: void 0, claims: nextClaims, receipts: nextReceipts };
  const nextRun = ready.kind === "idle" ? ready.run : s.history.run;
  let nextRowSeq = s.history.nextRow ?? 0;
  let appendedTurns;
  let appendedEvents = [];
  if (prepareTurns) {
    const built = yield* prepareTurns(request2.claims, nextRowSeq, nextRun);
    appendedTurns = built.turns;
    appendedEvents = built.events;
    nextRowSeq = built.nextRowSeq;
  } else {
    appendedTurns = request2.claims.map((claim2) => ({ role: "user", content: claim2.text, sourceId: claim2.sendId, rowSeq: nextRowSeq++ }));
  }
  const next = {
    ...s.history,
    run: nextRun,
    nextRow: nextRowSeq,
    turns: [...s.history.turns, ...appendedTurns],
    inbound: nextInbound,
    ...s.history.events ? { events: [...s.history.events] } : {}
  };
  for (const event of appendedEvents) appendPersistedEvent(next, event);
  try {
    yield* save(next);
  } catch {
    s.frozen = receipt(ready, sendIds, "unknown");
    return s.frozen;
  }
  s.history = next;
  s.boundary = void 0;
  if (ready.kind === "idle") {
    s.rounds = 0;
    s.tokens = 0;
    s.deadline = host.unixNowMs() + next.profile.budgets.deadlineMs;
  }
  s.done = false;
  return accepted;
}
function* inboundBoundaryStatus(s, boundaryId) {
  const peeked = yield* peek(s.history.id);
  const persisted = peeked?.history;
  const held = persisted?.inbound && own(persisted.inbound.receipts, boundaryId);
  if (held) {
    if (s.frozen?.boundaryId === boundaryId && sameIdentity(s.frozen, held)) {
      if (held.state === "consumed" && held.sendIds.some((id) => !persisted.turns.some((turn) => turn.role === "user" && turn.sourceId === id))) return s.frozen;
      peeked.adopt();
      s.history = persisted;
      s.hydration = peeked.hydration;
      s.frozen = void 0;
      s.boundary = void 0;
      s.done = false;
      if (held.kind === "idle") {
        s.rounds = 0;
        s.tokens = 0;
        s.deadline = host.unixNowMs() + s.history.profile.budgets.deadlineMs;
      }
    }
    return held;
  }
  if (s.frozen?.boundaryId === boundaryId) return s.frozen;
  const ready = inboundBoundary(s);
  if (ready?.boundaryId === boundaryId) return receipt(ready, [], "ready");
  throw new Error("boundary status unknown");
}

// rotterdom/src/harness.ts
var REJECTION_BODY_CHARS = 4096;
var IDENTIFYING_ARGS = {
  shell: ["description", "command"],
  read_file: ["path"],
  edit_file: ["path"],
  write_file: ["path"],
  glob: ["pattern"],
  search: ["text"]
};
var PREVIEW_DERIVED_KEYS = ["toolArgs", "toolInput", "toolKind", "toolTitle", "toolDescription", "toolLocations", "fileDiffs"];
var PREVIEW_EVERY_POLL_CHARS = 4096;
var PREVIEW_GROWTH = 1.125;
var PREVIEW_MS_PER_CHAR = 1 / 32;
var WAIT_NOTICE_MS = 3e3;
var WAIT_STEP_MS = 5e3;
var sessions = /* @__PURE__ */ new Map();
function makeEditFileDiff(path, pairs, isAdd = false) {
  const hunks = [];
  let additions = 0;
  let deletions = 0;
  let cursor = 1;
  for (const { oldText, newText } of pairs) {
    const oldLinesArr = oldText ? oldText.split(/\r?\n/) : [];
    const newLinesArr = newText ? newText.split(/\r?\n/) : [];
    if (!oldLinesArr.length && !newLinesArr.length) continue;
    const lines = [
      ...oldLinesArr.map((l) => `-${l}`),
      ...newLinesArr.map((l) => `+${l}`)
    ];
    deletions += oldLinesArr.length;
    additions += newLinesArr.length;
    hunks.push({
      oldStart: oldLinesArr.length ? cursor : 0,
      oldLines: oldLinesArr.length,
      newStart: newLinesArr.length ? cursor : 0,
      newLines: newLinesArr.length,
      lines
    });
    cursor += Math.max(oldLinesArr.length, newLinesArr.length) + 1;
  }
  if (!hunks.length) return void 0;
  return { path, kind: isAdd ? "add" : "modify", additions, deletions, hunks };
}
function toolPresentation(name, input) {
  const obj = input && typeof input === "object" && !Array.isArray(input) ? input : null;
  if (name === "shell") {
    const desc = typeof obj?.description === "string" && obj.description.trim() ? obj.description.trim() : typeof obj?.command === "string" && obj.command.trim() ? headUnits(obj.command.trim(), 120) : void 0;
    return { toolKind: "command", ...desc ? { toolDescription: desc, toolTitle: desc } : {} };
  }
  const path = typeof obj?.path === "string" && obj.path.trim() ? obj.path.trim() : void 0;
  if (name === "read_file") {
    const start = typeof obj?.offset === "number" ? obj.offset : void 0;
    const limit = typeof obj?.limit === "number" ? obj.limit : void 0;
    const range = start !== void 0 ? `:${start}${limit !== void 0 ? `-${start + limit - 1}` : ""}` : "";
    return {
      toolKind: "read",
      ...path ? { toolTitle: `Read ${path}${range}`, toolLocations: [{ path }] } : {}
    };
  }
  if (name === "edit_file") {
    const pairs = [];
    if (Array.isArray(obj?.edits) && obj.edits.length > 0) {
      for (const item of obj.edits) {
        if (typeof item?.old === "string" && typeof item?.new === "string") {
          pairs.push({ oldText: item.old, newText: item.new });
        }
      }
    } else if (typeof obj?.old === "string" && typeof obj?.new === "string") {
      pairs.push({ oldText: obj.old, newText: obj.new });
    }
    const diff2 = path ? makeEditFileDiff(path, pairs, false) : void 0;
    return {
      toolKind: "edit",
      ...path ? {
        toolTitle: `Edited ${path}`,
        toolLocations: [{ path }],
        ...diff2 ? { fileDiffs: [diff2] } : {}
      } : {}
    };
  }
  if (name === "write_file") {
    const oldText = typeof obj?.expected === "string" ? obj.expected : "";
    const newText = typeof obj?.content === "string" ? obj.content : "";
    const diff2 = path ? makeEditFileDiff(path, [{ oldText, newText }], !oldText) : void 0;
    return {
      toolKind: "edit",
      ...path ? {
        toolTitle: `Edited ${path}`,
        toolLocations: [{ path }],
        ...diff2 ? { fileDiffs: [diff2] } : {}
      } : {}
    };
  }
  if (name === "glob" || name === "search") {
    const pattern = typeof obj?.pattern === "string" && obj.pattern.trim() ? obj.pattern.trim() : void 0;
    const text = typeof obj?.text === "string" && obj.text.trim() ? obj.text.trim() : void 0;
    const detail = text || pattern;
    return { toolKind: "search", ...detail ? { toolTitle: detail, toolDescription: detail } : {} };
  }
  return {};
}
function formatShellDisplayResult(value, raw) {
  if (!value || typeof value !== "object") return raw;
  const v = value;
  if (typeof v.stdout !== "string" && typeof v.stderr !== "string") return raw;
  const parts = [];
  if (typeof v.stdout === "string" && v.stdout.trim()) parts.push(v.stdout.trimEnd());
  if (typeof v.stderr === "string" && v.stderr.trim()) parts.push(v.stderr.trimEnd());
  if (typeof v.error === "string" && v.error.trim()) parts.push(`error: ${v.error.trim()}`);
  return parts.length ? parts.join("\n") : "";
}
function resolveToolCallStatus(s, toolId, status) {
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
var LIVE_OUTPUT_CHARS = 4096;
function liveOutput(s, pending, polled, clear = false) {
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
var MAX_IN_MEMORY_ROWS = 2e3;
function noteCommitted(s, stamps) {
  for (const [target, tx] of stamps) {
    const entry = target;
    if (entry.role === void 0) {
      if (entry.id !== void 0) s.rowTx.set(entry.id, tx);
      continue;
    }
    if (entry.sourceId !== void 0) s.rowTx.set(entry.sourceId, tx);
    for (const call of entry.toolCalls ?? []) if (call.sourceId !== void 0) s.rowTx.set(call.sourceId, tx);
  }
}
function trimRowsInMemory(s) {
  if (s.rows.length <= MAX_IN_MEMORY_ROWS) return;
  const drop = s.rows.length - MAX_IN_MEMORY_ROWS;
  let dropped;
  for (let i = 0; i < drop; i++) {
    const tx = s.rowTx.get(s.rows[i].id);
    s.rowTx.delete(s.rows[i].id);
    if (tx !== void 0) dropped = Math.max(dropped ?? 0, tx);
  }
  s.rows.splice(0, drop);
  s.revisions.splice(0, drop);
  if (s.request?.row !== void 0) {
    s.request.row = s.request.row >= drop ? s.request.row - drop : void 0;
  }
  if (s.request?.thinkingRow !== void 0) {
    s.request.thinkingRow = s.request.thinkingRow >= drop ? s.request.thinkingRow - drop : void 0;
  }
  if (dropped === void 0) return;
  let floor = dropped + 1;
  for (const entry of s.rows) {
    const tx = s.rowTx.get(entry.id);
    if (tx !== void 0) {
      floor = tx > dropped ? tx : dropped + 1;
      break;
    }
  }
  s.pageFloor = Math.max(s.pageFloor ?? 0, floor);
}
function addRow(s, type, content, extra = {}) {
  const seq = extra.seq ?? (s.history.nextRow ?? 0);
  if (extra.seq === void 0) {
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
function row(s, type, content, extra = {}) {
  return addRow(s, type, content, extra).id;
}
function emitCommittedEvents(s, events) {
  for (const event of events) {
    if (s.rows.some((entry) => entry.id === event.id)) continue;
    addRow(s, event.type, event.content, {
      id: event.id,
      seq: event.seq,
      systemSubtype: event.systemSubtype,
      ...event.timelineMarker ? { timelineMarker: event.timelineMarker } : {}
    });
  }
}
function emitWarningEvent(s, content) {
  const seq = s.history.nextRow ?? 0;
  s.history.nextRow = seq + 1;
  const event = {
    id: `row_${s.history.id}_${seq}`,
    type: "system",
    content,
    systemSubtype: "warning",
    seq
  };
  appendPersistedEvent(s.history, event);
  addRow(s, event.type, event.content, {
    id: event.id,
    seq: event.seq,
    systemSubtype: event.systemSubtype
  });
}
function toRowAttachments(refs) {
  if (!refs?.length) return void 0;
  return refs.map((ref) => ({
    id: ref.id,
    mimeType: ref.mimeType,
    ...ref.path ? { path: ref.path } : {},
    ...ref.url ? { url: ref.url } : {}
  }));
}
function emitRecordRows(records, maxSeqStart, emit) {
  let maxSeq = maxSeqStart;
  for (const record of records) {
    const seq = record.event ? record.event.seq : record.turn.rowSeq;
    if (seq !== void 0 && seq > maxSeq) maxSeq = seq;
  }
  const items = records.map((record, order) => ({
    record,
    order,
    seq: record.event ? record.event.seq : record.turn.rowSeq !== void 0 ? record.turn.rowSeq : ++maxSeq
  }));
  items.sort((a, b) => a.seq - b.seq || a.order - b.order);
  for (const { record, seq } of items) {
    if (record.event) {
      const event = record.event;
      emit(event.type, event.content, {
        id: event.id,
        seq,
        systemSubtype: event.systemSubtype,
        ...event.timelineMarker ? { timelineMarker: event.timelineMarker } : {}
      }, record, 0);
      continue;
    }
    const turn = record.turn;
    if (turn.synthetic) continue;
    const rowAttachments = turn.role === "user" ? toRowAttachments(turn.attachments) : void 0;
    const replyId = emit(turn.role === "tool" ? "tool_result" : turn.role, turn.content, {
      ...turn.sourceId !== void 0 ? { id: turn.sourceId } : {},
      seq,
      toolId: turn.toolCallId,
      ...turn.role === "tool" ? { toolResult: turn.content } : {},
      ...rowAttachments ? { attachments: rowAttachments } : {}
    }, record, 0);
    (turn.toolCalls || []).forEach((c, i) => {
      let parsedInput;
      try {
        parsedInput = JSON.parse(c.arguments);
      } catch {
        parsedInput = void 0;
      }
      emit("tool_call", c.arguments, {
        ...c.sourceId !== void 0 ? { id: c.sourceId } : {},
        seq,
        toolId: c.id,
        toolName: c.name,
        toolArgs: c.arguments,
        toolInput: parsedInput,
        ...toolPresentation(c.name, parsedInput),
        replyId
      }, record, i + 1);
    });
  }
  return maxSeq;
}
function stableRowId(sessionId, record, index, seq) {
  const tx = (record.turn ?? record.event).tx;
  return tx !== void 0 ? `${sessionId}-tx${tx}-${index}` : `${sessionId}-s${seq ?? 0}-${index}`;
}
function recordTimes(records) {
  const times = /* @__PURE__ */ new Map();
  let next = host.unixNowMs();
  for (let i = records.length - 1; i >= 0; i--) {
    const at = records[i].at;
    if (at !== void 0 && at <= next) next = at;
    times.set(records[i], new Date(next).toISOString());
  }
  return times;
}
function restoredRows(s, records, nextTx) {
  const seen = /* @__PURE__ */ new Set();
  const times = recordTimes(records);
  const maxSeq = emitRecordRows(records, (s.history.nextRow ?? 0) - 1, (type, content, extra, record, index) => {
    const id = extra.id ?? stableRowId(s.history.id, record, index, extra.seq);
    if (seen.has(id)) return id;
    seen.add(id);
    row(s, type, content, { ...extra, id, timestamp: times.get(record) });
    const source = record.turn ?? record.event;
    if (source.tx !== void 0) s.rowTx.set(id, source.tx);
    else if (record.turn) {
      if (index === 0) record.turn.sourceId = id;
      else record.turn.toolCalls[index - 1].sourceId = id;
    }
    return id;
  });
  const oldest = records.length ? (records[0].turn ?? records[0].event).tx : void 0;
  if (oldest !== void 0) s.pageFloor = oldest;
  else if (nextTx !== void 0 && nextTx > 0) s.pageFloor = nextTx;
  s.history.nextRow = Math.max(s.history.nextRow ?? 0, maxSeq + 1);
}
var PAGE_CURSOR = /^([0-9]{1,15})\.([A-Za-z0-9-]{1,64})$/;
function* historyPage(id, cursor, limit) {
  const s = session(id);
  const max = typeof limit === "number" && Number.isInteger(limit) && limit > 0 ? Math.min(limit, 200) : 50;
  let before;
  let gen;
  if (cursor === null || cursor === void 0) before = s.pageFloor;
  else {
    const parsed = typeof cursor === "string" ? PAGE_CURSOR.exec(cursor) : null;
    if (!parsed) throw new Error("invalid cursor");
    before = Number(parsed[1]);
    gen = parsed[2];
  }
  if (before === void 0 || gen === void 0 && before <= 0) return { messages: [], cursor: null };
  const page = yield* readTranscriptPage(id, before, max, gen);
  const messages = [];
  const seen = /* @__PURE__ */ new Set();
  const times = recordTimes(page.records);
  emitRecordRows(page.records, -1, (type, content, extra, record, index) => {
    const { seq, ...rest } = extra;
    const rowId = rest.id ?? stableRowId(s.history.id, record, index, seq);
    if (!seen.has(rowId)) {
      seen.add(rowId);
      messages.push({ ...rest, id: rowId, type, content, timestamp: times.get(record) });
    }
    return rowId;
  });
  return { messages, cursor: page.cursor === null ? null : `${page.cursor}.${page.gen}` };
}
function session(id) {
  const s = sessions.get(id);
  if (!s) throw new Error("session is not open");
  return s;
}
function* open(id, profile, endpoint, resume = false, ownTab, promptOverrides = {}, allEndpoints) {
  if (sessions.has(id)) throw new Error("session already open");
  assertChatCapableEndpoint(endpoint, profile.model);
  assertModelChatCapable(endpoint, profile.model);
  const loaded = resume ? yield* loadSession(id) : null;
  const old = loaded?.history ?? null;
  if (resume === true && !old) throw new Error("persisted session not found");
  if (old && (old.profile.id !== profile.id || old.profile.root !== profile.root)) {
    throw new Error("resume profile or root changed");
  }
  const hasFreshSpec = Boolean(profile.specializationId);
  const currentAllowSet = new Set(profile.allow);
  const currentVerifiedVerbs = indexPluginVerbs(profile.pluginVerbs);
  let validatedOldContext;
  if (old && old.profile.context !== void 0) {
    if (typeof old.profile.context === "string") {
      if (old.profile.context.length > 16384) throw new Error("persisted project context exceeds limit");
      validatedOldContext = old.profile.context;
    } else {
      validatedOldContext = { ...validateSpecializationContext(old.profile.context) };
    }
  }
  let restoredSpec = {};
  if (old && old.profile.specializationId && !hasFreshSpec) {
    const narrowedAllow = [];
    const seen = /* @__PURE__ */ new Set();
    for (const name of Array.isArray(old.profile.allow) ? old.profile.allow : []) {
      if (seen.has(name)) continue;
      const ext = parseExternalToolRef(name);
      const allowed = ext ? ext.kind === "plugin" && currentAllowSet.has(name) && currentVerifiedVerbs.has(name) : currentAllowSet.has(name);
      if (allowed) {
        seen.add(name);
        narrowedAllow.push(name);
      }
    }
    const mergedDeny = [
      .../* @__PURE__ */ new Set([
        ...profile.deny,
        ...Array.isArray(old.profile.deny) ? old.profile.deny : []
      ])
    ];
    const narrowedPolicy = profile.toolPolicy === "exclusive" || old.profile.toolPolicy === "exclusive" ? "exclusive" : "default";
    const narrowedReadOnly = Boolean(profile.readOnly || old.profile.readOnly);
    restoredSpec = {
      name: old.profile.name,
      summary: old.profile.summary,
      source: old.profile.source,
      revision: old.profile.revision,
      specializationId: old.profile.specializationId,
      ...old.profile.basePrompt !== void 0 ? { basePrompt: old.profile.basePrompt } : {},
      toolPolicy: narrowedPolicy,
      allow: narrowedAllow,
      deny: mergedDeny,
      ...narrowedReadOnly ? { readOnly: true } : {},
      // Never trust persisted pluginVerbs from disk; only host-verified verbs supplied on open apply.
      pluginVerbs: profile.pluginVerbs ? [...profile.pluginVerbs] : void 0
    };
  }
  const shouldRestoreContext = old !== null && !hasFreshSpec && validatedOldContext !== void 0 && (Boolean(old.profile.specializationId) || profile.context === void 0);
  const effectiveProfile = withPromptSettings(
    {
      ...profile,
      ...restoredSpec,
      ...shouldRestoreContext ? { context: validatedOldContext } : {},
      ...old && !hasFreshSpec ? {
        ...old.profile.basePrompt !== void 0 ? { basePrompt: old.profile.basePrompt } : {},
        ...old.profile.customPrompt !== void 0 ? { customPrompt: old.profile.customPrompt } : {},
        ...old.profile.promptMode !== void 0 ? { promptMode: old.profile.promptMode } : {}
      } : {},
      ownTab
    },
    promptOverrides
  );
  const contextWindow = yield* resolveEffectiveContextWindow(effectiveProfile, endpoint, allEndpoints);
  const contextResolvedAtMs = host.unixNowMs();
  const resolved = resolveContextSettings(effectiveProfile, endpoint, contextWindow);
  assertContextConfiguration(resolved);
  const history = old || createHistory(id, effectiveProfile);
  history.profile = effectiveProfile;
  if (history.usage) history.usage = history.usage.slice(-COMPLETED_USAGE_LIMIT);
  syncOccupancyContextWindow(history, resolved);
  const s = {
    history,
    allEndpoints,
    imageCache: /* @__PURE__ */ new Map(),
    hydration: loaded?.hydration,
    imageHydrationAttempted: /* @__PURE__ */ new Set(),
    rows: [],
    revisions: [],
    revision: 0,
    rowTx: /* @__PURE__ */ new Map(),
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
    }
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
  loaded?.adopt();
  observeCommits(id, (stamps) => noteCommitted(s, stamps));
  yield* save(history);
  sessions.set(id, s);
  return id;
}
function* cancel(s) {
  if (s.request) yield* ioValue({ op: "fetchStreamClose", job: s.request.job });
  if (s.execution) yield* ioValue({ op: "execClose", job: s.execution.job });
  dropRequest(s);
  s.execution = void 0;
  s.calls = [];
}
function abandonProvisional(s, provisional) {
  for (const rowId of Object.values(provisional ?? {})) {
    const at = s.rows.findIndex((entry) => entry.id === rowId);
    if (at >= 0 && s.rows[at].toolStatus === "running") {
      s.rows[at].toolStatus = "abandoned";
      s.revisions[at] = ++s.revision;
    }
  }
}
function* stop(s, reason, systemRow = false) {
  if (s.request) {
    try {
      partial(s, s.request, true);
    } catch (error) {
      host.log("debug", `[rotterdom.stream] final render failed: ${String(error)}`);
    }
  }
  abandonProvisional(s, s.request?.provisional);
  yield* cancel(s);
  recoverLoopHistory(s.history);
  s.boundary = void 0;
  s.candidate = void 0;
  s.roundResult = void 0;
  s.consecutiveTruncations = 0;
  s.transientRetries = 0;
  s.retryAt = void 0;
  if (s.history.inbound) s.history.inbound = { ...s.history.inbound, ready: void 0, continuation: void 0 };
  row(s, systemRow ? "system" : "assistant", reason, systemRow ? { systemSubtype: "turn_stop_reason" } : {});
  s.done = true;
  yield* save(s.history);
}
var StreamInterrupted = class extends Error {
  constructor(classification, message = "Response interrupted", hostError, final = false) {
    super(message);
    this.classification = classification;
    this.hostError = hostError;
    this.final = final;
  }
};
function* scheduleModelRetry(s, cause) {
  const attempt = (s.transientRetries ?? 0) + 1;
  const delay = TRANSIENT_RETRY_DELAYS_MS[attempt - 1];
  const now = host.unixNowMs();
  if (delay === void 0 || now + delay >= s.deadline) return false;
  const current = s.request;
  if (current) {
    try {
      partial(s, current, true);
    } catch (error) {
      host.log("debug", `[rotterdom.stream] final render failed: ${String(error)}`);
    }
    abandonProvisional(s, current.provisional);
    yield* ioValue({ op: "fetchStreamClose", job: current.job });
    dropRequest(s);
  }
  s.rounds = Math.max(0, s.rounds - 1);
  s.transientRetries = attempt;
  s.retryAt = now + delay;
  emitWarningEvent(
    s,
    `${modelServerFailureText(s.endpoint.baseUrl, s.history.profile.model, cause)}; retrying ${attempt}/${TRANSIENT_RETRY_DELAYS_MS.length} in ${Math.round(delay / 1e3)} s`
  );
  yield* save(s.history);
  return true;
}
function formatPromptTokens(promptTokens) {
  if (promptTokens === void 0 || !Number.isFinite(promptTokens) || promptTokens <= 0) return "";
  const rounded = Math.round(promptTokens);
  if (rounded <= 0) return "";
  if (rounded < 1e3) return ` \xB7 prompt ~${rounded} tokens`;
  const tenths = Math.round(rounded / 100);
  const whole = Math.floor(tenths / 10);
  const frac = tenths % 10;
  return ` \xB7 prompt ~${frac ? `${whole}.${frac}` : whole}k tokens`;
}
function waitText(waitedMs, promptTokens) {
  const total = Math.max(0, Math.floor(waitedMs / 1e3));
  const minutes = Math.floor(total / 60);
  const elapsed = minutes ? `${minutes}m ${String(total % 60).padStart(2, "0")}s` : `${total}s`;
  const size = formatPromptTokens(promptTokens);
  return `Waiting for the model's first token \xB7 ${elapsed}${size}`;
}
function showWait(s, current, now) {
  if (current.firstTokenAt !== void 0) {
    clearWait(s, current);
    return;
  }
  const waited = now - current.startedAt;
  const wait = current.wait;
  if (waited < WAIT_NOTICE_MS || wait && now - wait.at < WAIT_STEP_MS) return;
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
function clearWait(s, current) {
  const wait = current.wait;
  if (!wait) return;
  const at = s.rows.findIndex((entry) => entry.id === wait.row);
  if (at >= 0 && s.rows[at].content) {
    s.rows[at].content = "";
    s.revisions[at] = ++s.revision;
  }
  current.wait = void 0;
}
function dropRequest(s) {
  if (s.request) clearWait(s, s.request);
  s.request = void 0;
}
function textDue(shown, len, now, final) {
  if (len === shown.len) return false;
  return final || len <= PREVIEW_EVERY_POLL_CHARS || len >= shown.len * PREVIEW_GROWTH || now - shown.at >= len * PREVIEW_MS_PER_CHAR;
}
function closedJsonObject(args, scan) {
  if (scan.inString || scan.closers.length > 0 || !args.trimEnd().endsWith("}")) return void 0;
  try {
    const value = JSON.parse(args);
    return value && typeof value === "object" && !Array.isArray(value) ? value : void 0;
  } catch {
    return void 0;
  }
}
function callPreviewFields(name, args, input, header) {
  return input === null ? { toolName: name, ...toolPresentation(name, void 0), ...header } : { toolName: name, toolArgs: args, ...input ? { toolInput: input, ...toolPresentation(name, input) } : {} };
}
function streamingHeader(name, args, scan) {
  const keys = IDENTIFYING_ARGS[name];
  if (!keys) return void 0;
  const sofar = partialJsonObject(args, scan);
  if (!sofar) return void 0;
  const keysSoFar = Object.keys(sofar);
  const last = keysSoFar[keysSoFar.length - 1];
  for (const key of keys) {
    if (typeof sofar[key] !== "string" || key === last && scan.inString) continue;
    const { toolTitle, toolDescription, toolLocations } = toolPresentation(name, { [key]: sofar[key] });
    if (toolTitle !== void 0) return { toolTitle, ...toolDescription ? { toolDescription } : {}, ...toolLocations ? { toolLocations } : {} };
  }
  return void 0;
}
function showCallPreview(entry, name, args, input, header) {
  const row2 = entry;
  const { id, type, timestamp, toolId, ...rest } = row2;
  for (const key of [...PREVIEW_DERIVED_KEYS, "toolName", "content"]) delete rest[key];
  for (const key of Object.keys(row2)) delete row2[key];
  Object.assign(row2, { id, type, content: args, timestamp, toolId, ...callPreviewFields(name, args, input, header), ...rest });
}
function partial(s, current, final = false) {
  var _a;
  if (current.firstTokenAt === void 0 && (current.stream.reasoning || current.stream.content || current.stream.inflightCalls().length > 0)) {
    current.firstTokenAt = host.unixNowMs();
  }
  const now = host.unixNowMs();
  if (final) clearWait(s, current);
  else showWait(s, current, now);
  const shown = current.shown ?? (current.shown = { reasoning: { len: 0, at: now }, content: { len: 0, at: now } });
  const reasoning = current.stream.reasoning;
  if (reasoning.length !== shown.reasoning.len) {
    if (current.thinkingRow === void 0) {
      if (current.row === void 0 && /\S/.test(reasoning)) {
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
  if (content && current.row === void 0) {
    const meta = addRow(s, "assistant", content);
    current.row = s.rows.length - 1;
    current.rowSeq = meta.seq;
    shown.content = { len: content.length, at: now };
  } else if (current.row !== void 0 && textDue(shown.content, content.length, now, final)) {
    if (s.rows[current.row].content !== content) {
      s.rows[current.row].content = content;
      s.revisions[current.row] = ++s.revision;
    }
    shown.content = { len: content.length, at: now };
  }
  for (const part of current.stream.inflightCalls()) {
    const rowId = current.provisional?.[part.index];
    const previews = current.presented ?? (current.presented = {});
    const preview = previews[_a = part.index] ?? (previews[_a] = { len: -1, scan: newPartialJsonScan(), shownLen: 0, shownAt: now });
    if (part.args.length !== preview.len) {
      preview.len = part.args.length;
      scanPartialJson(preview.scan, part.args);
      preview.complete = closedJsonObject(part.args, preview.scan);
    }
    const stable = final || preview.complete !== void 0;
    if (rowId && part.name === preview.name) {
      if (stable && preview.settled === preview.len) continue;
      if (!stable && preview.settled === void 0) {
        if (preview.len === preview.shownLen) continue;
        const due = preview.len <= PREVIEW_EVERY_POLL_CHARS || preview.len >= preview.shownLen * PREVIEW_GROWTH || now - preview.shownAt >= preview.len * PREVIEW_MS_PER_CHAR;
        if (!due) continue;
      }
    }
    const at = rowId ? s.rows.findIndex((entry) => entry.id === rowId) : -1;
    if (rowId && at < 0) continue;
    if (preview.name !== part.name) {
      preview.name = part.name;
      preview.header = void 0;
    }
    preview.shownLen = preview.len;
    preview.shownAt = now;
    const input = stable ? preview.complete ?? partialJsonObject(part.args, preview.scan) : null;
    preview.settled = stable ? preview.len : void 0;
    if (!stable) preview.header ?? (preview.header = streamingHeader(part.name, part.args, preview.scan));
    if (!rowId) {
      const meta = addRow(s, "tool_call", part.args, {
        toolId: part.id || `rotterdom_pending_${part.index}`,
        ...callPreviewFields(part.name, part.args, input, preview.header),
        toolStatus: "running"
      });
      (current.provisional ?? (current.provisional = {}))[part.index] = meta.id;
      continue;
    }
    showCallPreview(s.rows[at], part.name, part.args, input, preview.header);
    s.revisions[at] = ++s.revision;
  }
}
function* startRequest(s, repair = false) {
  const prepared = yield* prepareModelRequest(s, true);
  const { scope, maxOutputTokens, promptTokens } = prepared;
  const opts = repair ? { ...prepared.opts, body: repairJsonBody(prepared.opts.body) } : prepared.opts;
  const job = yield* ioValue({ op: "fetchStreamStart", options: opts });
  if (!job.jobId) throw new Error(job.error || "request start failed");
  s.request = {
    job: job.jobId,
    stream: new CompletionStream(scope),
    scope,
    maxOutputTokens,
    promptTokens,
    startedAt: host.unixNowMs(),
    ...repair ? { repaired: true } : {}
  };
}
var HYDRATION_IN_FLIGHT_LEASE_MS = 6e4;
var hydrationAdvanceToken = 0;
function* advanceSessionHydration(s) {
  const now = host.unixNowMs();
  if (s.hydratingInFlight && now - s.hydratingInFlight.startedAt < HYDRATION_IN_FLIGHT_LEASE_MS) return;
  const token = ++hydrationAdvanceToken;
  s.hydratingInFlight = { token, startedAt: now };
  try {
    const pending = s.hydration;
    if (pending) {
      const id = s.history.id;
      const isCurrent = () => sessions.get(id) === s && s.hydration === pending && s.hydratingInFlight?.token === token;
      const step = yield* advanceHydration(pending, isCurrent);
      if (!step.done || !isCurrent()) return;
      s.hydration = void 0;
      const restored = step.turns ?? [];
      const restoredTxs = new Set(restored.map((t) => t.tx));
      const existingByTx = /* @__PURE__ */ new Map();
      const appendedSinceOpen = [];
      for (const turn of s.history.turns) {
        if (typeof turn.tx === "number" && restoredTxs.has(turn.tx)) existingByTx.set(turn.tx, turn);
        else if (turn.tx === void 0 || turn.tx >= pending.initialNextTx) appendedSinceOpen.push(turn);
      }
      const merged = restored.map((turn) => existingByTx.get(turn.tx) ?? turn);
      s.history.turns = [...merged, ...appendedSinceOpen];
      let nextRow = s.history.nextRow ?? 0;
      for (const turn of merged) if (turn.rowSeq !== void 0 && turn.rowSeq >= nextRow) nextRow = turn.rowSeq + 1;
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
    if (s.hydratingInFlight?.token === token) s.hydratingInFlight = void 0;
  }
}
function* compact(id, instructions) {
  const s = session(id);
  if (s.frozen) throw new Error("session has an unresolved inbound boundary");
  if (s.hydration) {
    yield* advanceSessionHydration(s);
    if (s.hydration) throw new Error("session history is still loading; retry compaction once loaded");
  }
  const normalizedInstructions = typeof instructions === "string" && instructions.trim() ? instructions.trim() : void 0;
  if (!s.done || s.boundary) {
    s.forceCompact = normalizedInstructions ? { instructions: normalizedInstructions } : {};
    const currentTokens = s.history.occupancy?.usedTokens;
    return {
      sessionId: id,
      compacted: false,
      ...typeof currentTokens === "number" && Number.isFinite(currentTokens) ? { summaryTokens: Math.max(0, Math.round(currentTokens)) } : {}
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
    ...normalizedInstructions ? { instructions: normalizedInstructions } : {},
    onHistoryCommit: (next, events) => {
      s.history = next;
      emitCommittedEvents(s, events);
    },
    onTokensSpent: (spent) => {
      s.tokens += spent;
    }
  });
  return {
    sessionId: id,
    compacted: result.compacted,
    ...Number.isFinite(result.usedTokens) ? { summaryTokens: Math.max(0, Math.round(result.usedTokens)) } : {}
  };
}
function* prepareUserTurnInput(s, text, rawAttachments, run) {
  const validAttachments = rawAttachments.filter((att) => att && typeof att === "object");
  const nonImagePaths = validAttachments.filter((att) => !isImageAttachment(att) && typeof att.path === "string" && att.path.trim()).map((att) => att.path.trim()).filter((p) => !text.includes(p));
  const baseText = nonImagePaths.length ? text ? `${text}
${nonImagePaths.map((p) => `[file: ${p}]`).join("\n")}` : nonImagePaths.map((p) => `[file: ${p}]`).join("\n") : text;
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
    imageCache: s.imageCache
  });
  if (vision) {
    return {
      turnText: baseText,
      ...prepared.refs.length ? { turnAttachments: prepared.refs } : {}
    };
  }
  if (prepared.refs.length > 0) {
    const missingPlaceholders = prepared.refs.filter((ref) => !ref.path || !baseText.includes(ref.path)).map(formatImagePlaceholder);
    const turnText = missingPlaceholders.length ? baseText ? `${baseText}
${missingPlaceholders.join("\n")}` : missingPlaceholders.join("\n") : baseText;
    const savedList = prepared.savedPaths.length ? prepared.savedPaths.join(", ") : prepared.refs.map((r) => r.path || r.id).join(", ");
    return {
      turnText,
      noticeText: `this model cannot see images; saved as ${savedList}`
    };
  }
  return { turnText: baseText };
}
function* send(id, textOrInput, attachmentsArg) {
  const s = session(id);
  if (!s.done || s.boundary || s.frozen) throw new Error("session is busy");
  const text = typeof textOrInput === "string" ? textOrInput : typeof textOrInput?.text === "string" ? textOrInput.text : "";
  const rawAttachments = Array.isArray(attachmentsArg) ? attachmentsArg : typeof textOrInput === "object" && textOrInput !== null && Array.isArray(textOrInput.attachments) ? textOrInput.attachments : [];
  const validAttachments = rawAttachments.filter((att) => att && typeof att === "object");
  if (!text && validAttachments.length === 0 || text.length > 32768) {
    throw new Error("invalid message size");
  }
  const compactMatch = validAttachments.length === 0 ? /^\/compact(?:\s+([\s\S]+))?$/i.exec(text.trim()) : null;
  if (compactMatch) {
    try {
      const res = yield* compact(id, compactMatch[1]?.trim() || void 0);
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
    s.history.run
  );
  const rowAttachments = toRowAttachments(turnAttachments);
  const meta = addRow(s, "user", turnText, rowAttachments ? { attachments: rowAttachments } : {});
  s.history.turns.push({
    role: "user",
    content: turnText,
    ...turnAttachments ? { attachments: turnAttachments } : {},
    sourceId: meta.id,
    rowSeq: meta.seq
  });
  if (noticeText) {
    emitWarningEvent(s, noticeText);
  }
  s.deadline = host.unixNowMs() + s.history.profile.budgets.deadlineMs;
  s.candidate = void 0;
  s.roundResult = void 0;
  s.rounds = 0;
  s.tokens = 0;
  s.consecutiveTruncations = 0;
  s.done = false;
  yield* save(s.history);
  if (s.hydration || s.imageHydrationNeeded) return;
  try {
    yield* startRequest(s);
  } catch (e) {
    const isSystemError = e instanceof CompactionError || e instanceof ContextWindowError || e instanceof CallLedgerLimitError;
    yield* stop(s, isSystemError || e instanceof Error ? e.message : String(e), true);
  }
}
function* recordResult(s, call, value, domios = false, effectUnconfirmed = false, process = false) {
  const observed = value && typeof value === "object" ? value : {};
  let resultRowId = "";
  let interrupted = false;
  const finalized = yield* finalizeToolOutcome(s, call, value, {
    domios,
    effectUnconfirmed,
    process,
    onRow: (raw, unconfirmed2) => {
      const displayResult = call.name === "shell" ? formatShellDisplayResult(value, raw) : raw;
      const actuallyInterrupted = Boolean(
        effectUnconfirmed || domios && unconfirmed2 || process && typeof observed.code !== "number"
      );
      const isError = Boolean(observed.error || actuallyInterrupted || typeof observed.code === "number" && observed.code !== 0);
      const finalStatus = actuallyInterrupted ? "unknown" : isError ? "failed" : "completed";
      resolveToolCallStatus(s, call.id, finalStatus);
      const meta = addRow(s, "tool_result", displayResult, {
        toolId: call.id,
        toolResult: displayResult,
        ...typeof observed.code === "number" ? { toolExitCode: observed.code } : {},
        toolError: isError,
        ...actuallyInterrupted ? { toolInterrupted: true } : {},
        toolStatus: finalStatus
      });
      resultRowId = meta.id;
      interrupted = actuallyInterrupted;
      return meta;
    }
  });
  if (finalized.confirmedNative) s.candidate = { callId: call.id, resultId: resultRowId };
  else if (resultRowId && !interrupted) s.roundResult = { callId: call.id, resultId: resultRowId };
}
function recordRefusedCalls(s, calls, reason) {
  const raw = JSON.stringify({ error: reason });
  for (const call of calls) {
    resolveToolCallStatus(s, call.id, "failed");
    const meta = addRow(s, "tool_result", raw, {
      toolId: call.id,
      toolResult: raw,
      toolError: true,
      toolStatus: "failed"
    });
    s.history.turns.push({ role: "tool", toolCallId: call.id, content: raw, sourceId: meta.id, rowSeq: meta.seq });
  }
}
function* pump(id) {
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
    if (s.retryAt !== void 0) {
      if (host.unixNowMs() < s.retryAt) return;
      s.retryAt = void 0;
      yield* startRequest(s);
      return;
    }
    if (s.request) {
      const current = s.request;
      const pollResult = yield* ioValue({ op: "fetchStreamPoll", job: current.job });
      if (pollResult.status && (pollResult.status < 200 || pollResult.status >= 300)) {
        const rejected = current.rejected ?? (current.rejected = { status: pollResult.status, body: "" });
        rejected.body = headUnits(rejected.body + (pollResult.chunks ?? []).join(""), REJECTION_BODY_CHARS);
        if (!pollResult.done && !pollResult.error && rejected.body.length < REJECTION_BODY_CHARS) return;
        const malformed = malformedBodyRejection(rejected.status, rejected.body);
        const overflow = malformed ? null : contextOverflowRejection(rejected.status, rejected.body);
        host.log(
          "debug",
          `[rotterdom.stream] http_${rejected.status}${malformed ? " malformed_request" : overflow ? " context_overflow" : ""}`
        );
        if (malformed && !current.repaired) {
          yield* ioValue({ op: "fetchStreamClose", job: current.job });
          dropRequest(s);
          abandonProvisional(s, current.provisional);
          emitWarningEvent(
            s,
            `The model server could not parse the request (HTTP ${rejected.status}); retrying once with its text repaired.`
          );
          yield* startRequest(s, true);
          return;
        }
        throw new StreamInterrupted(
          `http_${rejected.status}`,
          malformed ? `The model server could not parse the request (HTTP ${rejected.status}), even after one retry with its text repaired.` : overflow ? formatContextOverflowReason(overflow) : void 0,
          void 0,
          malformed || overflow !== null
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
          void 0,
          pollResult.error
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
        yield* ioValue({ op: "fetchStreamClose", job: current.job });
        dropRequest(s);
        s.transientRetries = 0;
        try {
          yield* recordAssistantCompletion(s, {
            turn: { role: "assistant", content: truncated.content },
            tokens: truncated.tokens,
            usage: truncated.usage
          });
        } catch (err) {
          abandonProvisional(s, current.provisional);
          throw err;
        }
        const outTokens2 = truncated.usage?.output ?? 0;
        const elapsedMs2 = host.unixNowMs() - (current.firstTokenAt ?? current.startedAt);
        if (outTokens2 > 0 && elapsedMs2 >= 20) {
          s.genTokens = (s.genTokens ?? 0) + outTokens2;
          s.genMs = (s.genMs ?? 0) + elapsedMs2;
        }
        const effectiveLimit = effectiveOutputLimit(current.maxOutputTokens, truncated.usage);
        const attempt = (s.consecutiveTruncations ?? 0) + 1;
        s.consecutiveTruncations = attempt;
        if (attempt > MAX_CONSECUTIVE_TRUNCATIONS) {
          abandonProvisional(s, current.provisional);
          yield* stop(
            s,
            `Response hit the output token limit (${effectiveLimit} tokens) ${attempt} consecutive times (recovery limit: ${MAX_CONSECUTIVE_TRUNCATIONS}); split large edits or outputs into smaller steps.`,
            true
          );
          return;
        }
        if (truncated.calls.length > 0) {
          const syntheticWithSlot = buildSyntheticTruncatedCalls(
            truncated.calls,
            current.scope,
            collectKnownCallIds(s.history)
          );
          const toolErrorText = truncatedToolErrorText(effectiveLimit);
          const rawToolError = JSON.stringify({ error: toolErrorText });
          if (syntheticWithSlot.length > 0) {
            if (current.row === void 0) {
              const meta = addRow(s, "assistant", truncated.content);
              current.row = s.rows.length - 1;
              current.rowSeq = meta.seq;
            }
            const replyId2 = s.rows[current.row].id;
            const syntheticCalls = syntheticWithSlot.map((item) => item.call);
            s.history.turns.push({
              role: "assistant",
              content: truncated.content,
              toolCalls: syntheticCalls,
              sourceId: replyId2,
              rowSeq: current.rowSeq
            });
            const provisional2 = current.provisional ?? {};
            const usedProvisional = /* @__PURE__ */ new Set();
            for (const item of syntheticWithSlot) {
              const provId = provisional2[item.slotIndex];
              const at = provId ? s.rows.findIndex((entry) => entry.id === provId) : -1;
              const fields = {
                toolId: item.call.id,
                toolName: item.call.name,
                toolArgs: item.call.arguments,
                toolInput: {},
                toolStatus: "failed",
                replyId: replyId2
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
            for (const rowId of Object.values(provisional2)) {
              if (usedProvisional.has(rowId)) continue;
              const at = s.rows.findIndex((entry) => entry.id === rowId);
              if (at >= 0 && s.rows[at].toolStatus === "running") {
                s.rows[at].toolStatus = "abandoned";
                s.revisions[at] = ++s.revision;
              }
            }
            for (const call2 of syntheticCalls) {
              const meta = addRow(s, "tool_result", rawToolError, {
                toolId: call2.id,
                toolResult: rawToolError,
                toolError: true,
                toolStatus: "failed"
              });
              s.history.turns.push({
                role: "tool",
                toolCallId: call2.id,
                content: rawToolError,
                sourceId: meta.id,
                rowSeq: meta.seq
              });
            }
            const callLabel = syntheticCalls.map((c) => c.name).join(", ");
            emitWarningEvent(
              s,
              `Tool call (${callLabel}) hit the output token limit (${effectiveLimit} tokens) and was not executed; continuing automatically (${attempt}/${MAX_CONSECUTIVE_TRUNCATIONS}).`
            );
          } else {
            abandonProvisional(s, current.provisional);
            if (truncated.content) {
              if (current.row === void 0) {
                const meta = addRow(s, "assistant", truncated.content);
                current.row = s.rows.length - 1;
                current.rowSeq = meta.seq;
              }
              s.history.turns.push({
                role: "assistant",
                content: truncated.content,
                sourceId: s.rows[current.row].id,
                rowSeq: current.rowSeq
              });
            }
            const seq = s.history.nextRow ?? 0;
            s.history.nextRow = seq + 1;
            s.history.turns.push({
              role: "user",
              content: toolErrorText,
              synthetic: true,
              rowSeq: seq
            });
            emitWarningEvent(
              s,
              `Tool call hit the output token limit (${effectiveLimit} tokens) and was not executed; continuing automatically (${attempt}/${MAX_CONSECUTIVE_TRUNCATIONS}).`
            );
          }
        } else if (truncated.content) {
          if (current.row === void 0) {
            const meta = addRow(s, "assistant", truncated.content);
            current.row = s.rows.length - 1;
            current.rowSeq = meta.seq;
          }
          s.history.turns.push({
            role: "assistant",
            content: truncated.content,
            sourceId: s.rows[current.row].id,
            rowSeq: current.rowSeq
          });
          emitWarningEvent(
            s,
            `Response reached the output token limit (${effectiveLimit} tokens); continuing automatically (${attempt}/${MAX_CONSECUTIVE_TRUNCATIONS}).`
          );
          const seq = s.history.nextRow ?? 0;
          s.history.nextRow = seq + 1;
          s.history.turns.push({
            role: "user",
            content: TRUNCATED_TEXT_CONTINUE_PROMPT,
            synthetic: true,
            rowSeq: seq
          });
        } else {
          abandonProvisional(s, current.provisional);
          emitWarningEvent(
            s,
            `Response hit the output token limit (${effectiveLimit} tokens) before visible output; retrying automatically (${attempt}/${MAX_CONSECUTIVE_TRUNCATIONS}).`
          );
          const seq = s.history.nextRow ?? 0;
          s.history.nextRow = seq + 1;
          s.history.turns.push({
            role: "user",
            content: truncatedReasoningRetryPrompt(effectiveLimit),
            synthetic: true,
            rowSeq: seq
          });
        }
        yield* save(s.history);
        yield* startRequest(s);
        return;
      }
      let completed;
      try {
        completed = current.stream.result();
      } catch {
        host.log("debug", `[rotterdom.response] parser=refused finish=${summary.finish} calls=${summary.calls}`);
        throw new StreamInterrupted("incomplete_response");
      }
      host.log("debug", `[rotterdom.response] parser=accepted finish=${summary.finish} calls=${summary.calls}`);
      yield* ioValue({ op: "fetchStreamClose", job: current.job });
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
      if (current.row === void 0) {
        const meta = addRow(s, "assistant", turn.content);
        current.row = s.rows.length - 1;
        current.rowSeq = meta.seq;
      }
      const replyId = s.rows[current.row].id;
      turn.sourceId = replyId;
      turn.rowSeq = current.rowSeq;
      s.history.turns.push(turn);
      s.calls = [...turn.toolCalls || []];
      const provisional = current.provisional ?? {};
      const slots = Object.keys(provisional).map(Number).sort((a, b) => a - b);
      const reuse = slots.length === s.calls.length;
      s.calls.forEach((call2, index) => {
        const parsedInput = JSON.parse(call2.arguments);
        const fields = {
          toolId: call2.id,
          toolName: call2.name,
          toolArgs: call2.arguments,
          toolInput: parsedInput,
          ...toolPresentation(call2.name, parsedInput),
          toolStatus: "pending",
          replyId
        };
        const at = reuse ? s.rows.findIndex((entry) => entry.id === provisional[slots[index]]) : -1;
        if (at >= 0) {
          Object.assign(s.rows[at], { content: call2.arguments, ...fields });
          s.revisions[at] = ++s.revision;
          call2.sourceId = s.rows[at].id;
        } else {
          call2.sourceId = row(s, "tool_call", call2.arguments, fields);
        }
      });
      if (!reuse) abandonProvisional(s, provisional);
      yield* save(s.history);
      if (!s.calls.length) {
        if (s.forceCompact) {
          const queued = s.forceCompact;
          s.forceCompact = void 0;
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
            ...queued.instructions ? { instructions: queued.instructions } : {},
            onHistoryCommit: (next, events) => {
              s.history = next;
              emitCommittedEvents(s, events);
            },
            onTokensSpent: (spent) => {
              s.tokens += spent;
            }
          });
        }
        s.done = true;
        return;
      }
    }
    if (s.execution) {
      const pending = s.execution;
      const polled = yield* ioValue({ op: "execPoll", job: pending.job });
      if (!polled.done) {
        liveOutput(s, pending, polled);
        return;
      }
      yield* ioValue({ op: "execClose", job: pending.job });
      s.execution = void 0;
      if (pending.live !== void 0) liveOutput(s, { ...pending, live: void 0 }, {}, true);
      yield* recordResult(s, pending.call, polled, pending.domios, false, true);
    }
    const call = s.calls.shift();
    if (call) {
      const protectedIds = new Set(s.calls.map((queued) => queued.id));
      let step;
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
          isError = Boolean(parsed && typeof parsed === "object" && (parsed.error || typeof parsed.code === "number" && parsed.code !== 0));
        } catch {
        }
        const finalStatus = isError ? "failed" : "completed";
        resolveToolCallStatus(s, call.id, finalStatus);
        const meta = addRow(s, "tool_result", step.raw, {
          toolId: call.id,
          toolResult: step.raw,
          toolError: isError,
          toolStatus: finalStatus
        });
        s.history.turns.push({ role: "tool", toolCallId: call.id, content: step.raw, sourceId: meta.id, rowSeq: meta.seq });
        s.roundResult = { callId: call.id, resultId: meta.id };
        yield* save(s.history);
      } else if (step.kind === "pending") {
        host.log("debug", "[rotterdom.executor] process_started=1");
        s.execution = { job: step.jobId, call, domios: step.domios };
        resolveToolCallStatus(s, call.id, "running");
      } else {
        yield* recordResult(s, call, step.value, false, step.effectUnconfirmed, false);
      }
      return;
    }
    const boundaryAt = s.candidate ?? s.roundResult;
    if (!s.execution && boundaryAt && s.history.profile.ownTab) {
      yield* pauseForResult(s, boundaryAt.callId, boundaryAt.resultId);
      s.candidate = void 0;
      s.roundResult = void 0;
      return;
    }
    if (!s.execution) {
      s.candidate = void 0;
      s.roundResult = void 0;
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
        true
      );
    } else if (e instanceof CompactionError || e instanceof ContextWindowError || e instanceof CallLedgerLimitError) {
      yield* stop(s, e.message, true);
    } else {
      yield* stop(s, e instanceof Error ? e.message : String(e), true);
    }
  }
}
function pollSync(s, cursor) {
  const index = cursor == null ? 0 : Number(cursor);
  if (!Number.isInteger(index) || index < 0 || index > s.revision) throw new Error("invalid cursor");
  return { messages: s.rows.filter((_, i) => s.revisions[i] > index), cursor: String(s.revision), done: s.done };
}
function poll(id, cursor) {
  const s = session(id);
  if (!s.hydration && !s.imageHydrationNeeded) return pollSync(s, cursor);
  return (function* () {
    try {
      yield* advanceSessionHydration(s);
      s.hydrationPollErrorLogged = void 0;
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      if (s.hydrationPollErrorLogged !== msg) {
        s.hydrationPollErrorLogged = msg;
        try {
          host.log("warn", `[rotterdom.history] background hydration failed during poll: ${msg}`);
        } catch {
        }
      }
    }
    return pollSync(s, cursor);
  })();
}
function* cancelTurn(id) {
  const s = session(id);
  if (s.frozen) return { cancelled: false };
  if (s.done && !s.execution && !s.request) return { cancelled: false };
  if (s.execution) resolveToolCallStatus(s, s.execution.call.id, "unknown");
  for (const queued of s.calls) resolveToolCallStatus(s, queued.id, "abandoned");
  yield* stop(s, "Turn cancelled by owner.", true);
  return { cancelled: true };
}
function* close(id) {
  const s = session(id);
  s.hydration = void 0;
  s.hydratingInFlight = void 0;
  s.imageHydrationNeeded = false;
  if (s.frozen) yield* cancel(s);
  else if (!s.done) yield* stop(s, "Turn cancelled; uncertain calls will not replay.");
  sessions.delete(id);
  forget(id);
  return { sessionId: id, processExited: true };
}
function sessionEndpoints(s) {
  return s.allEndpoints?.length ? s.allEndpoints : [s.endpoint];
}
function info(id) {
  const s = session(id);
  const cached = cachedDiscoveredContextWindow(s.endpoint, s.history.profile.model, s.allEndpoints);
  const effectiveDiscovered = cached !== void 0 ? cached : s.contextWindow;
  const resolved = resolveContextSettings(s.history.profile, s.endpoint, effectiveDiscovered);
  const tokensPerSec = s.genTokens && s.genMs && s.genMs >= 20 ? s.genTokens / (s.genMs / 1e3) : void 0;
  const context = buildTurnContext(s.history.occupancy, resolved, tokensPerSec);
  const endpoints = sessionEndpoints(s);
  const sharedCount = endpoints.filter(
    (e) => e.kind !== "decision_only" && isModelDeclaredOnEndpoint(e, s.history.profile.model)
  ).length;
  const reportedModel = sharedCount > 1 ? `${s.endpoint.id}/${s.history.profile.model}` : s.history.profile.model;
  return {
    model: reportedModel,
    ...context ? { context } : {}
  };
}
function completedUsage(id) {
  return (session(id).history.usage ?? []).slice(-COMPLETED_USAGE_LIMIT);
}
function* setModel(id, rawModel) {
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
      const matched = restModel ? endpoints.find((e) => e.id === candidateEndpoint) : void 0;
      if (matched) {
        targetEndpoint = matched;
        model = restModel;
      }
    }
  }
  if (!isModelDeclaredOnEndpoint(targetEndpoint, model)) {
    const owner = endpoints.find(
      (e) => typeof e.baseUrl === "string" && Array.isArray(e.models) && e.kind !== "decision_only" && isModelDeclaredOnEndpoint(e, model)
    );
    if (owner) targetEndpoint = owner;
  }
  assertChatCapableEndpoint(targetEndpoint, model);
  if (!isModelDeclaredOnEndpoint(targetEndpoint, model)) {
    throw new Error("model is not configured on this endpoint");
  }
  assertModelChatCapable(targetEndpoint, model);
  const nextProfile = { ...s.history.profile, model, endpoint: targetEndpoint.id };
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
function inboundBoundary2(id) {
  return inboundBoundary(session(id));
}
function publishConsumed(s, receipt2) {
  if (receipt2.state !== "consumed") return receipt2;
  const pending = [];
  for (const id of receipt2.sendIds) {
    if (s.rows.some((entry) => entry.id === id)) continue;
    const turn = s.history.turns.find((t) => t.role === "user" && t.sourceId === id);
    if (!turn) {
      host.log("warn", `[rotterdom.inbound] receipt ${receipt2.boundaryId} has no persisted user turn for ${id}`);
      return { ...receipt2, state: "unknown" };
    }
    pending.push(turn);
  }
  let minSeq;
  for (const turn of pending) {
    const id = turn.sourceId;
    if (turn.rowSeq !== void 0) {
      minSeq = minSeq === void 0 ? turn.rowSeq : Math.min(minSeq, turn.rowSeq);
    }
    const rowAttachments = toRowAttachments(turn.attachments);
    row(s, "user", turn.content, {
      id,
      ...turn.rowSeq !== void 0 ? { seq: turn.rowSeq } : {},
      ...rowAttachments ? { attachments: rowAttachments } : {}
    });
  }
  if (minSeq !== void 0 && s.history.events?.length) {
    const recentEvents = s.history.events.filter((e) => e.seq >= minSeq);
    if (recentEvents.length) emitCommittedEvents(s, recentEvents);
  }
  return receipt2;
}
function* consumeInboundBoundary2(id, request2) {
  const s = session(id);
  const receipt2 = yield* consumeInboundBoundary(s, request2, function* (claims, startSeq, run) {
    let seq = startSeq;
    const turns = [];
    const events = [];
    for (const claim2 of claims) {
      const prepared = yield* prepareUserTurnInput(s, claim2.text, claim2.attachments ?? [], run);
      const turnSeq = seq++;
      turns.push({
        role: "user",
        content: prepared.turnText,
        ...prepared.turnAttachments ? { attachments: prepared.turnAttachments } : {},
        sourceId: claim2.sendId,
        rowSeq: turnSeq
      });
      if (prepared.noticeText) {
        const noticeSeq = seq++;
        events.push({
          id: `row_${s.history.id}_${noticeSeq}`,
          type: "system",
          content: prepared.noticeText,
          systemSubtype: "warning",
          seq: noticeSeq
        });
      }
    }
    return { turns, events, nextRowSeq: seq };
  });
  return publishConsumed(s, receipt2);
}
function* inboundBoundaryStatus2(id, boundaryId) {
  const s = session(id);
  const receipt2 = yield* inboundBoundaryStatus(s, boundaryId);
  return publishConsumed(s, receipt2);
}
function* setSessionPrompt(id, promptSettings) {
  const s = session(id);
  if (!s.done || s.boundary || s.frozen) throw new Error("prompt changes require an idle session");
  if (Object.keys(promptSettings).some((key) => !["customPrompt", "promptMode"].includes(key))) {
    throw new Error("only the custom prompt layer is replaceable");
  }
  const next = { ...s.history, profile: withPromptSettings(s.history.profile, promptSettings) };
  yield* save(next);
  s.history = next;
}

// rotterdom/src/agent.ts
var runs = /* @__PURE__ */ new Map();
function* finish(runId, result) {
  const run = runs.get(runId);
  run.history.taskResult = result;
  try {
    yield* save(run.history);
  } finally {
    runs.delete(runId);
    forget(run.history.id);
  }
  return result;
}
function* abortAgentTask(runId) {
  const run = runs.get(runId);
  if (!run) return;
  run.cancelled = true;
  for (const job of run.jobs) {
    yield* ioValue({ op: "execClose", job });
  }
  recoverLoopHistory(run.history);
  yield* finish(runId, { status: "cancelled", output: null, error: "unfinished tool effects are unconfirmed" });
}
function* runAgentTask(input) {
  if (!/^[A-Za-z0-9_-]{1,100}$/.test(input.runId) || !input.task || input.task.length > 32768 || input.input.length > 32768) {
    throw new Error("invalid agent task");
  }
  let revisions = {};
  try {
    revisions = yield* loadProfileRevisions();
  } catch {
    revisions = {};
  }
  const selected = resolve({ id: input.profile, revisions });
  assertChatCapableEndpoint(selected.endpoint, selected.profile.model);
  assertModelChatCapable(selected.endpoint, selected.profile.model);
  const profile = {
    ...selected.profile,
    ownTab: void 0,
    deny: [...selected.profile.deny, "report"],
    budgets: {
      tokens: Math.min(selected.profile.budgets.tokens, input.maxTokens),
      turns: Math.min(selected.profile.budgets.turns, input.maxTurns),
      deadlineMs: Math.min(selected.profile.budgets.deadlineMs, input.timeoutMs)
    }
  };
  for (const budget of Object.values(profile.budgets)) {
    if (!Number.isInteger(budget) || budget <= 0) throw new Error("invalid task budget");
  }
  const allEndpoints = settings().endpoints;
  const contextWindow = yield* resolveEffectiveContextWindow(profile, selected.endpoint, allEndpoints);
  const contextResolvedAtMs = host.unixNowMs();
  const resolved = resolveContextSettings(profile, selected.endpoint, contextWindow);
  assertContextConfiguration(resolved);
  const id = `task_${input.runId}`;
  const previous = yield* load(id);
  if (previous) {
    return previous.taskResult || {
      status: "failed",
      output: null,
      error: "existing task outcome unconfirmed; never replayed"
    };
  }
  const history = createHistory(
    id,
    profile,
    [
      { role: "user", content: input.task },
      ...input.input ? [{ role: "user", content: input.input }] : []
    ],
    1
  );
  const run = {
    history,
    endpoint: selected.endpoint,
    allEndpoints,
    contextWindow,
    contextResolvedAtMs,
    deadline: host.unixNowMs() + profile.budgets.deadlineMs,
    jobs: /* @__PURE__ */ new Set(),
    tokens: 0,
    rounds: 0,
    consecutiveTruncations: 0,
    cancelled: false
  };
  yield* save(history);
  runs.set(input.runId, run);
  const fail = function* (e) {
    return yield* finish(input.runId, { status: "failed", output: null, error: String(e) });
  };
  function* calls(queue) {
    if (run.cancelled) return { status: "cancelled", output: null };
    if (host.unixNowMs() >= run.deadline) {
      return yield* finish(input.runId, { status: "deadline_exceeded", output: null, error: "task deadline exceeded" });
    }
    const call = queue.shift();
    if (!call) return yield* next();
    try {
      const protectedIds = new Set(queue.map((queued) => queued.id));
      const step = yield* claimAndExecuteTool(run, call, protectedIds);
      if (step.kind === "cached") {
        run.history.turns.push({ role: "tool", toolCallId: call.id, content: step.raw });
        yield* save(run.history);
        return yield* calls(queue);
      }
      if (step.kind === "pending") {
        const job = step.jobId;
        run.jobs.add(job);
        return yield* ioThen(
          ioValue({ op: "awaitJob", job }),
          function* (value) {
            run.jobs.delete(job);
            if (run.cancelled) return { status: "cancelled", output: null };
            try {
              yield* finalizeToolOutcome(run, call, value, {
                domios: step.domios,
                effectUnconfirmed: false,
                process: true
              });
              return yield* calls(queue);
            } catch (e) {
              return yield* fail(e);
            }
          }
        );
      }
      yield* finalizeToolOutcome(run, call, step.value, {
        domios: false,
        effectUnconfirmed: step.effectUnconfirmed,
        process: false
      });
      return yield* calls(queue);
    } catch (e) {
      if (e instanceof CallLedgerLimitError) {
        return yield* fail(e.message);
      }
      return yield* fail(e);
    }
  }
  function* next() {
    if (run.cancelled) return { status: "cancelled", output: null };
    if (host.unixNowMs() >= run.deadline) {
      return yield* finish(input.runId, { status: "deadline_exceeded", output: null, error: "task deadline exceeded" });
    }
    try {
      const { opts, scope, maxOutputTokens } = yield* prepareModelRequest(run, false);
      const started = JSON.parse(
        yield* ioEncoded(ioValue({ op: "fetchStart", options: opts }))
      );
      if (!started.jobId) throw new Error(started.error || "request start failed");
      const job = started.jobId;
      run.jobs.add(job);
      return yield* ioThen(
        ioValue({ op: "awaitJob", job }),
        function* (value) {
          run.jobs.delete(job);
          if (run.cancelled) return { status: "cancelled", output: null };
          try {
            if (host.unixNowMs() >= run.deadline) {
              return yield* finish(input.runId, {
                status: "deadline_exceeded",
                output: null,
                error: "task deadline exceeded"
              });
            }
            if (value.error || !value.status || value.status < 200 || value.status >= 300) {
              if (!value.error) {
                const overflow = contextOverflowRejection(value.status, value.body);
                if (overflow) throw new Error(formatContextOverflowReason(overflow));
              }
              throw new Error(value.error || `endpoint HTTP ${value.status}`);
            }
            const truncated = truncatedResponse(value.body || "");
            if (truncated) {
              yield* recordAssistantCompletion(run, {
                turn: { role: "assistant", content: truncated.content },
                tokens: truncated.tokens,
                usage: truncated.usage
              });
              const effectiveLimit = effectiveOutputLimit(maxOutputTokens, truncated.usage);
              const attempt = (run.consecutiveTruncations ?? 0) + 1;
              run.consecutiveTruncations = attempt;
              if (attempt > MAX_CONSECUTIVE_TRUNCATIONS) {
                throw new Error(
                  `Response hit the output token limit (${effectiveLimit} tokens) ${attempt} consecutive times (recovery limit: ${MAX_CONSECUTIVE_TRUNCATIONS}); split large edits or outputs into smaller steps.`
                );
              }
              if (truncated.calls.length > 0) {
                const syntheticCalls = buildSyntheticTruncatedCalls(
                  truncated.calls,
                  scope,
                  collectKnownCallIds(run.history)
                ).map((item) => item.call);
                const toolErrorText = truncatedToolErrorText(effectiveLimit);
                const rawToolError = JSON.stringify({ error: toolErrorText });
                if (syntheticCalls.length > 0) {
                  run.history.turns.push({ role: "assistant", content: truncated.content, toolCalls: syntheticCalls });
                  for (const call of syntheticCalls) {
                    run.history.turns.push({ role: "tool", toolCallId: call.id, content: rawToolError });
                  }
                } else {
                  if (truncated.content) run.history.turns.push({ role: "assistant", content: truncated.content });
                  run.history.turns.push({ role: "user", content: toolErrorText, synthetic: true });
                }
              } else if (truncated.content) {
                run.history.turns.push({ role: "assistant", content: truncated.content });
                run.history.turns.push({ role: "user", content: TRUNCATED_TEXT_CONTINUE_PROMPT, synthetic: true });
              } else {
                run.history.turns.push({ role: "user", content: truncatedReasoningRetryPrompt(effectiveLimit), synthetic: true });
              }
              yield* save(run.history);
              return yield* next();
            }
            const completed = response(value.body || "", scope);
            run.consecutiveTruncations = 0;
            yield* recordAssistantCompletion(run, completed);
            const { turn } = completed;
            run.history.turns.push(turn);
            yield* save(run.history);
            if (turn.toolCalls?.length) return yield* calls([...turn.toolCalls]);
            let output = turn.content;
            try {
              output = JSON.parse(turn.content);
            } catch {
            }
            if (JSON.stringify(output).length > 6e4) throw new Error("task output exceeds limit");
            return yield* finish(input.runId, { status: "done", output });
          } catch (e) {
            return yield* fail(e);
          }
        }
      );
    } catch (e) {
      if (e instanceof CallLedgerLimitError) {
        return yield* fail(e.message);
      }
      return yield* fail(e);
    }
  }
  return yield* next();
}

// rotterdom/src/balance.ts
var DEEPSEEK_HOST = "api.deepseek.com";
var DEEPSEEK_BALANCE_URL = "https://api.deepseek.com/user/balance";
var BALANCE_TTL_MS = 6e4;
var BALANCE_TIMEOUT_MS = 4e3;
var balanceCache = /* @__PURE__ */ new Map();
var balanceGeneration = 0;
function clearBalanceCache() {
  balanceCache.clear();
  balanceGeneration++;
}
function isDeepseekEndpoint(endpoint) {
  const raw = String(endpoint.baseUrl || "").trim();
  if (!raw) return false;
  const match = raw.match(/^https?:\/\/([^/:?#]+)/i);
  return match ? match[1].toLowerCase() === DEEPSEEK_HOST : false;
}
function isBalanceRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function parseDeepseekBalanceCents(response2) {
  if (!response2 || response2.status !== 200 || typeof response2.body !== "string") return null;
  let parsed;
  try {
    parsed = JSON.parse(response2.body);
  } catch {
    return null;
  }
  if (!isBalanceRecord(parsed) || !Array.isArray(parsed.balance_infos)) return null;
  const infos = parsed.balance_infos;
  const usd = infos.find(
    (info2) => isBalanceRecord(info2) && info2.currency === "USD"
  );
  const total = usd?.total_balance;
  if (typeof total !== "string" || !/^-?\d+(?:\.\d+)?$/.test(total)) return null;
  const cents = Math.round(Number(total) * 100);
  return Number.isSafeInteger(cents) ? cents : null;
}
function* readDeepseekEndpointBalance(endpoint) {
  const cacheKey = `${endpoint.id}|${endpoint.secret ?? ""}`;
  const now = host.unixNowMs();
  const cached = balanceCache.get(cacheKey);
  if (cached && now - cached.atMs < BALANCE_TTL_MS) return cached.cents;
  let key = null;
  try {
    key = yield* resolveEndpointKey(endpoint);
  } catch {
    return null;
  }
  if (!key) return null;
  const gen = balanceGeneration;
  let result = null;
  try {
    result = yield* ioThen(
      host.io.fetch({
        url: DEEPSEEK_BALANCE_URL,
        method: "GET",
        headers: { authorization: `Bearer ${key}` },
        timeoutMs: BALANCE_TIMEOUT_MS
      }),
      (reply) => reply
    );
  } catch {
  }
  const cents = parseDeepseekBalanceCents(result);
  if (gen === balanceGeneration) {
    balanceCache.set(cacheKey, { atMs: host.unixNowMs(), cents });
  }
  return cents;
}
function modelIdsOf(endpoint) {
  if (!Array.isArray(endpoint.models)) return [];
  const ids = [];
  for (const entry of endpoint.models) {
    const raw = typeof entry === "string" ? entry : entry && typeof entry === "object" ? entry.id : "";
    const trimmed = String(raw || "").trim();
    if (trimmed && !ids.includes(trimmed)) ids.push(trimmed);
  }
  return ids;
}
function* listModelGroupUsage(endpoints) {
  const out = [];
  const seen = /* @__PURE__ */ new Set();
  const push = (group, cents) => {
    if (!group || seen.has(group)) return;
    seen.add(group);
    out.push({
      group,
      messages: 0,
      input_tokens: 0,
      output_tokens: 0,
      cache_read_tokens: 0,
      cache_write_tokens: 0,
      cost_micros: 0,
      spend_remaining_cents: cents
    });
  };
  for (const endpoint of endpoints) {
    if (!isDeepseekEndpoint(endpoint)) continue;
    const cents = yield* readDeepseekEndpointBalance(endpoint);
    if (cents == null) continue;
    push(endpoint.id, cents);
    for (const modelId of modelIdsOf(endpoint)) push(modelId, cents);
  }
  return out;
}

// rotterdom/src/profileCommands.ts
var byteLength5 = utf8Length;
function applyRevisionPatch(base, stored) {
  const p = stored.patch;
  return {
    ...base,
    revision: stored.revision,
    ...p.displayName !== void 0 ? { displayName: p.displayName } : {},
    ...p.summary !== void 0 ? { summary: p.summary } : {},
    ...p.basePrompt !== void 0 ? { basePrompt: p.basePrompt } : {},
    ...p.systemPrompt !== void 0 ? { systemPrompt: p.systemPrompt } : {},
    ...p.customPrompt !== void 0 ? { customPrompt: p.customPrompt } : {},
    ...p.promptMode !== void 0 ? { promptMode: p.promptMode } : {},
    ...p.readOnly !== void 0 ? { readOnly: p.readOnly } : {},
    ...p.toolPolicy !== void 0 ? { toolPolicy: p.toolPolicy } : {},
    ...p.allow !== void 0 ? { allow: [...p.allow] } : {},
    ...p.deny !== void 0 ? { deny: [...p.deny] } : {},
    ...p.model !== void 0 ? { model: p.model } : {},
    ...p.context !== void 0 ? { context: { ...p.context } } : {},
    ...p.params !== void 0 ? { params: { ...base.params ?? {}, ...p.params } } : {},
    ...p.budgets !== void 0 ? { budgets: { ...base.budgets, ...p.budgets } } : {},
    ...p.targets !== void 0 ? { targets: { ...base.targets ?? {}, ...p.targets } } : {}
  };
}
function sanitizeProfileView(profile) {
  return {
    id: profile.id,
    displayName: profile.displayName,
    summary: profile.summary,
    source: profile.source,
    revision: profile.revision,
    endpoint: profile.endpoint,
    model: profile.model,
    root: profile.root,
    promptMode: profile.promptMode,
    toolPolicy: profile.toolPolicy,
    readOnly: Boolean(profile.readOnly),
    basePrompt: profile.basePrompt ?? bundledHarnessBase().defaultBasePrompt,
    systemPrompt: profile.systemPrompt,
    ...profile.customPrompt !== void 0 ? { customPrompt: profile.customPrompt } : {},
    ...profile.context !== void 0 ? { context: profile.context } : {},
    allow: [...profile.allow],
    deny: [...profile.deny],
    ...profile.params ? { params: { ...profile.params } } : {},
    budgets: { ...profile.budgets },
    ...profile.targets ? { targets: { ...profile.targets } } : {}
  };
}
function* loadMergedProfiles(deps) {
  let revisions = {};
  try {
    revisions = yield* loadProfileRevisions();
  } catch {
    revisions = {};
  }
  const configured = deps.configuredProfiles();
  const byId = /* @__PURE__ */ new Map();
  const endpoints = deps.endpoints();
  const fallbackEndpoint = endpoints[0]?.id ?? "";
  const firstModel = endpoints[0]?.models?.[0];
  const fallbackModel = typeof firstModel === "string" ? firstModel : firstModel?.id ?? "";
  for (const b of bundledProfileDefinitions()) {
    byId.set(b.id, {
      id: b.id,
      displayName: b.displayName,
      summary: b.summary,
      source: "bundled",
      revision: b.revision,
      endpoint: fallbackEndpoint,
      model: fallbackModel,
      root: "",
      ...b.basePrompt !== void 0 ? { basePrompt: b.basePrompt } : {},
      systemPrompt: b.systemPrompt,
      promptMode: b.promptMode,
      ...b.context !== void 0 ? { context: { ...b.context } } : {},
      toolPolicy: b.tools.policy,
      allow: [...b.tools.allow],
      deny: [...b.tools.deny ?? []],
      ...b.readOnly !== void 0 ? { readOnly: b.readOnly } : {},
      budgets: { ...b.budgets },
      ...b.targets ? { targets: { ...b.targets } } : {}
    });
  }
  for (const item of configured) {
    const rev = item.source === "user" ? revisions[item.id] : void 0;
    byId.set(item.id, rev ? applyRevisionPatch(item, rev) : item);
  }
  return [...byId.values()];
}
function buildToolSchemas(offered, deps, pluginVerbs) {
  const builtInNames = offered.filter((n) => deps.knownBuiltIns.has(n));
  const schemas = [...deps.builtInToolSpecs(builtInNames)];
  for (const name of offered) {
    if (deps.knownBuiltIns.has(name)) continue;
    const ref = parseExternalToolRef(name);
    if (ref?.kind === "plugin") {
      schemas.push(externalToolOpenAiSpec(name, pluginVerbs.get(name)));
    }
  }
  return schemas;
}
function* handleProfileCommand(ctx, deps) {
  if (ctx.verb !== "profile") return { error: `unknown command verb: ${ctx.verb}` };
  const sub = ctx.args[0];
  try {
    const profiles = yield* loadMergedProfiles(deps);
    if (sub === "list") {
      if (ctx.args.length !== 1) return { error: "usage: profile list" };
      const items = profiles.map((p) => ({
        id: p.id,
        displayName: p.displayName,
        summary: p.summary,
        source: p.source,
        revision: p.revision,
        editable: p.source === "user",
        promptMode: p.promptMode,
        contextMode: p.context?.mode ?? "compact",
        toolPolicy: p.toolPolicy,
        readOnly: Boolean(p.readOnly),
        endpoint: p.endpoint,
        model: p.model
      }));
      return { result: JSON.stringify({ profiles: items }) };
    }
    if (sub === "show") {
      const id = ctx.args[1];
      if (!id || ctx.args.length !== 2) return { error: "usage: profile show <id>" };
      const profile = profiles.find((p) => p.id === id);
      if (!profile) return { error: `unknown profile: ${id}` };
      const endpoint = deps.endpoints().find((e) => e.id === profile.endpoint);
      const decisionOnly = endpoint ? isDecisionOnlyModel(endpoint, profile.model) : false;
      let rootWritable = false;
      if (profile.root && !decisionOnly) {
        try {
          rootWritable = yield* ioValue({ op: "projectWriteAllowed", root: profile.root });
        } catch {
          rootWritable = false;
        }
      }
      const verbMap = indexPluginVerbs(profile.pluginVerbs);
      const offered = resolveEffectiveTools({
        allow: profile.allow,
        deny: profile.deny,
        toolPolicy: profile.toolPolicy,
        readOnly: profile.readOnly,
        rootWritable,
        decisionOnly,
        knownBuiltIns: deps.knownBuiltIns,
        builtInWriters: deps.builtInWriters,
        domiosMeta: deps.domiosMeta,
        targets: profile.targets,
        pluginVerbs: verbMap
      });
      const preview = deps.composePreview(profile, offered, {
        tabId: ctx.sessionId || "inspect",
        cwd: profile.root || "(unconfigured)"
      });
      const offeredTools2 = buildToolSchemas(offered, deps, verbMap);
      return {
        result: JSON.stringify({
          profile: sanitizeProfileView(profile),
          provenance: {
            source: profile.source,
            revision: profile.revision,
            editable: profile.source === "user"
          },
          prompt: {
            mode: resolvePromptMode(void 0, void 0, profile.promptMode),
            basePrompt: profile.basePrompt ?? bundledHarnessBase().defaultBasePrompt,
            layers: preview.layers
          },
          offeredToolNames: offered,
          offeredTools: offeredTools2
        })
      };
    }
    if (sub === "set") {
      const id = ctx.args[1];
      if (!id || ctx.args.length > 3) return { error: "usage: profile set <id> --from-pad -" };
      const rawBody = ctx.body ?? ctx.args[2];
      if (typeof rawBody !== "string" || !rawBody.trim() || byteLength5(rawBody) > 32768) {
        return { error: "profile set requires a JSON update body (<= 32 KiB)" };
      }
      const profile = profiles.find((p) => p.id === id);
      if (!profile) return { error: `unknown profile: ${id}` };
      let parsedPatch;
      try {
        parsedPatch = JSON.parse(rawBody);
      } catch {
        return { error: "invalid JSON body for profile set" };
      }
      const patch = validateProfileRevisionPatch(profile, parsedPatch, deps.knownBuiltIns);
      if (patch.model !== void 0) {
        const endpoint = deps.endpoints().find((e) => e.id === profile.endpoint);
        if (!endpoint || !isModelDeclaredOnEndpoint(endpoint, patch.model)) {
          return { error: "model is not configured on the profile endpoint" };
        }
        if (isDecisionOnlyModel(endpoint, patch.model)) {
          return { error: "cannot assign decision_only model to a chat profile" };
        }
      }
      const nextRevision = (profile.revision || 1) + 1;
      const updatedAtMs = host.unixNowMs();
      const record = {
        id: profile.id,
        source: "user",
        revision: nextRevision,
        updatedAtMs,
        patch
      };
      yield* saveProfileRevision(record);
      return {
        result: JSON.stringify({
          ok: true,
          id: profile.id,
          source: "user",
          revision: nextRevision,
          updatedAtMs
        })
      };
    }
    return { error: "usage: profile <list|show|set>" };
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
}

// rotterdom/src/plugin.ts
var FORBIDDEN_CONFIG_KEYS = /* @__PURE__ */ new Set(["systemPrompt", "customPrompt", "promptMode", "specialization", "identity"]);
var DOMIOS_TOOL_META = new Map(
  TOOL_SPECS.filter((t) => t.domios).map((t) => [t.name, { effect: t.effect, ...t.target ? { target: t.target } : {} }])
);
function toInspectable(p) {
  return {
    id: p.id,
    displayName: p.name,
    summary: p.summary ?? "",
    source: p.source ?? "user",
    revision: p.revision ?? 1,
    endpoint: p.endpoint,
    model: p.model,
    root: p.root,
    ...p.basePrompt !== void 0 ? { basePrompt: p.basePrompt } : {},
    systemPrompt: p.systemPrompt,
    ...p.customPrompt !== void 0 ? { customPrompt: p.customPrompt } : {},
    promptMode: p.promptMode ?? "normal",
    toolPolicy: p.toolPolicy ?? "default",
    allow: [...p.allow],
    deny: [...p.deny],
    ...p.readOnly !== void 0 ? { readOnly: p.readOnly } : {},
    ...p.context && typeof p.context === "object" ? { context: p.context } : {},
    ...p.pluginVerbs ? { pluginVerbs: [...p.pluginVerbs] } : {},
    ...p.params ? { params: { ...p.params } } : {},
    budgets: { ...p.budgets },
    ...p.targets ? { targets: { ...p.targets } } : {}
  };
}
var plugin_default = defineProviderIo({
  ...decision_default,
  runAgentTask,
  abortAgentTask,
  *openSession(ctx) {
    const config = ctx.config || {};
    if ("systemPrompt" in config) throw new Error("session custom text must use customPrompt");
    for (const key of FORBIDDEN_CONFIG_KEYS) {
      if (key in config) throw new Error(`openSession field '${key}' must be passed at top level, not under config`);
    }
    const opening = ctx;
    if (ctx.mode === "watcher") throw new Error("watcher mode is unsupported");
    if (opening.bindingNonce !== void 0 && (typeof opening.bindingNonce !== "string" || !opening.bindingNonce || opening.bindingNonce.length > 256)) {
      throw new Error("invalid host session binding");
    }
    let revisions = {};
    try {
      revisions = yield* loadProfileRevisions();
    } catch {
      revisions = {};
    }
    const selected = resolve({
      id: config.profile || ctx.preset || config.preset,
      model: ctx.model || config.model,
      customPrompt: opening.customPrompt,
      hostContext: ctx.systemPrompt,
      promptMode: opening.promptMode,
      specialization: opening.specialization,
      identity: opening.identity,
      revisions
    });
    const ownTab = opening.bindingNonce ? { id: opening.identity?.tabId ?? ctx.tabId, bindingNonce: opening.bindingNonce } : void 0;
    const allEndpoints = settings().endpoints;
    return {
      sessionId: yield* open(
        ctx.tabId,
        selected.profile,
        selected.endpoint,
        "auto",
        ownTab,
        {
          ...opening.customPrompt !== void 0 ? { customPrompt: opening.customPrompt } : {},
          ...opening.promptMode !== void 0 ? { promptMode: opening.promptMode } : {}
        },
        allEndpoints
      )
    };
  },
  sendMessage: send,
  compactSession: compact,
  pump,
  poll,
  historyPage,
  cancelTurn,
  closeSession: close,
  sessionInfo: info,
  completedUsage,
  inboundBoundary: inboundBoundary2,
  consumeInboundBoundary: consumeInboundBoundary2,
  inboundBoundaryStatus: inboundBoundaryStatus2,
  setSessionPrompt,
  setModel,
  *listModels() {
    const s = settings();
    return yield* listPluginModels(s.endpoints);
  },
  *modelGroupUsage() {
    const s = settings();
    return yield* listModelGroupUsage(s.endpoints);
  },
  listPresets() {
    return settings().profiles.map((p) => ({
      id: p.id,
      name: p.name,
      ...p.summary ? { description: p.summary } : {}
    }));
  },
  *onAgentCommand(ctx) {
    return yield* handleProfileCommand(ctx, {
      endpoints: () => settings().endpoints,
      configuredProfiles: () => settings().profiles.map(toInspectable),
      knownBuiltIns: BUILTIN_TOOL_NAMES,
      builtInWriters: BUILTIN_WRITER_NAMES,
      domiosMeta: DOMIOS_TOOL_META,
      builtInToolSpecs: (names) => openAiTools(names),
      composePreview: (inspectable, offered, identity) => {
        const previewProfile = {
          id: inspectable.id,
          name: inspectable.displayName,
          summary: inspectable.summary,
          source: inspectable.source,
          revision: inspectable.revision,
          endpoint: inspectable.endpoint,
          model: inspectable.model,
          root: inspectable.root,
          ...inspectable.basePrompt !== void 0 ? { basePrompt: inspectable.basePrompt } : {},
          systemPrompt: inspectable.systemPrompt,
          ...inspectable.customPrompt !== void 0 ? { customPrompt: inspectable.customPrompt } : {},
          promptMode: inspectable.promptMode,
          toolPolicy: inspectable.toolPolicy,
          allow: inspectable.allow,
          deny: inspectable.deny,
          ...inspectable.readOnly !== void 0 ? { readOnly: inspectable.readOnly } : {},
          ...inspectable.context !== void 0 ? { context: inspectable.context } : {},
          ...inspectable.pluginVerbs ? { pluginVerbs: [...inspectable.pluginVerbs] } : {},
          ...inspectable.params ? { params: inspectable.params } : {},
          budgets: inspectable.budgets,
          ...inspectable.targets ? { targets: inspectable.targets } : {},
          identity
        };
        const composed = composedPrompt(previewProfile, offered);
        return {
          mode: previewProfile.promptMode ?? "normal",
          text: composed.text,
          layers: composed.layers
        };
      }
    });
  },
  __test: defineProviderIo(
    {
      permitted,
      offeredTools,
      relativePath,
      inside,
      edited,
      globPattern,
      request,
      response,
      callSignature,
      claim,
      complete,
      createHistory,
      digestCallSignature,
      recover,
      decodeHistoryLog,
      decodeTranscript,
      encodeHistoryLog: (history) => encodeHistoryLog(history).text,
      HISTORY_VERSION,
      HISTORY_SEGMENT_BYTES,
      HISTORY_REWRITE_SEGMENT_BYTES,
      HISTORY_CONTEXT_LOAD_BYTES,
      HISTORY_FIRST_PAGE_ROWS,
      HISTORY_LOAD_IO_BUDGET,
      HISTORY_PAGE_IO_BUDGET,
      HistoryIoBudgetError,
      partialJsonObject,
      LEDGER_RECENT_LIMIT,
      CALL_FINGERPRINT_LIMIT,
      INBOUND_CLAIM_LIMIT,
      INBOUND_RECEIPT_LIMIT,
      RELEASED_RECEIPTS_KEPT,
      DEFAULT_MAX_OUTPUT_TOKENS,
      ELIDED_TOOL_MARKER_PREFIX,
      MAX_COMPACTION_INPUT_TOKENS,
      MAX_CONSECUTIVE_TRUNCATIONS,
      resolveContextWindow,
      resolveContextSettings,
      resolveMaxOutputTokens,
      buildTurnContext,
      buildWireTurns,
      computeCompactionInputBudget,
      estimateRequestPromptTokens,
      formatTurnsForSummaryBounded,
      groupAtomicTurns,
      planCompactionPartition,
      planLimitedWindow,
      finishToolCalls,
      openAiMessage,
      toolCallScope,
      dropTurnImageParts,
      propsUrlForEndpoint,
      parseEndpointPropsVision,
      resolveModelVision,
      formatStatusLine,
      truncateMiddle,
      shrinkShellValue,
      spillText,
      composedPrompt,
      TOOL_SPECS,
      predefinedProfiles,
      domiosCommand,
      nativeOutcome,
      listCatalog,
      clearCatalogCache,
      isDeepseekEndpoint,
      parseDeepseekBalanceCents,
      listModelGroupUsage,
      clearBalanceCache
    },
    () => host.io
  )
}, () => host.io);
