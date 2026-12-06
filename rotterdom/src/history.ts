import { stateDir } from "../../shared/src/host-paths";
import { type HostIoSteps } from "@codeterm/plugin-sdk";
import type { AgentTaskResult, UsageTokens } from "@codeterm/plugin-sdk";
import type { ChatTurn, Profile } from "./types";
import type { InboundState } from "./inbound";
import { canonicalToolArgs, isEffectful } from "./toolspec";
import { buildExternalPluginArgs, parseExternalToolRef } from "./specializations";

export interface CallRecord { signature: string; state: "claimed" | "completed"; result?: string }
export interface CompletedUsage { response_id: string; timestamp: number; model: string; tokens: UsageTokens }
export interface History {
  version: 1;
  id: string;
  profile: Profile;
  turns: ChatTurn[];
  ledger: Record<string, CallRecord>;
  run: number;
  taskResult?: AgentTaskResult;
  nextRow?: number;
  inbound?: InboundState;
  usage?: CompletedUsage[];
}

export class EffectUnconfirmed extends Error {
  constructor() { super("tool effect outcome unconfirmed; never replayed"); }
}

export function callSignature(name: string, argumentsText: string, profile?: Profile): string {
  if (!isEffectful(name, profile)) return `${name}:${argumentsText}`;
  try {
    if (parseExternalToolRef(name)?.kind === "plugin") {
      return `${name}:${JSON.stringify(buildExternalPluginArgs(name, JSON.parse(argumentsText)))}`;
    }
    return `${name}:${JSON.stringify(canonicalToolArgs(name, JSON.parse(argumentsText), profile?.ownTab?.id))}`;
  } catch {
    return `${name}:${argumentsText}`;
  }
}

export function claim(history: History, id: string, signature: string): string | null {
  const old = history.ledger[id];
  if (old) {
    if (old.signature !== signature) return JSON.stringify({ error: "call id reused with different arguments" });
    return old.state === "completed" ? old.result! : JSON.stringify({ error: "call outcome unconfirmed; never replayed" });
  }
  const toolName = signature.split(":", 1)[0];
  const fullTool = signature.startsWith("plugin:")
    ? signature.split(":", 3).join(":")
    : toolName;
  if (
    isEffectful(fullTool, history.profile) &&
    Object.values(history.ledger).some((record) => record.signature === signature && record.state === "claimed")
  ) {
    return JSON.stringify({ error: "same effect remains unconfirmed; never replayed" });
  }
  history.ledger[id] = { signature, state: "claimed" };
  return null;
}

export function complete(history: History, id: string, result: string, unconfirmed = false): void {
  history.ledger[id] = { ...history.ledger[id], state: unconfirmed ? "claimed" : "completed", result };
}

export function recover(history: History): void {
  const answered = new Set(history.turns.filter((t) => t.role === "tool").map((t) => t.toolCallId));
  for (const turn of [...history.turns]) {
    for (const call of turn.toolCalls || []) {
      if (answered.has(call.id)) continue;
      const result = history.ledger[call.id];
      history.turns.push({
        role: "tool",
        toolCallId: call.id,
        content: result?.state === "completed" ? result.result! : JSON.stringify({ error: "call outcome unconfirmed; never replayed" }),
      });
      answered.add(call.id);
    }
  }
}

function* path(id: string, create = true): HostIoSteps<string> {
  if (!/^[A-Za-z0-9_-]{1,120}$/.test(id)) throw new Error("invalid session id");
  const manifest = host.manifestJson();
  const pluginId: unknown = manifest ? JSON.parse(manifest).id : null;
  if (typeof pluginId !== "string") throw new Error("Host plugin identity is unavailable");
  const dir = stateDir(host.dataDir(), pluginId);
  if (!dir || (create && !(yield* host.io.fs.makeDirs(dir)))) throw new Error("history directory unavailable");
  return `${dir}/session-${id}.json`;
}

export function* save(history: History): HostIoSteps<void> {
  const encoded = JSON.stringify(history);
  if (unescape(encodeURIComponent(encoded)).length >= 1024 * 1024) throw new Error("history exceeds storage limit");
  if (!(yield* host.io.fs.writeFileAtomic(yield* path(history.id), encoded))) {
    throw new Error("history persistence failed; execution stopped");
  }
}

export function* load(id: string): HostIoSteps<History | null> {
  const raw = yield* host.io.fs.readFileHead(yield* path(id, false), 1024 * 1024);
  if (raw === null) return null;
  if (unescape(encodeURIComponent(raw)).length >= 1024 * 1024) throw new Error("history exceeds storage limit");
  const h = JSON.parse(raw) as History;
  if (h.version !== 1 || h.id !== id || !Array.isArray(h.turns) || !h.ledger || !h.profile) {
    throw new Error("invalid persisted history");
  }
  recover(h);
  return h;
}
