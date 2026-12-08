import type { ChatTurn, ImageAttachmentRef, NativeToolCall, ToolPart } from "./types";
import { formatImagePlaceholder } from "./images";

type Json = Record<string, unknown>;
const TOOL_NAME_RE = /^(?:[A-Za-z0-9_-]{1,128}|plugin:[a-z0-9][a-z0-9_-]{0,63}:[a-z0-9][a-z0-9_-]{0,63})$/;
const TOOL_ID_RE = /^[A-Za-z0-9_.:-]+$/;

export function isValidToolName(name: string): boolean {
  return Boolean(name) && TOOL_NAME_RE.test(name);
}

export function isValidToolCallId(id: string): boolean {
  return Boolean(id) && id.length <= 256 && TOOL_ID_RE.test(id);
}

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
    if (!isValidToolCallId(id) || ids.has(id)) throw new Error("invalid or duplicate tool identity");
    ids.add(id);
    const args = JSON.parse(part.args);
    if (!args || typeof args !== "object" || Array.isArray(args)) throw new Error("invalid tool arguments");
    return { id, name: part.name, arguments: part.args };
  });
}

export type ImageUrlResolver = (ref: ImageAttachmentRef) => string | null;

export function openAiMessage(t: ChatTurn, resolveImageUrl?: ImageUrlResolver): Json {
  if (t.role === "tool") {
    return { role: "tool", tool_call_id: t.toolCallId, content: t.meter ? `${t.content}\n${t.meter}` : t.content };
  }
  if (t.role === "assistant" && t.toolCalls && t.toolCalls.length) {
    return {
      role: "assistant",
      content: t.content || null,
      tool_calls: t.toolCalls.map((c) => ({ id: c.id, type: "function", function: { name: c.name, arguments: c.arguments } })),
    };
  }
  if (t.role === "user" && t.attachments && t.attachments.length > 0) {
    const parts: Json[] = [];
    const textPieces: string[] = [];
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

/** Structural state of a streaming JSON text, advanced incrementally as the text grows. */
export interface PartialJsonScan {
  scanned: number;
  inString: boolean;
  escaped: boolean;
  closers: string[];
  /** Offsets of the last few `,` and `{` outside strings, oldest first: where end repairs can reach back to. */
  seps?: number[];
}

export function newPartialJsonScan(): PartialJsonScan {
  return { scanned: 0, inString: false, escaped: false, closers: [], seps: [] };
}

/**
 * Separators an end repair can consume: each of the 4 repair rounds drops at most a trailing comma and one
 * `,"key"` / `{"key"`, so the repair never reaches past the 9th separator from the end.
 */
const REPAIR_SEPARATORS = 9;

/** Advances `scan` over the characters `text` gained since the last call (a shorter text rescans from the start). */
export function scanPartialJson(scan: PartialJsonScan, text: string): PartialJsonScan {
  if (text.length < scan.scanned || !scan.seps) Object.assign(scan, newPartialJsonScan());
  let { inString, escaped } = scan;
  const closers = scan.closers;
  const seps = scan.seps!;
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

/** Repairs touch only the end of the text: a dangling key or value is short. */
const PARTIAL_REPAIR_WINDOW = 4096;

/** Best-effort parse of a JSON object whose text is still streaming: closes an open string and open brackets and
 *  drops a dangling key or comma. Returns undefined when nothing usable can be recovered yet. With a `scan`
 *  kept for the same growing text, only the new characters are scanned. The repairs see the last 4 KiB, widened
 *  to every separator they can reach, so the result equals repairing the whole text. */
export function partialJsonObject(text: string, scan?: PartialJsonScan): Record<string, unknown> | undefined {
  const asObject = (value: unknown) => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
  try { return asObject(JSON.parse(text)); } catch { /* still streaming */ }
  const state = scanPartialJson(scan ?? newPartialJsonScan(), text);
  const seps = state.seps!;
  const reach = seps.length < REPAIR_SEPARATORS ? 0 : seps[0];
  const cut = Math.max(0, Math.min(text.length - PARTIAL_REPAIR_WINDOW, reach));
  const head = text.slice(0, cut);
  let end = text.slice(cut);
  if (state.inString) {
    if (state.escaped) end = end.slice(0, -1);
    end = end.replace(/\\u[0-9a-fA-F]{0,3}$/, "") + '"';
  }
  const close = state.closers.slice().reverse().join("");
  for (let attempt = 0; attempt < 4; attempt += 1) {
    try { return asObject(JSON.parse(head + end + close)); } catch { /* trim and retry */ }
    const trimmed = end
      .trimEnd()
      .replace(/,$/, "")
      .replace(/(?:,|\{)\s*"(?:[^"\\]|\\.)*"\s*:?$/, (match) => (match.startsWith("{") ? "{" : ""))
      .replace(/:\s*$/, ": null");
    if (trimmed === end) break;
    end = trimmed;
  }
  return undefined;
}
