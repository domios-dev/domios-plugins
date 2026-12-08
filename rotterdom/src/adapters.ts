import { ioValue, type HostIoSteps, type UsageTokens } from "@codeterm/plugin-sdk";
import type { ChatTurn, Endpoint, ImageAttachmentRef, Profile } from "./types";
import { resolveMaxOutputTokens, type ContextPreparedPrompt } from "./context";
import { offeredTools } from "./policy";
import { openAiTools } from "./toolspec";
import { composedPrompt } from "./prompt";
import { assertModelChatCapable } from "./catalog";
import {
  assertChatCapableEndpoint,
  buildEndpointRequest,
  openaiChatAdapter,
  resolveEndpointKey,
} from "./providers";
import { parseTruncatedChatResponse } from "./providers/openai";
import type { TruncatedStreamResult } from "./stream";

export function endpointRequest(endpoint: Endpoint, path: string, key: string | null) {
  return buildEndpointRequest(endpoint, path, key);
}

export function* endpointKey(endpoint: Endpoint): HostIoSteps<string | null> {
  return yield* resolveEndpointKey(endpoint);
}

export function buildPreparedRequest(
  endpoint: Endpoint,
  profile: Profile,
  key: string | null,
  prepared: ContextPreparedPrompt,
  stream = false,
  sessionId?: string,
  resolveImageUrl?: (ref: ImageAttachmentRef) => string | null,
): {
  method: string;
  body: string;
  timeoutMs: number;
  url: string;
  headers: Record<string, string>;
} {
  const adapter = assertChatCapableEndpoint(endpoint, profile.model);
  assertModelChatCapable(endpoint, profile.model);

  host.log(
    "debug",
    `[rotterdom.request] tools=${prepared.tools.length} tab_list=${Number(prepared.offeredNames.includes("tab_list"))}`,
  );
  // Debug logs emit ONLY layer names and byte/char lengths — never prompt content.
  host.log("debug", `[rotterdom.prompt] layers=${prepared.layerSummary}`);

  return adapter.buildChatRequest!({
    endpoint,
    model: profile.model,
    systemPrompt: prepared.systemPrompt,
    turns: prepared.wireTurns,
    tools: prepared.tools,
    maxTokens: prepared.maxOutputTokens,
    timeoutMs: profile.budgets.deadlineMs,
    stream,
    params: profile.params,
    key,
    ...(sessionId ? { sessionId } : {}),
    ...(resolveImageUrl ? { resolveImageUrl } : {}),
  });
}

export function* request(
  endpoint: Endpoint,
  profile: Profile,
  turns: ChatTurn[],
  key: string | null,
  remainingTokens: number,
  enableTools = true,
  stream = false,
): HostIoSteps<{
  method: string;
  body: string;
  timeoutMs: number;
  url: string;
  headers: Record<string, string>;
}> {
  const adapter = assertChatCapableEndpoint(endpoint, profile.model);
  assertModelChatCapable(endpoint, profile.model);

  const names = enableTools
    ? offeredTools(profile, yield* ioValue<boolean>({ op: "projectWriteAllowed", root: profile.root }))
    : [];
  const tools = openAiTools(names, profile);
  host.log("debug", `[rotterdom.request] tools=${tools.length} tab_list=${Number(names.includes("tab_list"))}`);

  const prompt = composedPrompt(profile, names);
  // Debug logs emit ONLY layer names and byte/char lengths — never prompt content.
  host.log(
    "debug",
    `[rotterdom.prompt] layers=${prompt.layers.map((layer) => `${layer.name}:${layer.bytes}B/${layer.chars}c`).join(",")}`,
  );

  return adapter.buildChatRequest!({
    endpoint,
    model: profile.model,
    systemPrompt: prompt.text,
    turns,
    tools,
    maxTokens: Math.max(1, Math.min(resolveMaxOutputTokens(profile, endpoint), remainingTokens)),
    timeoutMs: profile.budgets.deadlineMs,
    stream,
    params: profile.params,
    key,
  });
}

export function response(raw: string, scope?: string): { turn: ChatTurn; tokens: number; usage?: UsageTokens } {
  return openaiChatAdapter.parseChatResponse!(raw, scope);
}

export function truncatedResponse(raw: string): TruncatedStreamResult | null {
  return parseTruncatedChatResponse(raw);
}
