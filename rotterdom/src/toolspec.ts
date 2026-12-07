import type { Profile } from "./types";
import {
  externalToolOpenAiSpec,
  indexPluginVerbs,
  parseExternalToolRef,
} from "./specializations";

export type TargetKind = "tabs" | "plans" | "blueprints" | "providers" | "memoryAreas";
export type ParamKind = "string" | "integer" | "boolean" | "edits";
export interface EditOp {
  old: string;
  new: string;
  replace_all?: boolean;
}
export interface ToolSpec {
  name: string; description: string; required: string[]; optional?: string[];
  effect: "read" | "write"; domios?: boolean; target?: TargetKind;
  values?: Record<string, readonly string[]>;
  types?: Record<string, ParamKind>;
}
export const TOOL_SPECS: readonly ToolSpec[] = [
  {
    name: "shell",
    description: "Run a shell command in the profile root (or root-relative cwd). Always pass a short description of what and why. Never use sleep, Start-Sleep, or polling loops to wait for other agents or replies — end your turn instead so Domios wakes you when they arrive. Do not use shell for file reads/writes/edits inside the project root; use read_file, write_file, edit_file, glob, or search instead.",
    required: ["command"],
    optional: ["description", "cwd", "timeout_ms"],
    types: { timeout_ms: "integer" },
    effect: "write",
  },
  {
    name: "read_file",
    description: "Read a bounded UTF-8 file under the profile root or your own agent pad (`pad:<name>` or `<padDir>/<name>`). Use optional 1-indexed offset and limit to read a specific line range with line numbers.",
    required: ["path"],
    optional: ["offset", "limit", "numbered"],
    types: { offset: "integer", limit: "integer", numbered: "boolean" },
    effect: "read",
  },
  {
    name: "write_file",
    description: "Create or replace a file under the profile root or your own agent pad (`pad:<name>` or `<padDir>/<name>`). Prefer this over shell for creating or rewriting files. Keep each write_file payload compact (split large batches or scripts into smaller files instead of one huge tool call). Optional expected checks current content before writing.",
    required: ["path", "content"],
    optional: ["expected"],
    effect: "write",
  },
  {
    name: "edit_file",
    description: "Edit a file under the profile root or your own agent pad atomically. Pass either {old, new, replace_all?} for a single replacement or {edits: [{old, new, replace_all?}]} for multiple replacements in one call. Prefer this over shell.",
    required: ["path"],
    optional: ["old", "new", "replace_all", "edits", "expected"],
    types: { replace_all: "boolean", edits: "edits" },
    effect: "write",
  },
  { name: "glob", description: "List files matching a root-relative glob (*, **, ?).", required: ["pattern"], effect: "read" },
  {
    name: "search",
    description: "Search root-confined files for literal text or a regular expression (regex: true), with optional glob pattern, case_insensitive, and context lines (0-5).",
    required: ["text"],
    optional: ["pattern", "regex", "case_insensitive", "context"],
    types: { regex: "boolean", case_insensitive: "boolean", context: "integer" },
    effect: "read",
  },
  { name: "identify", description: "Identify this Domios instance.", required: [], effect: "read", domios: true },
  { name: "tab_list", description: "List Domios tabs.", required: [], effect: "read", domios: true },
  { name: "plan_list", description: "List Domios plans in this workspace.", required: [], effect: "read", domios: true },
  { name: "mem_search", description: "Search Domios memory.", required: ["query"], effect: "read", domios: true },
  { name: "blueprint_list", description: "List this caller's Blueprints.", required: [], effect: "read", domios: true },
  { name: "tab_read", description: "Read a profile-approved tab.", required: ["tab"], effect: "read", domios: true, target: "tabs" },
  { name: "tab_describe", description: "Describe a profile-approved tab.", required: ["tab", "description"], effect: "write", domios: true, target: "tabs" },
  { name: "send", description: "Send a message to a profile-approved agent tab. After sending, end your turn to wait for the reply — never sleep or poll.", required: ["tab", "text"], effect: "write", domios: true, target: "tabs" },
  { name: "plan_report", description: "Report to a profile-approved plan.", required: ["plan", "text"], effect: "write", domios: true, target: "plans" },
  { name: "report", description: "Report to this agent's assigned parent and task.", required: ["text"], effect: "write", domios: true },
  { name: "blueprint_input", description: "Submit text to a profile-approved Blueprint.", required: ["blueprint", "text"], effect: "write", domios: true, target: "blueprints" },
  { name: "blueprint_stop", description: "Stop a profile-approved Blueprint.", required: ["blueprint"], effect: "write", domios: true, target: "blueprints" },
  { name: "agent_list", description: "Read this caller's durable agent ledger.", required: [], effect: "read", domios: true },
  { name: "agent_inspect", description: "Inspect one approved agent tab.", required: ["tab"], effect: "read", domios: true, target: "tabs" },
  { name: "agent_compact", description: "Request compaction of an approved agent tab. Daemon authority still applies.", required: ["tab"], effect: "write", domios: true, target: "tabs" },
  { name: "agent_spawn", description: "Spawn an approved provider in this caller's workspace with an exact task and description. After spawning, end your turn — Domios delivers the worker's report into your next turn; never sleep or poll.", required: ["provider", "task", "description"], optional: ["model"], effect: "write", domios: true, target: "providers" },
  { name: "plan_get", description: "Read a profile-approved Domios plan.", required: ["plan"], effect: "read", domios: true, target: "plans" },
  { name: "mem_get", description: "Read one memory item available to this caller.", required: ["id"], effect: "read", domios: true },
  { name: "mem_save", description: "Save an explicitly requested fact or note in an approved memory area.", required: ["kind", "area", "title", "text"], effect: "write", domios: true, target: "memoryAreas", values: { kind: ["fact", "note"] } },
  { name: "notify", description: "Notify this caller's owner with an approved message. An uncertain outcome must never be retried.", required: ["title", "text"], optional: ["level", "severity"], effect: "write", domios: true, values: { level: ["verbose", "action_needed", "failure"], severity: ["info", "warning", "error"] } },
];

export const BUILTIN_TOOL_NAMES = new Set(TOOL_SPECS.map((t) => t.name));
export const BUILTIN_WRITER_NAMES = new Set(TOOL_SPECS.filter((t) => t.effect === "write").map((t) => t.name));

export function checkToolArgs(name: string, raw: unknown): Record<string, any> {
  const spec = TOOL_SPECS.find((t) => t.name === name);
  if (!spec) throw new Error(`unknown tool: ${name}`);
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("arguments must be an object");
  const args = raw as Record<string, unknown>;
  const allowedKeys = [...spec.required, ...(spec.optional || [])];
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
        const op = item as Record<string, unknown>;
        for (const k of Object.keys(op)) {
          if (!["old", "new", "replace_all"].includes(k)) throw new Error(`invalid argument: ${key}.${k}`);
        }
        if (typeof op.old !== "string" || typeof op.new !== "string") throw new Error(`invalid argument: ${key}`);
        if (op.replace_all !== undefined && typeof op.replace_all !== "boolean") throw new Error(`invalid argument: ${key}.replace_all`);
        if (op.old.length > 128 * 1024 || op.new.length > 128 * 1024 || op.old.includes("\0") || op.new.includes("\0")) {
          throw new Error(`argument exceeds limit: ${key}`);
        }
      }
    }
  }
  for (const key of spec.required) {
    if (args[key] === undefined) throw new Error(`missing argument: ${key}`);
  }
  if (name === "edit_file") {
    const hasSingle = typeof args.old === "string" && typeof args.new === "string";
    const hasBatch = Array.isArray(args.edits) && args.edits.length > 0;
    if (!hasSingle && !hasBatch) throw new Error("missing argument: old/new or edits");
    if (hasSingle && hasBatch) throw new Error("invalid argument: pass either old/new or edits, not both");
  }
  return args;
}

function paramSchema(spec: ToolSpec, key: string): Record<string, unknown> {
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
          replace_all: { type: "boolean" },
        },
        required: ["old", "new"],
        additionalProperties: false,
      },
    };
  }
  return { type: "string", ...(spec.values?.[key] ? { enum: spec.values[key] } : {}) };
}

export function openAiTools(names: readonly string[], profile?: Pick<Profile, "pluginVerbs">): unknown[] {
  const verbMap = indexPluginVerbs(profile?.pluginVerbs);
  const out: unknown[] = [];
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
            [...spec.required, ...(spec.optional || [])].map((k) => [k, paramSchema(spec, k)]),
          ),
          required: spec.required,
          additionalProperties: false,
        },
      },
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

export function isEffectful(name: string, profile?: Pick<Profile, "pluginVerbs">): boolean {
  const builtIn = TOOL_SPECS.find((tool) => tool.name === name);
  if (builtIn) return builtIn.effect === "write";
  const ref = parseExternalToolRef(name);
  if (ref?.kind === "plugin") {
    const verb = indexPluginVerbs(profile?.pluginVerbs).get(name);
    return verb ? !verb.readOnly : true;
  }
  return false;
}

export function canonicalToolArgs(name: string, raw: unknown, ownTabId?: string): Record<string, any> {
  const args = { ...checkToolArgs(name, raw) };
  if (name === "notify") {
    args.level ||= "verbose";
    args.severity ||= "info";
  }
  const spec = TOOL_SPECS.find((tool) => tool.name === name);
  if (spec?.target === "tabs" && args.tab === "self" && ownTabId) args.tab = ownTabId;
  return Object.fromEntries(Object.keys(args).sort().map((key) => [key, args[key]]));
}
