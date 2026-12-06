import { stateDir } from "../../shared/src/host-paths";
import type { HostIoSteps } from "@codeterm/plugin-sdk";
import bundledData from "./profiles.data.json";

export type PromptMode = "normal" | "full_custom";
export type ToolPolicy = "default" | "exclusive";
export type SpecializationSource = "bundled" | "team" | `plugin:${string}`;
export type ProfileSource = SpecializationSource | "user";

/** Host-supplied identity facts for Layer 1 (mirrors @codeterm/plugin-sdk ctx.identity). */
export interface SessionIdentity {
  tabId: string;
  teamId?: string;
  cwd: string;
  role?: string;
}

/** Sieve-aligned context management slot (mirrors @codeterm/plugin-sdk SpecializationContext). */
export interface SpecializationContext {
  mode: "compact" | "limited";
  windowTokens?: number;
  compactThreshold?: number;
  reserveOutputTokens?: number;
  keepRecentTurns?: number;
  pinnedState?: string;
  pinInitialUserTurn?: boolean;
}

export interface SpecializationTools {
  policy: ToolPolicy;
  allow: string[];
  deny?: string[];
}

export interface ExternalToolParam {
  type: "string" | "number" | "boolean";
  description?: string;
  required?: boolean;
  flag?: string;
}

export interface PluginVerbDescriptor {
  pluginId: string;
  verb: string;
  description?: string;
  readOnly?: boolean;
  stdin?: boolean;
  parameters?: Record<string, ExternalToolParam>;
}

/**
 * Host-validated specialization descriptor delivered via top-level `openSession(ctx.specialization)`.
 * Strict deny_unknown_fields, camelCase on the wire.
 */
export interface SessionSpecialization {
  id: string;
  harness: string;
  source: SpecializationSource;
  revision: number;
  displayName: string;
  summary: string;
  basePrompt?: string;
  promptMode?: PromptMode;
  context?: SpecializationContext;
  tools: SpecializationTools;
  pluginVerbs?: readonly (string | PluginVerbDescriptor)[];
}

export interface BundledHarnessBase {
  defaultBasePrompt: string;
  toolGuidance: {
    withTools: string;
    withoutTools: string;
    readFile: string;
    writeOrEdit: string;
    shell: string;
    domios: string;
    external: string;
  };
}

export interface BundledProfileDefinition {
  id: string;
  displayName: string;
  summary: string;
  harness: string;
  source: "bundled";
  revision: number;
  promptMode: PromptMode;
  readOnly?: boolean;
  basePrompt?: string;
  systemPrompt: string;
  tools: SpecializationTools;
  budgets: { tokens: number; turns: number; deadlineMs: number };
  targets?: { tabs?: string[]; plans?: string[]; blueprints?: string[]; providers?: string[]; memoryAreas?: string[] };
}

export interface StoredProfileRevision {
  id: string;
  source: "user";
  revision: number;
  updatedAtMs: number;
  patch: EditableProfilePatch;
}

export interface EditableProfilePatch {
  displayName?: string;
  summary?: string;
  basePrompt?: string;
  systemPrompt?: string;
  customPrompt?: string;
  promptMode?: PromptMode;
  readOnly?: boolean;
  toolPolicy?: ToolPolicy;
  allow?: string[];
  deny?: string[];
  model?: string;
  context?: SpecializationContext;
  params?: { temperature?: number; top_p?: number; seed?: number; enable_thinking?: boolean };
  budgets?: { tokens?: number; turns?: number; deadlineMs?: number };
  targets?: { tabs?: string[]; plans?: string[]; blueprints?: string[]; providers?: string[]; memoryAreas?: string[] };
}

export type ExternalToolRef =
  | { kind: "plugin"; pluginId: string; verb: string; toolName: string }
  | { kind: "blueprint"; ref: string; toolName: string }
  | { kind: "mcp"; name: string; toolName: string };

const ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const BUILTIN_TOOL_RE = /^[a-z][a-z0-9_]{0,63}$/;
const PLUGIN_TOOL_RE = /^plugin:([a-z0-9][a-z0-9_-]{0,63}):([a-z0-9][a-z0-9_-]{0,63})$/;
const BLUEPRINT_TOOL_RE = /^blueprint:([a-z0-9][a-z0-9_.:/-]{0,127})$/;
const MCP_TOOL_RE = /^mcp:([a-z0-9][a-z0-9_.:-]{0,127})$/;
const PLUGIN_SOURCE_RE = /^plugin:([a-z0-9][a-z0-9_-]{0,63})$/;
const PARAM_NAME_RE = /^[a-zA-Z_][a-zA-Z0-9_-]{0,63}$/;
const FLAG_NAME_RE = /^--[a-z0-9][a-z0-9-]{0,63}$/;
const SECRET_FIELD_RE = /(?:^|_)secret(?:$|s?$)|apikey|api_key|password|authorization|credential|(?:^|auth|access|bearer|api|refresh|secret)_?token$/i;

const SPECIALIZATION_KEYS = new Set([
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
  "pluginVerbs",
]);
const CONTEXT_KEYS = new Set([
  "mode",
  "windowTokens",
  "compactThreshold",
  "reserveOutputTokens",
  "keepRecentTurns",
  "pinnedState",
  "pinInitialUserTurn",
]);
const TOOLS_KEYS = new Set(["policy", "allow", "deny"]);
const IDENTITY_KEYS = new Set(["tabId", "teamId", "cwd", "role"]);
const EDITABLE_PATCH_KEYS = new Set([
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
  "targets",
]);

const byteLength = (text: string): number => unescape(encodeURIComponent(text)).length;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function assertAllowedKeys(obj: Record<string, unknown>, allowed: ReadonlySet<string>, label: string): void {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) throw new Error(`unknown ${label} field: ${key}`);
  }
}

export function bundledHarnessBase(): BundledHarnessBase {
  return bundledData.harnessBase;
}

export function bundledProfileDefinitions(): BundledProfileDefinition[] {
  return bundledData.profiles.map((p) => ({
    ...p,
    source: "bundled" as const,
    promptMode: p.promptMode as PromptMode,
    tools: {
      policy: p.tools.policy as ToolPolicy,
      allow: [...p.tools.allow],
      deny: [...(p.tools.deny ?? [])],
    },
    budgets: { ...p.budgets },
    ...(p.targets
      ? {
          targets: Object.fromEntries(
            Object.entries(p.targets).map(([k, v]) => [k, [...v]]),
          ) as BundledProfileDefinition["targets"],
        }
      : {}),
  }));
}

export function parseExternalToolRef(name: string): ExternalToolRef | null {
  const plugin = PLUGIN_TOOL_RE.exec(name);
  if (plugin) return { kind: "plugin", pluginId: plugin[1], verb: plugin[2], toolName: name };
  const bp = BLUEPRINT_TOOL_RE.exec(name);
  if (bp) return { kind: "blueprint", ref: bp[1], toolName: name };
  const mcp = MCP_TOOL_RE.exec(name);
  if (mcp) return { kind: "mcp", name: mcp[1], toolName: name };
  return null;
}

export function isValidToolEntry(name: string, allowWildcard = false): boolean {
  if (typeof name !== "string" || !name) return false;
  if (allowWildcard && name === "*") return true;
  return BUILTIN_TOOL_RE.test(name) || parseExternalToolRef(name) !== null;
}

export function isValidProfileSource(source: unknown): source is ProfileSource {
  if (typeof source !== "string") return false;
  return source === "bundled" || source === "user" || source === "team" || PLUGIN_SOURCE_RE.test(source);
}

export function isValidSpecializationSource(source: unknown): source is SpecializationSource {
  if (typeof source !== "string") return false;
  return source === "bundled" || source === "team" || PLUGIN_SOURCE_RE.test(source);
}

export function validateSessionIdentity(raw: unknown): SessionIdentity {
  if (!isPlainObject(raw)) throw new Error("invalid session identity");
  assertAllowedKeys(raw, IDENTITY_KEYS, "identity");
  if (typeof raw.tabId !== "string" || !raw.tabId || raw.tabId.length > 256 || /[\x00-\x1f]/.test(raw.tabId)) {
    throw new Error("invalid identity tabId");
  }
  if (typeof raw.cwd !== "string" || !raw.cwd || byteLength(raw.cwd) > 4096 || /[\x00-\x1f]/.test(raw.cwd)) {
    throw new Error("invalid identity cwd");
  }
  if (raw.teamId !== undefined && (typeof raw.teamId !== "string" || !raw.teamId || raw.teamId.length > 256 || /[\x00-\x1f]/.test(raw.teamId))) {
    throw new Error("invalid identity teamId");
  }
  if (raw.role !== undefined && (typeof raw.role !== "string" || !raw.role || raw.role.length > 128 || /[\x00-\x1f]/.test(raw.role))) {
    throw new Error("invalid identity role");
  }
  return {
    tabId: raw.tabId,
    cwd: raw.cwd,
    ...(raw.teamId !== undefined ? { teamId: raw.teamId } : {}),
    ...(raw.role !== undefined ? { role: raw.role } : {}),
  };
}

export function validateSpecializationContext(raw: unknown): SpecializationContext {
  if (!isPlainObject(raw)) throw new Error("invalid specialization context");
  assertAllowedKeys(raw, CONTEXT_KEYS, "context");
  if (raw.mode !== "compact" && raw.mode !== "limited") {
    throw new Error("invalid context mode");
  }
  if (raw.windowTokens !== undefined && (!Number.isSafeInteger(raw.windowTokens) || (raw.windowTokens as number) <= 0)) {
    throw new Error("invalid context windowTokens");
  }
  if (
    raw.compactThreshold !== undefined &&
    (typeof raw.compactThreshold !== "number" ||
      !Number.isFinite(raw.compactThreshold) ||
      raw.compactThreshold <= 0 ||
      raw.compactThreshold >= 1)
  ) {
    throw new Error("invalid context compactThreshold");
  }
  if (
    raw.reserveOutputTokens !== undefined &&
    (!Number.isSafeInteger(raw.reserveOutputTokens) || (raw.reserveOutputTokens as number) < 0)
  ) {
    throw new Error("invalid context reserveOutputTokens");
  }
  if (
    raw.keepRecentTurns !== undefined &&
    (!Number.isSafeInteger(raw.keepRecentTurns) || (raw.keepRecentTurns as number) < 0)
  ) {
    throw new Error("invalid context keepRecentTurns");
  }
  if (raw.pinnedState !== undefined && (typeof raw.pinnedState !== "string" || byteLength(raw.pinnedState) > 32768)) {
    throw new Error("invalid context pinnedState");
  }
  if (raw.pinInitialUserTurn !== undefined && typeof raw.pinInitialUserTurn !== "boolean") {
    throw new Error("invalid context pinInitialUserTurn");
  }
  return raw as unknown as SpecializationContext;
}

export function normalizePluginVerbDescriptor(entry: unknown): PluginVerbDescriptor {
  if (typeof entry === "string") {
    const ref = parseExternalToolRef(entry);
    if (!ref || ref.kind !== "plugin") throw new Error(`invalid plugin verb entry: ${entry}`);
    return { pluginId: ref.pluginId, verb: ref.verb };
  }
  if (!isPlainObject(entry)) throw new Error("invalid plugin verb descriptor");
  if (typeof entry.pluginId !== "string" || !ID_RE.test(entry.pluginId)) throw new Error("invalid plugin verb pluginId");
  if (typeof entry.verb !== "string" || !ID_RE.test(entry.verb)) throw new Error("invalid plugin verb name");
  if (entry.description !== undefined && (typeof entry.description !== "string" || entry.description.length > 512)) {
    throw new Error("invalid plugin verb description");
  }
  if (entry.readOnly !== undefined && typeof entry.readOnly !== "boolean") throw new Error("invalid plugin verb readOnly");
  if (entry.stdin !== undefined && typeof entry.stdin !== "boolean") throw new Error("invalid plugin verb stdin");
  if (entry.parameters !== undefined) {
    if (!isPlainObject(entry.parameters)) throw new Error("invalid plugin verb parameters");
    for (const [paramName, paramSpec] of Object.entries(entry.parameters)) {
      if (!PARAM_NAME_RE.test(paramName) || !isPlainObject(paramSpec)) {
        throw new Error(`invalid plugin verb parameter: ${paramName}`);
      }
      if (!["string", "number", "boolean"].includes(String(paramSpec.type))) {
        throw new Error(`invalid parameter type for ${paramName}`);
      }
      if (paramSpec.flag !== undefined && (typeof paramSpec.flag !== "string" || !FLAG_NAME_RE.test(paramSpec.flag))) {
        throw new Error(`invalid parameter flag for ${paramName}`);
      }
    }
  }
  return entry as unknown as PluginVerbDescriptor;
}

export function validateSpecialization(raw: unknown): SessionSpecialization {
  if (!isPlainObject(raw)) throw new Error("invalid specialization");
  assertAllowedKeys(raw, SPECIALIZATION_KEYS, "specialization");
  if (typeof raw.id !== "string" || !ID_RE.test(raw.id)) throw new Error("invalid specialization id");
  if (raw.harness !== "rotterdom") throw new Error(`unsupported specialization harness: ${String(raw.harness)}`);
  if (!isValidSpecializationSource(raw.source)) throw new Error(`invalid specialization source: ${String(raw.source)}`);
  if (!Number.isSafeInteger(raw.revision) || (raw.revision as number) <= 0) {
    throw new Error("invalid specialization revision");
  }
  if (typeof raw.displayName !== "string" || !raw.displayName || raw.displayName.length > 128) {
    throw new Error("invalid specialization displayName");
  }
  if (typeof raw.summary !== "string" || raw.summary.length > 1024) {
    throw new Error("invalid specialization summary");
  }
  if (raw.basePrompt !== undefined && (typeof raw.basePrompt !== "string" || byteLength(raw.basePrompt) > 128 * 1024)) {
    throw new Error("invalid specialization basePrompt");
  }
  if (raw.promptMode !== undefined && raw.promptMode !== "normal" && raw.promptMode !== "full_custom") {
    throw new Error("invalid specialization promptMode");
  }
  if (raw.context !== undefined) validateSpecializationContext(raw.context);

  if (!isPlainObject(raw.tools)) throw new Error("invalid specialization tools");
  assertAllowedKeys(raw.tools, TOOLS_KEYS, "specialization.tools");
  if (raw.tools.policy !== "default" && raw.tools.policy !== "exclusive") {
    throw new Error("invalid specialization tools.policy");
  }
  if (!Array.isArray(raw.tools.allow) || raw.tools.allow.some((t) => !isValidToolEntry(t, false))) {
    throw new Error("invalid specialization tools.allow");
  }
  if (raw.tools.deny !== undefined && (!Array.isArray(raw.tools.deny) || raw.tools.deny.some((t) => !isValidToolEntry(t, true)))) {
    throw new Error("invalid specialization tools.deny");
  }

  let verifiedPluginVerbs: Set<string> | null = null;
  if (raw.pluginVerbs !== undefined) {
    if (!Array.isArray(raw.pluginVerbs)) throw new Error("invalid specialization pluginVerbs");
    verifiedPluginVerbs = new Set();
    for (const item of raw.pluginVerbs) {
      const normalized = normalizePluginVerbDescriptor(item);
      verifiedPluginVerbs.add(`plugin:${normalized.pluginId}:${normalized.verb}`);
    }
  }

  // Every plugin:<id>:<verb> allowed by a specialization must be host-verified in pluginVerbs.
  for (const name of raw.tools.allow as string[]) {
    const ref = parseExternalToolRef(name);
    if (ref?.kind === "plugin" && (!verifiedPluginVerbs || !verifiedPluginVerbs.has(name))) {
      throw new Error(`unverified plugin tool in specialization: ${name}`);
    }
  }

  return raw as unknown as SessionSpecialization;
}

/** Explicit promptMode precedence: session ctx.promptMode > specialization.promptMode > profile default. */
export function resolvePromptMode(
  sessionMode?: PromptMode,
  specializationMode?: PromptMode,
  profileDefault: PromptMode = "normal",
): PromptMode {
  const mode = sessionMode ?? specializationMode ?? profileDefault;
  if (mode !== "normal" && mode !== "full_custom") throw new Error("invalid prompt mode");
  return mode;
}

export interface EffectiveToolPolicyInput {
  allow: readonly string[];
  deny: readonly string[];
  toolPolicy?: ToolPolicy;
  readOnly?: boolean;
  rootWritable?: boolean;
  decisionOnly?: boolean;
  knownBuiltIns: ReadonlySet<string>;
  builtInWriters: ReadonlySet<string>;
  filesystemWriters?: ReadonlySet<string>;
  pluginVerbs?: ReadonlyMap<string, PluginVerbDescriptor>;
}

const DEFAULT_FS_WRITERS = new Set(["shell", "write_file", "edit_file"]);

/**
 * Computes offered tools strictly enforcing:
 * - decision_only => []
 * - deny (including "*") always wins
 * - toolPolicy: "exclusive" => strictly allow minus deny/restrictions (zero unlisted coding or Domios tools)
 * - readOnly => excludes writers and non-readOnly external plugin tools
 * - !rootWritable => excludes filesystem writers
 */
export function resolveEffectiveTools(input: EffectiveToolPolicyInput): string[] {
  if (input.decisionOnly) return [];
  if (input.deny.includes("*")) return [];

  const denySet = new Set(input.deny);
  const fsWriters = input.filesystemWriters ?? DEFAULT_FS_WRITERS;
  const out: string[] = [];
  const seen = new Set<string>();

  for (const name of input.allow) {
    if (seen.has(name) || denySet.has(name)) continue;

    if (input.knownBuiltIns.has(name)) {
      if (input.readOnly && input.builtInWriters.has(name)) continue;
      if (input.rootWritable === false && fsWriters.has(name)) continue;
      seen.add(name);
      out.push(name);
      continue;
    }

    const ref = parseExternalToolRef(name);
    if (!ref) continue;
    if (ref.kind === "plugin") {
      const verbDecl = input.pluginVerbs?.get(name);
      if (input.pluginVerbs && !verbDecl) continue;
      if (input.readOnly && verbDecl?.readOnly !== true) continue;
    } else if (input.readOnly) {
      continue;
    }
    seen.add(name);
    out.push(name);
  }

  return out;
}

export function indexPluginVerbs(
  entries?: readonly (string | PluginVerbDescriptor)[],
): Map<string, PluginVerbDescriptor> {
  const map = new Map<string, PluginVerbDescriptor>();
  if (!entries) return map;
  for (const raw of entries) {
    const desc = normalizePluginVerbDescriptor(raw);
    map.set(`plugin:${desc.pluginId}:${desc.verb}`, desc);
  }
  return map;
}

export function externalToolOpenAiSpec(name: string, verbDecl?: PluginVerbDescriptor): Record<string, unknown> {
  const ref = parseExternalToolRef(name);
  if (!ref || ref.kind !== "plugin") throw new Error(`unsupported external tool schema: ${name}`);

  const properties: Record<string, unknown> = {};
  const required: string[] = [];

  if (verbDecl?.parameters && Object.keys(verbDecl.parameters).length) {
    for (const [paramName, spec] of Object.entries(verbDecl.parameters)) {
      properties[paramName] = {
        type: spec.type,
        ...(spec.description ? { description: spec.description } : {}),
      };
      if (spec.required) required.push(paramName);
    }
    if (verbDecl.stdin) {
      properties.body = { type: "string", description: "Payload sent on stdin via --stdin." };
    }
  } else {
    properties.args = {
      type: "array",
      items: { type: "string" },
      description: "Positional or flag arguments passed directly as argv to the owning plugin.",
    };
    properties.body = {
      type: "string",
      description: "Optional payload delivered via --stdin.",
    };
  }

  return {
    type: "function",
    function: {
      name,
      description:
        verbDecl?.description ||
        `Invoke installed Domios plugin '${ref.pluginId}' verb '${ref.verb}' under the owning plugin's grants and policy.`,
      parameters: {
        type: "object",
        properties,
        required,
        additionalProperties: false,
      },
    },
  };
}

/**
 * Builds an argv+stdin command for `codeterm plugin <plugin-id> <verb> ...` (NEVER a shell string).
 * Runs strictly through the authenticated instance CLI under the owning plugin's own grants and policy.
 */
export function buildExternalPluginCommand(
  toolName: string,
  rawArgs: unknown,
  verbDecl?: PluginVerbDescriptor,
): { args: string[]; stdin?: string } {
  const ref = parseExternalToolRef(toolName);
  if (!ref || ref.kind !== "plugin") throw new Error(`unsupported external tool: ${toolName}`);
  if (!isPlainObject(rawArgs)) throw new Error("arguments must be an object");

  const args = ["plugin", ref.pluginId, ref.verb];
  let stdin: string | undefined;

  const checkText = (value: string, label: string): string => {
    if (value.includes("\0") || value.length > 32768) throw new Error(`invalid external tool argument: ${label}`);
    return value;
  };

  if (verbDecl?.parameters && Object.keys(verbDecl.parameters).length) {
    const allowedKeys = new Set(Object.keys(verbDecl.parameters));
    if (verbDecl.stdin) allowedKeys.add("body");
    for (const key of Object.keys(rawArgs)) {
      if (!allowedKeys.has(key)) throw new Error(`unknown external tool argument: ${key}`);
    }
    for (const [paramName, spec] of Object.entries(verbDecl.parameters)) {
      const value = rawArgs[paramName];
      if (value === undefined) {
        if (spec.required) throw new Error(`missing external tool argument: ${paramName}`);
        continue;
      }
      if (typeof value !== spec.type) throw new Error(`invalid argument type for ${paramName}`);
      if (spec.type === "number" && !Number.isFinite(value as number)) {
        throw new Error(`non-finite argument for ${paramName}`);
      }
      const flag = spec.flag ?? `--${paramName}`;
      if (spec.type === "boolean") {
        if (value === true) args.push(flag);
      } else {
        args.push(flag, checkText(String(value), paramName));
      }
    }
    if (rawArgs.body !== undefined) {
      if (typeof rawArgs.body !== "string") throw new Error("invalid body argument");
      args.push("--stdin");
      stdin = checkText(rawArgs.body, "body");
    }
  } else {
    for (const key of Object.keys(rawArgs)) {
      if (key !== "args" && key !== "body") throw new Error(`unknown external tool argument: ${key}`);
    }
    if (rawArgs.args !== undefined) {
      if (!Array.isArray(rawArgs.args) || rawArgs.args.length > 64) throw new Error("invalid args array");
      for (const item of rawArgs.args) {
        if (typeof item !== "string") throw new Error("external tool args must be strings");
        args.push(checkText(item, "args"));
      }
    }
    if (rawArgs.body !== undefined) {
      if (typeof rawArgs.body !== "string") throw new Error("invalid body argument");
      args.push("--stdin");
      stdin = checkText(rawArgs.body, "body");
    }
  }

  return stdin === undefined ? { args } : { args, stdin };
}

export function assertNoSecretFields(value: unknown, path = "payload"): void {
  if (!value || typeof value !== "object") return;
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) assertNoSecretFields(value[i], `${path}[${i}]`);
    return;
  }
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (SECRET_FIELD_RE.test(key)) throw new Error(`secret fields are forbidden in profile data: ${path}.${key}`);
    assertNoSecretFields(entry, `${path}.${key}`);
  }
}

export interface RevisionTargetProfile {
  id: string;
  source: ProfileSource;
  revision?: number;
  readOnly?: boolean;
  toolPolicy?: ToolPolicy;
  allow: string[];
  deny: string[];
  budgets: { tokens: number; turns: number; deadlineMs: number };
  targets?: Record<string, string[] | undefined>;
}

/** Validates an owner-visible profile revision edit, refusing read-only sources and privilege broadening. */
export function validateProfileRevisionPatch(
  current: RevisionTargetProfile,
  rawPatch: unknown,
  knownBuiltIns: ReadonlySet<string>,
): EditableProfilePatch {
  if (current.source !== "user") {
    throw new Error(`cannot modify ${current.source} profile; only user profiles are editable`);
  }
  if (!isPlainObject(rawPatch)) throw new Error("profile update payload must be an object");
  assertNoSecretFields(rawPatch);
  assertAllowedKeys(rawPatch, EDITABLE_PATCH_KEYS, "profile update");
  if (!Object.keys(rawPatch).length) throw new Error("empty profile update");

  const patch = rawPatch as EditableProfilePatch;

  if (patch.displayName !== undefined && (typeof patch.displayName !== "string" || !patch.displayName || patch.displayName.length > 128)) {
    throw new Error("invalid displayName");
  }
  if (patch.summary !== undefined && (typeof patch.summary !== "string" || patch.summary.length > 1024)) {
    throw new Error("invalid summary");
  }
  for (const field of ["basePrompt", "systemPrompt", "customPrompt"] as const) {
    const val = patch[field];
    if (val !== undefined && (typeof val !== "string" || byteLength(val) > 256 * 1024)) {
      throw new Error(`invalid ${field}`);
    }
  }
  if (patch.promptMode !== undefined && patch.promptMode !== "normal" && patch.promptMode !== "full_custom") {
    throw new Error("invalid promptMode");
  }
  if (patch.readOnly !== undefined) {
    if (typeof patch.readOnly !== "boolean") throw new Error("invalid readOnly");
    if (current.readOnly && patch.readOnly === false) {
      throw new Error("privilege broadening refused: cannot disable readOnly");
    }
  }
  if (patch.toolPolicy !== undefined) {
    if (patch.toolPolicy !== "default" && patch.toolPolicy !== "exclusive") throw new Error("invalid toolPolicy");
    if (current.toolPolicy === "exclusive" && patch.toolPolicy === "default") {
      throw new Error("privilege broadening refused: cannot widen exclusive toolPolicy");
    }
  }
  if (patch.allow !== undefined) {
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
  if (patch.deny !== undefined) {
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
  if (patch.context !== undefined) validateSpecializationContext(patch.context);
  if (patch.budgets !== undefined) {
    if (!isPlainObject(patch.budgets)) throw new Error("invalid budgets");
    const limits: Record<string, number> = {
      tokens: current.budgets.tokens,
      turns: current.budgets.turns,
      deadlineMs: current.budgets.deadlineMs,
    };
    for (const [k, v] of Object.entries(patch.budgets)) {
      if (!(k in limits)) throw new Error(`unknown budget field: ${k}`);
      if (typeof v !== "number" || !Number.isInteger(v) || v <= 0) throw new Error(`invalid ${k} budget`);
      if (v > limits[k]) throw new Error(`privilege broadening refused: cannot increase ${k} budget`);
    }
  }
  if (patch.params !== undefined) {
    if (!isPlainObject(patch.params)) throw new Error("invalid params");
    for (const [key, value] of Object.entries(patch.params)) {
      if (key === "enable_thinking") {
        if (typeof value !== "boolean") throw new Error("invalid thinking parameter");
        continue;
      }
      if (
        !["temperature", "top_p", "seed"].includes(key) ||
        typeof value !== "number" ||
        !Number.isFinite(value) ||
        (key === "temperature" && (value < 0 || value > 2)) ||
        (key === "top_p" && (value < 0 || value > 1)) ||
        (key === "seed" && !Number.isInteger(value))
      ) {
        throw new Error("invalid sampling parameter");
      }
    }
  }
  if (patch.targets !== undefined) {
    if (!isPlainObject(patch.targets)) throw new Error("invalid targets");
    const allowedKinds = new Set(["tabs", "plans", "blueprints", "providers", "memoryAreas"]);
    for (const [kind, values] of Object.entries(patch.targets)) {
      if (!allowedKinds.has(kind)) throw new Error(`unknown target kind: ${kind}`);
      if (!Array.isArray(values) || values.length > 128 || values.some((v) => typeof v !== "string" || !v || v.startsWith("-") || /[\x00-\x1f]/.test(v))) {
        throw new Error(`invalid target list: ${kind}`);
      }
      const existingTargets = current.targets?.[kind];
      if (existingTargets !== undefined) {
        const existingSet = new Set(existingTargets);
        for (const v of values) {
          if (!existingSet.has(v)) {
            throw new Error(`privilege broadening refused: cannot add target '${v}' to ${kind}`);
          }
        }
      }
    }
  }
  if (patch.model !== undefined && (typeof patch.model !== "string" || !patch.model || patch.model.length > 256)) {
    throw new Error("invalid model");
  }

  return patch;
}

function* revisionsFilePath(): HostIoSteps<string> {
  const manifest = host.manifestJson();
  const pluginId: unknown = manifest ? JSON.parse(manifest).id : null;
  if (typeof pluginId !== "string" || !/^[a-z0-9_-]{1,64}$/.test(pluginId)) {
    throw new Error("Host plugin identity is unavailable");
  }
  const dir = stateDir(host.dataDir(), pluginId);
  if (!dir || !(yield* host.io.fs.makeDirs(dir))) throw new Error("profile revision directory unavailable");
  return `${dir}/profile-revisions.json`;
}

export function* loadProfileRevisions(): HostIoSteps<Record<string, StoredProfileRevision>> {
  const file = yield* revisionsFilePath();
  const raw = yield* host.io.fs.readFile(file);
  if (raw === null) return {};
  const parsed = JSON.parse(raw) as unknown;
  if (!isPlainObject(parsed)) throw new Error("invalid profile revisions store");
  return parsed as Record<string, StoredProfileRevision>;
}

export function* saveProfileRevision(record: StoredProfileRevision): HostIoSteps<void> {
  const file = yield* revisionsFilePath();
  const lock = yield* host.io.fs.lockFile(file);
  if (!lock) throw new Error("profile revision lock unavailable");
  try {
    const raw = yield* host.io.fs.readFile(file);
    const all = raw === null ? {} : (JSON.parse(raw) as Record<string, StoredProfileRevision>);
    all[record.id] = record;
    if (!(yield* host.io.fs.writeFileAtomic(file, JSON.stringify(all)))) {
      throw new Error("profile revision persistence failed");
    }
  } finally {
    yield* host.io.fs.unlockFile(lock);
  }
}
