import { ioValue, type HostIoSteps, type HostIoResult } from "@codeterm/plugin-sdk";
import type { Profile } from "./types";
import { instanceBinDir } from "./instanceCli";
import { permitted } from "./policy";
import { TOOL_SPECS, checkToolArgs, type TargetKind } from "./toolspec";
export interface DomiosCommand { args: string[]; stdin?: string; payloadFlag?: "--from-pad" | "--task-file" | "--body-file" }
export class NativeEffectUnconfirmed extends Error {
  constructor() { super("native command outcome unconfirmed; never replayed"); }
}
export function domiosCommand(profile: Profile, tool: string, a: Record<string, string>): DomiosCommand | null {
  const spec = TOOL_SPECS.find(spec => spec.name === tool && spec.domios);
  if (!spec) return null;
  checkToolArgs(tool, a);
  if (!permitted(profile, tool)) throw new Error("native Domios action refused before acceptance");
  const scoped = (kind: TargetKind, value: string) => {
    if (!value || value.startsWith("-") || !profile.targets?.[kind]?.includes(value)) throw new Error(`target outside profile ${kind} scope`);
    return kind === "tabs" && value === "self" ? profile.ownTab!.id : value;
  };
  const id = (value: string) => {
    if (!value || value.length > 256 || !/^[A-Za-z0-9_.:-]+$/.test(value) || value.startsWith("-")) throw new Error("invalid native identity");
    return value;
  };
  switch (tool) {
    case "identify": return { args: ["identify", "--json"] };
    case "tab_list": return { args: ["tab", "list", "--json"] };
    case "plan_list": return { args: ["plan", "list", "--workspace", "--json"] };
    case "plan_get": return { args: ["plan", "get", id(scoped("plans", a.plan)), "--json"] };
    case "mem_search": return { args: ["mem", "search", "--json", "--", a.query] };
    case "mem_get": return { args: ["mem", "get", id(a.id), "--json"] };
    case "mem_save": return { args: ["mem", "save", "--kind", a.kind, "--area", scoped("memoryAreas", a.area), "--title", a.title, "--body-file", "-", "--json"], stdin: a.text, payloadFlag: "--body-file" };
    case "blueprint_list": return { args: ["blueprint", "list", "--json"] };
    case "tab_read": return { args: ["tab", "get-text", "--tab", id(scoped("tabs", a.tab))] };
    case "agent_list": return { args: ["agent", "ledger", "--json"] };
    case "agent_inspect": return { args: ["tab", "inspect", "--tab", id(scoped("tabs", a.tab)), "--json"] };
    case "agent_compact": return { args: ["agent", "compact", "--tab", id(scoped("tabs", a.tab)), "--json"] };
    case "agent_spawn": return { args: ["agent", "spawn", id(scoped("providers", a.provider)), "--parent-tab", id(profile.ownTab!.id), "--description", a.description, "--task-file", "-", ...(a.model ? ["--model", a.model] : []), "--json"], stdin: a.task, payloadFlag: "--task-file" };
    case "tab_describe": return { args: ["tab", "describe", "--tab", id(scoped("tabs", a.tab)), "--", a.description] };
    case "send": return { args: ["send", "--tab", id(scoped("tabs", a.tab)), "--require-agent", "--from-pad", "-", "--json"], stdin: a.text, payloadFlag: "--from-pad" };
    case "report": return { args: ["agent", "report", "--from-pad", "-", "--json"], stdin: a.text, payloadFlag: "--from-pad" };
    case "plan_report": return { args: ["agent", "report", "--plan", id(scoped("plans", a.plan)), "--from-pad", "-", "--json"], stdin: a.text, payloadFlag: "--from-pad" };
    case "blueprint_input": return { args: ["blueprint", "input", id(scoped("blueprints", a.blueprint)), "--from-pad", "-", "--json"], stdin: a.text, payloadFlag: "--from-pad" };
    case "blueprint_stop": return { args: ["blueprint", "stop", id(scoped("blueprints", a.blueprint)), "--json"] };
    case "notify": return { args: ["notify", "send", "--from-pad", "-", "--level", a.level || "verbose", "--severity", a.severity || "info", "--json", "--", a.title], stdin: a.text, payloadFlag: "--from-pad" };
    default: return null;
  }
}
export function* startDomios(profile: Profile, name: string, args: Record<string, string>, deadline: number, callId: string): HostIoSteps<{ jobId: string; domios: true } | null> {
  const command = domiosCommand(profile, name, args);
  if (!command) return null;
  const dir = instanceBinDir();
  if (!dir) throw new Error("instance CLI directory unavailable");
  const argv = [...command.args];
  if (command.stdin !== undefined) {
    const pad = profile.ownTab?.padDir;
    if (!pad || !host.sha256 || !callId) throw new Error("own-tab payload storage unavailable before acceptance");
    const digest = host.sha256(`${profile.ownTab!.bindingNonce}:${callId}`);
    if (!/^[a-f0-9]{64}$/i.test(digest)) throw new Error("native call identity unavailable");
    const file = `native-${digest}.md`;
    const path = `${pad.replace(/[\\/]+$/, "")}/${file}`;
    if (!(yield* host.io.fs.writeFileAtomic(path, command.stdin))) throw new Error("native payload persistence failed; outcome unconfirmed");
    const flag = argv.indexOf(command.payloadFlag!);
    if (flag < 0 || argv[flag + 1] !== "-") throw new Error("invalid native payload channel");
    argv[flag + 1] = command.payloadFlag === "--from-pad" ? file : path;
  }
  const bin = `${dir.replace(/[\\/]+$/, "")}/${host.platform() === "windows" ? "codeterm.exe" : "codeterm"}`;
  let result: HostIoResult<"execStart">;
  try { result = yield* ioValue<HostIoResult<"execStart">>({ op: "execStart", options: { bin, args: argv, timeoutMs: Math.max(1, Math.min(30000, deadline - host.unixNowMs())) } }); }
  catch { throw new NativeEffectUnconfirmed(); }
  if (!result.jobId) throw new NativeEffectUnconfirmed();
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
    return receipt?.bytes_written === true && receipt.pending !== true && receipt.ok !== false ? "confirmed" : "unconfirmed";
  } catch { return "unconfirmed"; }
}
