import { ioValue, type HostIoSteps, type HostIoResult } from "@codeterm/plugin-sdk";
import type { Profile } from "./types";
import { instanceBinDir } from "./instanceCli";
import { permitted } from "./policy";
import { TOOL_SPECS, canonicalToolArgs, type TargetKind } from "./toolspec";
import { EffectUnconfirmed } from "./history";
import { isEffectful } from "./toolspec";
import { buildExternalPluginArgs, parseExternalToolRef } from "./specializations";

export interface DomiosCommand { args: string[]; stdin?: string }

/**
 * Single Domios instance-CLI command builder for both native Domios tools and
 * host-verified external `plugin:<id>:<verb>` tools.
 */
export function domiosCommand(profile: Profile, tool: string, raw: unknown): DomiosCommand | null {
  const externalRef = parseExternalToolRef(tool);
  if (externalRef?.kind === "plugin") {
    if (!permitted(profile, tool)) throw new Error("external plugin action refused before acceptance");
    return buildExternalPluginArgs(tool, raw);
  }

  const spec = TOOL_SPECS.find((entry) => entry.name === tool && entry.domios);
  if (!spec) return null;
  const a = canonicalToolArgs(tool, raw, profile.ownTab?.id);
  if (!permitted(profile, tool)) throw new Error("native Domios action refused before acceptance");
  const scoped = (kind: TargetKind, value: string) => {
    if (!value || value.startsWith("-") || !(profile.targets?.[kind]?.includes(value) || (kind === "tabs" && value === profile.ownTab?.id && profile.targets?.tabs?.includes("self")))) {
      throw new Error(`target outside profile ${kind} scope`);
    }
    return value;
  };
  const id = (value: string) => {
    if (!value || value.length > 256 || !/^[A-Za-z0-9_.:-]+$/.test(value) || value.startsWith("-")) {
      throw new Error("invalid native identity");
    }
    return value;
  };
  switch (tool) {
    case "identify": return { args: ["identify", "--json"] };
    case "tab_list": return { args: ["tab", "list", "--json"] };
    case "plan_list": return { args: ["plan", "list", "--workspace", "--json"] };
    case "plan_get": return { args: ["plan", "get", id(scoped("plans", a.plan)), "--json"] };
    case "mem_search": return { args: ["mem", "search", "--json", "--", a.query] };
    case "mem_get": return { args: ["mem", "get", id(a.id), "--json"] };
    case "mem_save": return { args: ["mem", "save", "--kind", a.kind, "--area", scoped("memoryAreas", a.area), `--title=${a.title}`, "--json", "-"], stdin: a.text };
    case "blueprint_list": return { args: ["blueprint", "list", "--json"] };
    case "tab_read": return { args: ["tab", "get-text", "--tab", id(scoped("tabs", a.tab))] };
    case "agent_list": return { args: ["agent", "ledger", "--json"] };
    case "agent_inspect": return { args: ["tab", "inspect", "--tab", id(scoped("tabs", a.tab)), "--json"] };
    case "agent_compact": return { args: ["agent", "compact", "--tab", id(scoped("tabs", a.tab)), "--json"] };
    case "agent_spawn": return { args: ["agent", "spawn", id(scoped("providers", a.provider)), "--parent-tab", id(profile.ownTab!.id), `--description=${a.description}`, "--task-file", "-", ...(a.model ? [`--model=${a.model}`] : []), "--json"], stdin: a.task };
    case "tab_describe": return { args: ["tab", "describe", "--tab", id(scoped("tabs", a.tab)), "--", a.description] };
    case "send": return { args: ["send", "--tab", id(scoped("tabs", a.tab)), "--require-agent", "--from-pad", "-", "--json"], stdin: a.text };
    case "report": return { args: ["agent", "report", "--from-pad", "-", "--json"], stdin: a.text };
    case "plan_report": return { args: ["agent", "report", "--plan", id(scoped("plans", a.plan)), "--from-pad", "-", "--json"], stdin: a.text };
    case "blueprint_input": return { args: ["blueprint", "input", id(scoped("blueprints", a.blueprint)), "--from-pad", "-", "--json"], stdin: a.text };
    case "blueprint_stop": return { args: ["blueprint", "stop", id(scoped("blueprints", a.blueprint)), "--json"] };
    case "notify": return { args: ["notify", "send", "--from-pad", "-", "--level", a.level, "--severity", a.severity, "--json", "--", a.title], stdin: a.text };
    default: return null;
  }
}

export function* startDomios(profile: Profile, name: string, rawArgs: unknown, deadline: number): HostIoSteps<{ jobId: string; domios: true } | null> {
  const command = domiosCommand(profile, name, rawArgs);
  if (!command) return null;
  const dir = instanceBinDir();
  if (!dir) throw new Error("instance CLI directory unavailable");
  const bin = `${dir.replace(/[\\/]+$/, "")}/${host.platform() === "windows" ? "codeterm.exe" : "codeterm"}`;
  let result: HostIoResult<"execStart">;
  try {
    result = yield* ioValue<HostIoResult<"execStart">>({
      op: "execStart",
      options: {
        bin,
        args: command.args,
        ...(command.stdin === undefined ? {} : { stdin: command.stdin }),
        timeoutMs: Math.max(1, Math.min(30000, deadline - host.unixNowMs())),
      },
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

export function nativeOutcome(name: string, raw: unknown): "confirmed" | "unconfirmed" {
  if (!raw || typeof raw !== "object") return "unconfirmed";
  const result = raw as { code?: number; error?: unknown; stdout?: string };
  if (result.code !== 0 || result.error) return "unconfirmed";
  if (name !== "send") return "confirmed";
  try {
    const envelope = JSON.parse(result.stdout || "null");
    const receipt = envelope?.result ?? envelope;
    return receipt?.ok === true && receipt.bytes_written === true && receipt.delivery === "sent" ? "confirmed" : "unconfirmed";
  } catch {
    return "unconfirmed";
  }
}
