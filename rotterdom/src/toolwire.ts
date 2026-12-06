import type { ChatTurn, NativeToolCall, ToolPart } from "./types";

type Json = Record<string, unknown>;
const TOOL_NAME_RE = /^(?:[A-Za-z0-9_-]{1,128}|plugin:[a-z0-9][a-z0-9_-]{0,63}:[a-z0-9][a-z0-9_-]{0,63})$/;

/** Drops calls without a result and results without a call; OpenAI wire format 400s on either. */
export function pairToolCalls(turns: ChatTurn[]): ChatTurn[] {
  const answered = new Set<string>();
  for (const t of turns) if (t.role === "tool" && t.toolCallId) answered.add(t.toolCallId);
  const out: ChatTurn[] = [];
  let open = new Set<string>();
  for (const t of turns) {
    if (t.role === "tool") {
      if (t.toolCallId && open.has(t.toolCallId)) out.push({ ...t });
      continue;
    }
    if (t.role === "assistant" && t.toolCalls && t.toolCalls.length) {
      const kept = t.toolCalls.filter((c) => answered.has(c.id));
      open = new Set(kept.map((c) => c.id));
      const turn: ChatTurn = { role: "assistant", content: t.content };
      if (kept.length) turn.toolCalls = kept;
      out.push(turn);
      continue;
    }
    if (t.role === "user") open = new Set();
    out.push({ ...t });
  }
  return out;
}

export function toolCallScope(session: string, run: number, round: number): string {
  if (!/^[A-Za-z0-9_-]{1,120}$/.test(session) || !Number.isSafeInteger(run) || run < 1 || !Number.isSafeInteger(round) || round < 1) {
    throw new Error("invalid tool call scope");
  }
  return `${session}_run_${run}_round_${round}`;
}

export function finishToolCalls(parts: ToolPart[], scope?: string): NativeToolCall[] {
  if (parts.length > 16) throw new Error("too many tool calls");
  const ids = new Set<string>(), indexes = new Set<number>();
  return [...parts].sort((a, b) => a.index - b.index).map((part) => {
    if (!part || !Number.isInteger(part.index) || part.index < 0 || part.index >= 16 || indexes.has(part.index) || !part.name || !TOOL_NAME_RE.test(part.name)) {
      throw new Error("invalid tool call");
    }
    indexes.add(part.index);
    if (!part.id && (!scope || !/^[A-Za-z0-9_-]{1,220}$/.test(scope))) throw new Error("missing scoped tool identity");
    const id = part.id || `call_${scope}_${part.index}`;
    if (id.length > 256 || !/^[A-Za-z0-9_.:-]+$/.test(id) || ids.has(id)) throw new Error("invalid or duplicate tool identity");
    ids.add(id);
    const args = JSON.parse(part.args);
    if (!args || typeof args !== "object" || Array.isArray(args)) throw new Error("invalid tool arguments");
    return { id, name: part.name, arguments: part.args };
  });
}

export function openAiMessage(t: ChatTurn): Json {
  if (t.role === "tool") return { role: "tool", tool_call_id: t.toolCallId, content: t.content };
  if (t.role === "assistant" && t.toolCalls && t.toolCalls.length) {
    return {
      role: "assistant",
      content: t.content || null,
      tool_calls: t.toolCalls.map((c) => ({ id: c.id, type: "function", function: { name: c.name, arguments: c.arguments } })),
    };
  }
  return { role: t.role, content: t.content };
}
