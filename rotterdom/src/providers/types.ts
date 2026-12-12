import { ioValue, type HostIoSteps, type UsageTokens } from "@codeterm/plugin-sdk";
import type {
  DecisionAnswer,
  DecisionFailure,
  DecisionResponse,
  NamedDecisionQuestion,
} from "@codeterm/plugin-sdk";
import type { ChatTurn, ImageAttachmentRef } from "../types";

export type ProviderKind = "openai_chat" | "decision_only";

export interface ModelCapabilities {
  toolCalls: boolean;
  streaming: boolean;
  reasoning: boolean;
  vision?: boolean;
  decisionOnly?: boolean;
}

export interface StructuredModelDeclaration {
  id: string;
  displayName?: string;
  contextWindow?: number | null;
  maxOutputTokens?: number | null;
  vision?: boolean;
  capabilities?: Partial<ModelCapabilities>;
  group?: string;
  description?: string;
  available?: boolean;
}

export type ModelDeclaration = string | StructuredModelDeclaration;

export interface ProviderEndpoint {
  id: string;
  baseUrl: string;
  secret?: string;
  models: ModelDeclaration[];
  kind?: ProviderKind;
  adapter?: string;
  group?: string;
  displayName?: string;
  decisionPath?: string;
  discoverModels?: boolean;
  /** Send the session id as `prompt_cache_key` (OpenAI-style cache affinity). Off unless set: some servers reject unknown fields. */
  promptCacheKey?: boolean;
}

export interface ModelSpec {
  id: string;
  displayName: string;
  endpointId: string;
  providerKind: ProviderKind;
  contextWindow: number | null;
  maxOutputTokens?: number | null;
  capabilities: ModelCapabilities;
  available: boolean;
  group?: string;
  description?: string;
}

export interface DiscoveredModel {
  id: string;
  displayName?: string;
  contextWindow: number | null;
  maxOutputTokens?: number | null;
  capabilities?: Partial<ModelCapabilities>;
  group?: string;
  description?: string;
}

export interface ChatRequestParams {
  temperature?: number;
  top_p?: number;
  seed?: number;
  enable_thinking?: boolean;
}

export interface ChatRequestInput {
  endpoint: ProviderEndpoint;
  model: string;
  systemPrompt: string;
  turns: ChatTurn[];
  tools: unknown[];
  maxTokens: number;
  timeoutMs: number;
  stream: boolean;
  params?: ChatRequestParams;
  key: string | null;
  /** The chat session this request continues; sent as `prompt_cache_key` only when the endpoint opts in. */
  sessionId?: string;
  /** Resolves reference-only image attachments to OpenAI `image_url` values for vision-capable models. */
  resolveImageUrl?: (ref: ImageAttachmentRef) => string | null;
}

export interface ProviderHttpRequest {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: string;
  timeoutMs: number;
}

export interface DecisionExecutionInput {
  endpoint: ProviderEndpoint;
  model: string;
  state: unknown;
  questions: Record<string, NamedDecisionQuestion>;
  remainingMs: number | undefined;
  maxDeadlineMs: number;
  maxTokens: number;
  key: string | null;
}

export interface ProviderAdapter {
  readonly kind: ProviderKind;
  readonly ids: readonly string[];
  readonly supportsCalibratedChoiceConfidence: boolean;
  readonly supportsQuestionBatch: boolean;
  defaultCapabilities(): ModelCapabilities;
  endpointRequest(
    endpoint: ProviderEndpoint,
    path: string,
    key: string | null,
  ): { url: string; headers: Record<string, string> };
  endpointKey(endpoint: ProviderEndpoint): HostIoSteps<string | null>;
  discoverModels(
    endpoint: ProviderEndpoint,
    key: string | null,
    timeoutMs: number,
  ): HostIoSteps<DiscoveredModel[] | null>;
  buildChatRequest?(input: ChatRequestInput): ProviderHttpRequest;
  parseChatResponse?(raw: string, scope?: string): { turn: ChatTurn; tokens: number; usage?: UsageTokens };
  decide(input: DecisionExecutionInput): HostIoSteps<DecisionAnswer | DecisionFailure>;
  decideQuestions(input: DecisionExecutionInput): HostIoSteps<DecisionResponse | DecisionFailure>;
}

export function validateEndpointUrl(baseUrl: string): string {
  if (typeof baseUrl !== "string" || !/^https?:\/\/[^\s?#]+$/.test(baseUrl) || /\/\/[^/]*@/.test(baseUrl)) {
    throw new Error("invalid endpoint URL");
  }
  return baseUrl.replace(/\/+$/, "");
}

export function buildEndpointRequest(
  endpoint: ProviderEndpoint,
  path: string,
  key: string | null,
): { url: string; headers: Record<string, string> } {
  const base = validateEndpointUrl(endpoint.baseUrl);
  const suffix = path ? (path.startsWith("/") ? path : `/${path}`) : "";
  return {
    url: `${base}${suffix}`,
    headers: {
      "content-type": "application/json",
      ...(key ? { authorization: `Bearer ${key}` } : {}),
    },
  };
}

export function* resolveEndpointKey(endpoint: ProviderEndpoint): HostIoSteps<string | null> {
  const key = endpoint.secret
    ? (yield* ioValue<string | null>({ op: "secretGet", name: endpoint.secret }))
    : null;
  if (endpoint.secret && !key) throw new Error("endpoint secret unavailable");
  return key;
}

function positiveInt(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : null;
}

/** Extracts a reported operational context window without fabricating estimates or using training length. */
export function extractContextWindow(raw: Record<string, unknown>): number | null {
  const meta = raw.meta;
  if (meta && typeof meta === "object" && !Array.isArray(meta)) {
    const parsed = positiveInt((meta as Record<string, unknown>).n_ctx);
    if (parsed !== null) return parsed;
  }
  for (const field of ["n_ctx", "context_length", "max_context_length", "max_model_len"]) {
    const parsed = positiveInt(raw[field]);
    if (parsed !== null) return parsed;
  }
  return null;
}

/** Extracts a reported max output token limit without ever fabricating an estimate. */
export function extractMaxOutputTokens(raw: Record<string, unknown>): number | null {
  for (const field of ["max_output_tokens", "max_completion_tokens"]) {
    const parsed = positiveInt(raw[field]);
    if (parsed !== null) return parsed;
  }
  return null;
}

export function propsUrlForEndpoint(baseUrl: string): string {
  const base = validateEndpointUrl(baseUrl);
  const root = base.replace(/\/v1$/i, "");
  return `${root}/props`;
}

/** Extracts `modalities.vision` boolean from a llama.cpp-style `/props` response, or null when absent/invalid. */
export function parseEndpointPropsVision(body: string | undefined): boolean | null {
  try {
    const parsed = JSON.parse(body || "{}") as { modalities?: { vision?: unknown } };
    if (typeof parsed?.modalities?.vision === "boolean") {
      return parsed.modalities.vision;
    }
    return null;
  } catch {
    return null;
  }
}

export function parseDiscoveredModelsPayload(body: string | undefined): DiscoveredModel[] | null {
  try {
    const parsed = JSON.parse(body || "{}") as { data?: unknown };
    if (!Array.isArray(parsed.data)) return null;
    const seen = new Set<string>();
    const out: DiscoveredModel[] = [];
    for (const entry of parsed.data) {
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
      const item = entry as Record<string, unknown>;
      if (typeof item.id !== "string" || !item.id || seen.has(item.id)) continue;
      seen.add(item.id);
      const displayName = typeof item.name === "string" && item.name ? item.name : item.id;
      const contextWindow = extractContextWindow(item);
      const maxOutputTokens = extractMaxOutputTokens(item);
      const capabilities: Partial<ModelCapabilities> = {};
      if (typeof item.supports_tools === "boolean") capabilities.toolCalls = item.supports_tools;
      if (typeof item.supports_streaming === "boolean") capabilities.streaming = item.supports_streaming;
      if (typeof item.supports_reasoning === "boolean") capabilities.reasoning = item.supports_reasoning;
      if (typeof item.supports_vision === "boolean") capabilities.vision = item.supports_vision;
      if (typeof item.vision === "boolean") capabilities.vision = item.vision;
      const rawModalities = item.modalities;
      if (rawModalities && typeof rawModalities === "object" && !Array.isArray(rawModalities)) {
        const m = rawModalities as Record<string, unknown>;
        if (typeof m.vision === "boolean") capabilities.vision = m.vision;
      }
      const rawCaps = item.capabilities;
      if (rawCaps && typeof rawCaps === "object" && !Array.isArray(rawCaps)) {
        const c = rawCaps as Record<string, unknown>;
        if (typeof c.toolCalls === "boolean") capabilities.toolCalls = c.toolCalls;
        if (typeof c.tool_calls === "boolean") capabilities.toolCalls = c.tool_calls;
        if (typeof c.streaming === "boolean") capabilities.streaming = c.streaming;
        if (typeof c.reasoning === "boolean") capabilities.reasoning = c.reasoning;
        if (typeof c.vision === "boolean") capabilities.vision = c.vision;
      }
      out.push({
        id: item.id,
        displayName,
        contextWindow,
        ...(maxOutputTokens !== null ? { maxOutputTokens } : {}),
        ...(Object.keys(capabilities).length ? { capabilities } : {}),
        ...(typeof item.group === "string" && item.group ? { group: item.group } : {}),
        ...(typeof item.description === "string" && item.description ? { description: item.description } : {}),
      });
    }
    return out;
  } catch {
    return null;
  }
}

export function declarationId(entry: ModelDeclaration): string {
  return typeof entry === "string" ? entry : entry.id;
}
