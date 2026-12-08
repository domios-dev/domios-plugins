import type { ChatTurn, NativeToolCall } from "./types";
import { finishToolCalls } from "./toolwire";
import type { UsageTokens } from "@codeterm/plugin-sdk";

export function usageTokens(value: unknown): UsageTokens | undefined {
  if (!value || typeof value !== "object") return;
  const usage = value as { prompt_tokens?: unknown; completion_tokens?: unknown; prompt_tokens_details?: { cached_tokens?: unknown } };
  const valid = (count: unknown): count is number => typeof count === "number" && Number.isSafeInteger(count) && count >= 0;
  if (!valid(usage.prompt_tokens) || !valid(usage.completion_tokens)) return;
  const cached = usage.prompt_tokens_details?.cached_tokens;
  if (cached !== undefined && (!valid(cached) || cached > usage.prompt_tokens)) return;
  return { input: usage.prompt_tokens, uncached_input: usage.prompt_tokens - (cached ?? 0), output: usage.completion_tokens };
}

export interface TruncatedToolCall {
  index: number;
  id: string;
  name: string;
  args: string;
}

export interface TruncatedStreamResult {
  content: string;
  reasoning: string;
  calls: TruncatedToolCall[];
  tokens: number;
  usage?: UsageTokens;
}

// Host fetch streaming supplies UTF-8 decoded strings and carries partial codepoints.
export class CompletionStream {
  private buffer = "";
  private data: string[] = [];
  private size = 0;
  private ended = false;
  private finish: string | null = null;
  private tokens: number | null = null;
  private usage?: UsageTokens;
  private calls: { id: string; name: string; args: string }[] = [];
  constructor(private readonly scope?: string) {}
  content = "";
  /** Reasoning the model streams before its answer (OpenAI-compatible `reasoning_content` / `reasoning`). */
  reasoning = "";
  /** Tool calls as they stream, before the response ends: slot index, id and name so far, raw argument text. */
  inflightCalls(): { index: number; id: string; name: string; args: string }[] {
    return this.calls.flatMap((call, index) => (call && call.name ? [{ index, ...call }] : []));
  }
  summary(): { finish: string; calls: number } { return { finish: this.finish ?? "pending", calls: this.calls.length }; }

  /** Extracts a structurally complete SSE stream that terminated with `finish_reason === "length"`. */
  truncated(): TruncatedStreamResult | null {
    if (this.buffer || this.data.length || !this.ended || this.finish !== "length" || this.tokens === null) {
      return null;
    }
    const calls: TruncatedToolCall[] = [];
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
      ...(this.usage ? { usage: this.usage } : {}),
    };
  }

  push(chunk: string): void {
    this.size += chunk.length;
    if (this.size > 2 * 1024 * 1024) throw new Error("response exceeds limit");
    this.buffer += chunk;
    let end: number;
    while ((end = this.buffer.indexOf("\n")) >= 0) {
      let line = this.buffer.slice(0, end); this.buffer = this.buffer.slice(end + 1);
      if (line.endsWith("\r")) line = line.slice(0, -1);
      if (!line) { this.event(); continue; }
      if (line[0] === ":") continue;
      const colon = line.indexOf(":");
      const field = colon < 0 ? line : line.slice(0, colon);
      let value = colon < 0 ? "" : line.slice(colon + 1);
      if (value.startsWith(" ")) value = value.slice(1);
      if (field === "data") this.data.push(value);
    }
  }
  private event(): void {
    if (!this.data.length) return;
    const raw = this.data.join("\n"); this.data = [];
    if (this.ended) throw new Error("data after stream end");
    if (raw === "[DONE]") { this.ended = true; return; }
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
      if (choice.index !== undefined && choice.index !== 0) throw new Error("multiple choices unsupported");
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
      if (delta.tool_calls !== undefined) {
        if (!Array.isArray(delta.tool_calls)) throw new Error("invalid tool calls");
        for (const part of delta.tool_calls) {
          if (!Number.isInteger(part.index) || part.index < 0 || part.index >= 16) throw new Error("invalid tool call index");
          const slot = this.calls[part.index] ||= { id: "", name: "", args: "" };
          if (part.type != null && part.type !== "function") throw new Error("invalid tool type");
          for (const [key, val] of [["id", part.id], ["name", part.function?.name], ["args", part.function?.arguments]] as const) {
            if (val != null) { if (typeof val !== "string") throw new Error("invalid tool fragment"); slot[key] += val; }
          }
        }
      }
    }
  }
  result(): { turn: ChatTurn; tokens: number; usage?: UsageTokens } {
    if (this.buffer || this.data.length || !this.ended || !this.finish || this.tokens === null) throw new Error("incomplete stream or missing usage");
    const calls: NativeToolCall[] = finishToolCalls(this.calls.map((call,index) => ({ index, id: call.id || undefined, name: call.name, args: call.args })), this.scope);
    if ((this.finish === "tool_calls") !== (calls.length > 0)) throw new Error("tool call finish mismatch");
    if (this.finish === "length" && !this.content && !calls.length) throw new Error("response budget exhausted before visible output");
    return { turn: { role: "assistant", content: this.content, ...(calls.length ? { toolCalls: calls } : {}) }, tokens: this.tokens, ...(this.usage ? { usage: this.usage } : {}) };
  }
}
