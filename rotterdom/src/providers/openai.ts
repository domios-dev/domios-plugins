import { ioThen, type HostIoSteps, type UsageTokens } from "@codeterm/plugin-sdk";
import type {
  DecisionAnswer,
  DecisionFailure,
  DecisionQuestion,
  DecisionResponse,
  FetchResult,
  NamedDecisionQuestion,
} from "@codeterm/plugin-sdk";
import type { ChatTurn } from "../types";
import { finishToolCalls, openAiMessage, pairToolCalls } from "../toolwire";
import { usageTokens, type TruncatedStreamResult, type TruncatedToolCall } from "../stream";
import { wellFormedJson } from "../textCut";
import {
  buildEndpointRequest,
  parseDiscoveredModelsPayload,
  resolveEndpointKey,
  type ChatRequestInput,
  type DecisionExecutionInput,
  type DiscoveredModel,
  type ModelCapabilities,
  type ProviderAdapter,
  type ProviderEndpoint,
  type ProviderHttpRequest,
} from "./types";
import {
  parseOpenAiDecisionUsage,
  validateDecisionAnswer,
  validateDecisionQuestions,
} from "./decisionValidation";

const PROBABILITY_SCHEMA = { type: "number", minimum: 0, maximum: 1 };

function strictObject(properties: Record<string, unknown>) {
  return {
    type: "object",
    properties,
    required: Object.keys(properties),
    additionalProperties: false,
  };
}

function decisionQuestionSchema(question: DecisionQuestion): Record<string, unknown> {
  const type = { type: "string", enum: [question.type] };
  if (question.type === "noul") return strictObject({ type, p: PROBABILITY_SCHEMA });
  const labels =
    question.type === "choice"
      ? Object.keys(question.options)
      : question.levels.map((_, i) => String(i));
  if (!labels.length) throw new Error("empty decision options");
  return strictObject({
    type,
    ...(question.type === "choice"
      ? { choice: { type: "string", enum: labels } }
      : { score: { type: "number", minimum: 0, maximum: labels.length - 1 } }),
    probabilities: strictObject(Object.fromEntries(labels.map((key) => [key, PROBABILITY_SCHEMA]))),
    confidence: { type: ["number", "null"], minimum: 0, maximum: 1 },
  });
}

function* executeOpenAiDecision<T>(
  input: DecisionExecutionInput,
  batch: boolean,
  decode: (value: unknown, completion: Record<string, unknown>) => T,
): HostIoSteps<T | DecisionFailure> {
  if (input.remainingMs !== undefined && (!Number.isFinite(input.remainingMs) || input.remainingMs < 1)) {
    return { error: "timeout" };
  }
  if (!input.model) return { error: "unavailable" };

  let responseSchema: Record<string, unknown>;
  try {
    validateDecisionQuestions(input.questions);
    const properties = Object.fromEntries(
      Object.entries(input.questions).map(([name, spec]) => [name, decisionQuestionSchema(spec.question)]),
    );
    responseSchema = batch ? strictObject({ answers: strictObject(properties) }) : (properties.single as Record<string, unknown>);
  } catch {
    return { error: "invalid_response" };
  }

  const deadline = host.unixNowMs() + Math.min(input.remainingMs ?? 30000, input.maxDeadlineMs);
  try {
    const req = openaiChatAdapter.buildChatRequest!({
      endpoint: input.endpoint,
      model: input.model,
      systemPrompt:
        "Return only JSON matching the supplied schema. Evaluate each question using the shared state. Probabilities must sum to one; confidence is your estimated certainty, or null when unknown.",
      turns: [{ role: "user", content: JSON.stringify({ state: input.state, questions: input.questions }) }],
      tools: [],
      maxTokens: Math.min(4096, input.maxTokens),
      timeoutMs: input.maxDeadlineMs,
      stream: false,
      params: { temperature: 0 },
      key: input.key,
    });
    const body = JSON.parse(req.body) as Record<string, unknown>;
    body.response_format = {
      type: "json_schema",
      json_schema: { name: "domios_decision", strict: true, schema: responseSchema },
    };
    req.body = wellFormedJson(JSON.stringify(body));
    req.timeoutMs = Math.floor(deadline - host.unixNowMs());
    if (req.timeoutMs < 1) return { error: "timeout" };

    return yield* ioThen(host.io.fetch(req), (result: FetchResult): T | DecisionFailure => {
      if (host.unixNowMs() >= deadline || /timeout|timed out|deadline/i.test(result.error || "")) {
        return { error: "timeout" };
      }
      if (result.error || !result.status || result.status < 200 || result.status >= 300) {
        return { error: "transport" };
      }
      try {
        const completion = JSON.parse(result.body || "{}") as Record<string, unknown>;
        const choices = completion.choices as
          | { message?: { content?: unknown; tool_calls?: unknown[] }; finish_reason?: unknown }[]
          | undefined;
        const message = choices?.[0]?.message;
        if (
          completion.error ||
          typeof message?.content !== "string" ||
          message.tool_calls?.length ||
          choices?.[0]?.finish_reason === "length"
        ) {
          throw new Error("invalid decision completion");
        }
        return decode(JSON.parse(message.content), completion);
      } catch {
        return { error: "invalid_response" };
      }
    });
  } catch {
    return { error: "transport" };
  }
}

export function parseTruncatedChatResponse(raw: string): TruncatedStreamResult | null {
  let data: {
    error?: { message?: string };
    choices?: { finish_reason?: unknown; message?: { content?: unknown; reasoning_content?: unknown; reasoning?: unknown; tool_calls?: unknown } }[];
    usage?: { total_tokens?: number };
  };
  try {
    data = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!data || typeof data !== "object" || data.error) return null;
  const choice = data.choices?.[0];
  if (choice?.finish_reason !== "length") return null;
  const message = choice.message;
  if (!message || (message.content != null && typeof message.content !== "string")) return null;
  const tokens = data.usage?.total_tokens;
  if (typeof tokens !== "number" || !Number.isInteger(tokens) || tokens < 0) return null;
  const rawCalls = message.tool_calls;
  if (rawCalls !== undefined && (!Array.isArray(rawCalls) || rawCalls.length > 16)) return null;
  const calls: TruncatedToolCall[] = [];
  for (let index = 0; index < (rawCalls || []).length; index++) {
    const item = rawCalls![index];
    if (!item || typeof item !== "object") return null;
    const c = item as { id?: unknown; type?: unknown; function?: { name?: unknown; arguments?: unknown } };
    if (c.type != null && c.type !== "function") return null;
    calls.push({
      index,
      id: typeof c.id === "string" ? c.id : "",
      name: typeof c.function?.name === "string" ? c.function.name : "",
      args: typeof c.function?.arguments === "string" ? c.function.arguments : "",
    });
  }
  const reasoningRaw = message.reasoning_content ?? message.reasoning;
  const usage = usageTokens(data.usage);
  return {
    content: typeof message.content === "string" ? message.content : "",
    reasoning: typeof reasoningRaw === "string" ? reasoningRaw : "",
    calls,
    tokens,
    ...(usage ? { usage } : {}),
  };
}

export const openaiChatAdapter: ProviderAdapter = {
  kind: "openai_chat",
  ids: ["openai_chat", "openai"],
  supportsCalibratedChoiceConfidence: false,
  supportsQuestionBatch: true,

  defaultCapabilities(): ModelCapabilities {
    return { toolCalls: true, streaming: true, reasoning: false, decisionOnly: false };
  },

  endpointRequest(endpoint: ProviderEndpoint, path: string, key: string | null) {
    return buildEndpointRequest(endpoint, path, key);
  },

  endpointKey(endpoint: ProviderEndpoint) {
    return resolveEndpointKey(endpoint);
  },

  *discoverModels(
    endpoint: ProviderEndpoint,
    key: string | null,
    timeoutMs: number,
  ): HostIoSteps<DiscoveredModel[] | null> {
    if (endpoint.discoverModels === false) return null;
    try {
      const req = buildEndpointRequest(endpoint, "/models", key);
      return yield* ioThen(
        host.io.fetch({ ...req, method: "GET", timeoutMs: Math.max(1, Math.min(30000, timeoutMs)) }),
        (result: FetchResult) => {
          if (result.error || !result.status || result.status < 200 || result.status >= 300) return null;
          return parseDiscoveredModelsPayload(result.body);
        },
      );
    } catch {
      return null;
    }
  },

  buildChatRequest(input: ChatRequestInput): ProviderHttpRequest {
    const base = buildEndpointRequest(input.endpoint, "/chat/completions", input.key);
    const body: Record<string, unknown> = {
      temperature: input.params?.temperature,
      top_p: input.params?.top_p,
      seed: input.params?.seed,
      model: input.model,
      stream: input.stream,
      ...(input.stream ? { stream_options: { include_usage: true } } : {}),
      ...(input.params?.enable_thinking === undefined
        ? {}
        : { chat_template_kwargs: { enable_thinking: input.params.enable_thinking } }),
      max_tokens: Math.max(1, Math.min(10_000_000, Math.floor(input.maxTokens))),
      messages: [
        { role: "system", content: input.systemPrompt },
        ...pairToolCalls(input.turns).map((turn) => openAiMessage(turn, input.resolveImageUrl)),
      ],
      ...(input.tools.length ? { tools: input.tools, tool_choice: "auto" } : {}),
      // Opt-in only: OpenAI routes requests sharing a key to the same prompt-cache worker, while strict
      // OpenAI-compatible servers (some gateways, older llama-server builds) reject fields they do not know.
      ...(input.endpoint.promptCacheKey === true && input.sessionId ? { prompt_cache_key: input.sessionId } : {}),
    };
    return {
      ...base,
      method: "POST",
      // Every chat request is well-formed: a lone surrogate anywhere in the history becomes U+FFFD here.
      body: wellFormedJson(JSON.stringify(body)),
      timeoutMs: input.timeoutMs,
    };
  },

  parseChatResponse(raw: string, scope?: string): { turn: ChatTurn; tokens: number; usage?: UsageTokens } {
    const data = JSON.parse(raw) as {
      error?: { message?: string };
      choices?: { finish_reason?: unknown; message?: { content?: unknown; tool_calls?: unknown } }[];
      usage?: { total_tokens?: number };
    };
    if (data.error) throw new Error(String(data.error.message || "endpoint error"));
    const message = data.choices?.[0]?.message;
    if (!message || (message.content != null && typeof message.content !== "string")) {
      throw new Error("invalid assistant response");
    }
    const calls = message.tool_calls;
    if (calls !== undefined && (!Array.isArray(calls) || calls.length > 16)) {
      throw new Error("invalid tool calls");
    }
    const parts = (calls || []).map((item: unknown, index: number) => {
      if (!item || typeof item !== "object") throw new Error("invalid tool call");
      const c = item as { id?: unknown; type?: unknown; function?: { name?: unknown; arguments?: unknown } };
      if (
        c.type !== "function" ||
        (c.id !== undefined && typeof c.id !== "string") ||
        typeof c.function?.name !== "string" ||
        typeof c.function.arguments !== "string"
      ) {
        throw new Error("invalid tool call");
      }
      return { index, id: c.id as string | undefined, name: c.function.name, args: c.function.arguments };
    });
    const toolCalls = finishToolCalls(parts, scope);
    const tokens = data.usage?.total_tokens;
    if (typeof tokens !== "number" || !Number.isInteger(tokens) || tokens < 0) {
      throw new Error("endpoint must report token usage for the token budget");
    }
    const finish = data.choices?.[0]?.finish_reason;
    if (!["stop", "tool_calls", "length"].includes(String(finish)) || (finish === "tool_calls") !== (toolCalls.length > 0)) {
      throw new Error("incomplete tool response");
    }
    return {
      turn: { role: "assistant", content: message.content || "", ...(toolCalls.length ? { toolCalls } : {}) },
      tokens,
      usage: usageTokens(data.usage),
    };
  },

  *decide(input: DecisionExecutionInput): HostIoSteps<DecisionAnswer | DecisionFailure> {
    const single = input.questions.single as NamedDecisionQuestion | undefined;
    if (!single) return { error: "invalid_response" };
    return yield* executeOpenAiDecision(input, false, (value) =>
      validateDecisionAnswer(single.question, value, { noulKey: "p" }),
    );
  },

  *decideQuestions(input: DecisionExecutionInput): HostIoSteps<DecisionResponse | DecisionFailure> {
    return yield* executeOpenAiDecision(input, true, (value, completion): DecisionResponse => {
      const answers = (value as { answers?: Record<string, unknown> })?.answers;
      if (!answers || typeof answers !== "object" || Array.isArray(answers)) {
        throw new Error("invalid answer set");
      }
      const expectedKeys = Object.keys(input.questions);
      if (Object.keys(answers).length !== expectedKeys.length) throw new Error("invalid answer set");
      const decoded: Record<string, DecisionAnswer> = {};
      for (const [name, spec] of Object.entries(input.questions)) {
        if (!Object.prototype.hasOwnProperty.call(answers, name)) throw new Error("missing answer");
        decoded[name] = validateDecisionAnswer(spec.question, answers[name], { noulKey: "p" });
      }
      return { answers: decoded, usage: parseOpenAiDecisionUsage(completion.usage) };
    });
  },
};
