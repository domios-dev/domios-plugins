import { ioValue, type HostIoSteps, type UsageTokens } from "@codeterm/plugin-sdk";
import { openAiMessage, pairToolCalls, finishToolCalls } from "./toolwire";
import type { ChatTurn, Endpoint, Profile } from "./types";
import { offeredTools } from "./policy";
import { openAiTools } from "./toolspec";
import { usageTokens } from "./stream";
import { composedPrompt } from "./prompt";
export function endpointRequest(endpoint: Endpoint, path: string, key: string | null) {
  if (!/^https?:\/\/[^\s?#]+$/.test(endpoint.baseUrl) || /\/\/[^/]*@/.test(endpoint.baseUrl)) throw new Error("invalid endpoint URL");
  return { url: `${endpoint.baseUrl.replace(/\/+$/, "")}${path}`,
    headers: { "content-type": "application/json", ...(key ? { authorization: `Bearer ${key}` } : {}) } };
}
export function* endpointKey(endpoint: Endpoint): HostIoSteps<string | null> {
  const key = endpoint.secret ? (yield* ioValue<string | null>({ op: "secretGet", name: endpoint.secret })) : null;
  if (endpoint.secret && !key) throw new Error("endpoint secret unavailable");
  return key;
}
export function* request(endpoint: Endpoint, profile: Profile, turns: ChatTurn[], key: string | null, remainingTokens: number, enableTools = true, stream = false): HostIoSteps<{ method: string; body: string; timeoutMs: number; url: string; headers: { authorization?: string | undefined; "content-type": string; }; }> {
  const names = enableTools ? offeredTools(profile, (yield* ioValue<boolean>({ op: "projectWriteAllowed", root: profile.root }))) : [];
  const tools = openAiTools(names);
  host.log("debug", `[rotterdom.request] tools=${tools.length} tab_list=${Number(names.includes("tab_list"))}`);
  const prompt = enableTools ? composedPrompt(profile, names) : { text: profile.systemPrompt, layers: [{ name: "decision", bytes: unescape(encodeURIComponent(profile.systemPrompt)).length }] };
  host.log("debug", `[rotterdom.prompt] layers=${prompt.layers.map(layer => `${layer.name}:${layer.bytes}`).join(",")}`);
  return { ...endpointRequest(endpoint, "/chat/completions", key), method: "POST",
    body: JSON.stringify({ temperature: profile.params?.temperature, top_p: profile.params?.top_p, seed: profile.params?.seed, model: profile.model, stream, ...(stream ? { stream_options: { include_usage: true } } : {}),
      ...(profile.params?.enable_thinking === undefined ? {} : { chat_template_kwargs: { enable_thinking: profile.params.enable_thinking } }),
      max_tokens: Math.min(4096, remainingTokens),
      messages: [{ role: "system", content: prompt.text }, ...pairToolCalls(turns).map(openAiMessage)],
      ...(tools.length ? { tools, tool_choice: "auto" } : {}) }), timeoutMs: profile.budgets.deadlineMs };
}
export function response(raw: string, scope?: string): { turn: ChatTurn; tokens: number; usage?: UsageTokens } {
  const data = JSON.parse(raw) as { error?: { message?: string }; choices?: { finish_reason?: unknown; message?: { content?: unknown; tool_calls?: unknown } }[]; usage?: { total_tokens?: number } };
  if (data.error) throw new Error(String(data.error.message || "endpoint error"));
  const message = data.choices?.[0]?.message;
  if (!message || (message.content != null && typeof message.content !== "string")) throw new Error("invalid assistant response");
  const calls = message.tool_calls;
  if (calls !== undefined && (!Array.isArray(calls) || calls.length > 16)) throw new Error("invalid tool calls");
  const parts = (calls || []).map((raw: unknown, index: number) => {
    if (!raw || typeof raw !== "object") throw new Error("invalid tool call");
    const call = raw as { id?: unknown; type?: unknown; function?: { name?: unknown; arguments?: unknown } };
    if (call.type !== "function" || (call.id !== undefined && typeof call.id !== "string") || typeof call.function?.name !== "string" || typeof call.function.arguments !== "string") throw new Error("invalid tool call");
    return { index, id: call.id as string | undefined, name: call.function.name, args: call.function.arguments };
  });
  const toolCalls = finishToolCalls(parts, scope);
  const tokens = data.usage?.total_tokens;
  if (typeof tokens !== "number" || !Number.isInteger(tokens) || tokens < 0) throw new Error("endpoint must report token usage for the token budget");
  const finish=data.choices?.[0]?.finish_reason;
  if (!["stop","tool_calls","length"].includes(String(finish)) || (finish === "tool_calls") !== (toolCalls.length > 0)) throw new Error("incomplete tool response");
  return { turn: { role: "assistant", content: message.content || "", ...(toolCalls.length ? { toolCalls } : {}) }, tokens, usage: usageTokens(data.usage) };
}
