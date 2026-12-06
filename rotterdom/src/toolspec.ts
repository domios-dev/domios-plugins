import type { Profile } from "./types";
import {
  externalToolOpenAiSpec,
  indexPluginVerbs,
  parseExternalToolRef,
} from "./specializations";

export type TargetKind = "tabs" | "plans" | "blueprints" | "providers" | "memoryAreas";
export interface ToolSpec {
  name: string; description: string; required: string[]; optional?: string[];
  effect: "read" | "write"; domios?: boolean; target?: TargetKind;
  values?: Record<string, readonly string[]>;
}
export const TOOL_SPECS: readonly ToolSpec[] = [
  { name: "shell", description: "Run a shell command in the profile root (builds, tests, git, domios CLI). Always pass a short description of what and why. Do not use shell for file reads/writes/edits inside the project root; use read_file, write_file, edit_file, glob, or search instead.", required: ["command"], optional: ["description"], effect: "write" },
  { name: "read_file", description: "Read a bounded UTF-8 file under the profile root.", required: ["path"], effect: "read" },
  { name: "write_file", description: "Create or replace a file under the profile root. Prefer this over shell for creating or rewriting files. Optional expected checks current content before writing.", required: ["path", "content"], optional: ["expected"], effect: "write" },
  { name: "edit_file", description: "Replace one unique occurrence in a file under the profile root. Prefer this over shell for editing files. Optional expected checks current content before editing.", required: ["path", "old", "new"], optional: ["expected"], effect: "write" },
  { name: "glob", description: "List files matching a root-relative glob (*, **, ?).", required: ["pattern"], effect: "read" },
  { name: "search", description: "Find literal text in root-confined files.", required: ["text"], optional: ["pattern"], effect: "read" },
  { name: "identify", description: "Identify this Domios instance.", required: [], effect: "read", domios: true },
  { name: "tab_list", description: "List Domios tabs.", required: [], effect: "read", domios: true },
  { name: "plan_list", description: "List Domios plans in this workspace.", required: [], effect: "read", domios: true },
  { name: "mem_search", description: "Search Domios memory.", required: ["query"], effect: "read", domios: true },
  { name: "blueprint_list", description: "List this caller's Blueprints.", required: [], effect: "read", domios: true },
  { name: "tab_read", description: "Read a profile-approved tab.", required: ["tab"], effect: "read", domios: true, target: "tabs" },
  { name: "tab_describe", description: "Describe a profile-approved tab.", required: ["tab", "description"], effect: "write", domios: true, target: "tabs" },
  { name: "send", description: "Send a message to a profile-approved agent tab.", required: ["tab", "text"], effect: "write", domios: true, target: "tabs" },
  { name: "plan_report", description: "Report to a profile-approved plan.", required: ["plan", "text"], effect: "write", domios: true, target: "plans" },
  { name: "report", description: "Report to this agent's assigned parent and task.", required: ["text"], effect: "write", domios: true },
  { name: "blueprint_input", description: "Submit text to a profile-approved Blueprint.", required: ["blueprint", "text"], effect: "write", domios: true, target: "blueprints" },
  { name: "blueprint_stop", description: "Stop a profile-approved Blueprint.", required: ["blueprint"], effect: "write", domios: true, target: "blueprints" },
  { name: "agent_list", description: "Read this caller's durable agent ledger.", required: [], effect: "read", domios: true },
  { name: "agent_inspect", description: "Inspect one approved agent tab.", required: ["tab"], effect: "read", domios: true, target: "tabs" },
  { name: "agent_compact", description: "Request compaction of an approved agent tab. Daemon authority still applies.", required: ["tab"], effect: "write", domios: true, target: "tabs" },
  { name: "agent_spawn", description: "Spawn an approved provider in this caller's workspace with an exact task and description.", required: ["provider", "task", "description"], optional: ["model"], effect: "write", domios: true, target: "providers" },
  { name: "plan_get", description: "Read a profile-approved Domios plan.", required: ["plan"], effect: "read", domios: true, target: "plans" },
  { name: "mem_get", description: "Read one memory item available to this caller.", required: ["id"], effect: "read", domios: true },
  { name: "mem_save", description: "Save an explicitly requested fact or note in an approved memory area.", required: ["kind", "area", "title", "text"], effect: "write", domios: true, target: "memoryAreas", values: { kind: ["fact", "note"] } },
  { name: "notify", description: "Notify this caller's owner with an approved message. An uncertain outcome must never be retried.", required: ["title", "text"], optional: ["level", "severity"], effect: "write", domios: true, values: { level: ["verbose", "action_needed", "failure"], severity: ["info", "warning", "error"] } },
];

export const BUILTIN_TOOL_NAMES = new Set(TOOL_SPECS.map((t) => t.name));
export const BUILTIN_WRITER_NAMES = new Set(TOOL_SPECS.filter((t) => t.effect === "write").map((t) => t.name));

export function checkToolArgs(name: string, raw: unknown): Record<string, string> {
  const spec = TOOL_SPECS.find((t) => t.name === name);
  if (!spec) throw new Error(`unknown tool: ${name}`);
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("arguments must be an object");
  const args = raw as Record<string, unknown>;
  for (const key of Object.keys(args)) {
    if (![...spec.required, ...(spec.optional || [])].includes(key) || typeof args[key] !== "string") {
      throw new Error(`invalid argument: ${key}`);
    }
  }
  for (const key of spec.required) if (typeof args[key] !== "string") throw new Error(`missing argument: ${key}`);
  for (const [key, value] of Object.entries(args)) {
    const limit = ["content", "expected", "old", "new"].includes(key) ? 128 * 1024 : key === "query" ? 4096 : 32768;
    if ((value as string).length > limit || (value as string).includes("\0")) throw new Error(`argument exceeds limit: ${key}`);
    if (spec.values?.[key] && !spec.values[key].includes(value as string)) throw new Error(`invalid ${key}`);
  }
  return args as Record<string, string>;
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
            [...spec.required, ...(spec.optional || [])].map((k) => [
              k,
              { type: "string", ...(spec.values?.[k] ? { enum: spec.values[k] } : {}) },
            ]),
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

export function canonicalToolArgs(name: string, raw: unknown, ownTabId?: string): Record<string, string> {
  const args = { ...checkToolArgs(name, raw) };
  if (name === "notify") {
    args.level ||= "verbose";
    args.severity ||= "info";
  }
  const spec = TOOL_SPECS.find((tool) => tool.name === name);
  if (spec?.target === "tabs" && args.tab === "self" && ownTabId) args.tab = ownTabId;
  return Object.fromEntries(Object.keys(args).sort().map((key) => [key, args[key]]));
}
