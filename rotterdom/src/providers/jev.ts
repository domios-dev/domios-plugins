import { ioThen, type HostIoSteps } from "@codeterm/plugin-sdk";
import type {
  DecisionAnswer,
  DecisionFailure,
  DecisionResponse,
  FetchResult,
  NamedDecisionQuestion,
} from "@codeterm/plugin-sdk";
import { wellFormedJson } from "../textCut";
import {
  buildEndpointRequest,
  parseDiscoveredModelsPayload,
  resolveEndpointKey,
  type DecisionExecutionInput,
  type DiscoveredModel,
  type ModelCapabilities,
  type ProviderAdapter,
  type ProviderEndpoint,
} from "./types";
import {
  parseSystemOneUsage,
  validateDecisionAnswer,
  validateDecisionQuestions,
} from "./decisionValidation";

function encodeSystemOneQuestion(spec: NamedDecisionQuestion): Record<string, unknown> {
  const { question, instructions } = spec;
  if (question.type === "choice") {
    return { type: "choice", instructions, criteria: question.options };
  }
  if (question.type === "score") {
    return { type: "score", instructions, criteria: question.levels };
  }
  const encoded: Record<string, unknown> = { type: "noul", instructions };
  if (question.criteria != null) {
    encoded.criteria = { true: question.criteria.true, false: question.criteria.false };
  }
  return encoded;
}

export function buildSystemOneRequestBody(
  model: string,
  state: unknown,
  questions: Record<string, NamedDecisionQuestion>,
): Record<string, unknown> {
  const encodedQuestions: Record<string, unknown> = {};
  for (const [name, spec] of Object.entries(questions)) {
    encodedQuestions[name] = encodeSystemOneQuestion(spec);
  }
  return { model, state, questions: encodedQuestions };
}

export function parseSystemOneResponse(
  questions: Record<string, NamedDecisionQuestion>,
  body: unknown,
): DecisionResponse {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new Error("invalid system one response");
  }
  const payload = body as Record<string, unknown>;
  if (payload.error) throw new Error("endpoint returned error");
  const rawAnswers = payload.answers;
  if (!rawAnswers || typeof rawAnswers !== "object" || Array.isArray(rawAnswers)) {
    throw new Error("missing system one answers");
  }
  const answersObj = rawAnswers as Record<string, unknown>;
  const expectedNames = Object.keys(questions);
  if (Object.keys(answersObj).length !== expectedNames.length) {
    throw new Error("mismatched system one answer count");
  }
  const answers: Record<string, DecisionAnswer> = {};
  for (const [name, spec] of Object.entries(questions)) {
    if (!Object.prototype.hasOwnProperty.call(answersObj, name)) {
      throw new Error(`missing answer: ${name}`);
    }
    answers[name] = validateDecisionAnswer(spec.question, answersObj[name], { noulKey: "noul" });
  }
  const usage = parseSystemOneUsage(payload.usage);
  return { answers, usage };
}

function* executeSystemOne(
  input: DecisionExecutionInput,
  questions: Record<string, NamedDecisionQuestion>,
): HostIoSteps<DecisionResponse | DecisionFailure> {
  if (input.remainingMs !== undefined && (!Number.isFinite(input.remainingMs) || input.remainingMs < 1)) {
    return { error: "timeout" };
  }
  if (!input.model) return { error: "unavailable" };

  try {
    validateDecisionQuestions(questions);
  } catch {
    return { error: "invalid_response" };
  }

  const deadline = host.unixNowMs() + Math.min(input.remainingMs ?? 30000, input.maxDeadlineMs);
  const timeoutMs = Math.floor(deadline - host.unixNowMs());
  if (timeoutMs < 1) return { error: "timeout" };

  try {
    const req = buildEndpointRequest(input.endpoint, input.endpoint.decisionPath ?? "", input.key);
    const body = wellFormedJson(JSON.stringify(buildSystemOneRequestBody(input.model, input.state, questions)));
    return yield* ioThen(
      host.io.fetch({ ...req, method: "POST", body, timeoutMs }),
      (result: FetchResult): DecisionResponse | DecisionFailure => {
        if (host.unixNowMs() >= deadline || /timeout|timed out|deadline/i.test(result.error || "")) {
          return { error: "timeout" };
        }
        if (result.error || !result.status || result.status < 200 || result.status >= 300) {
          return { error: "transport" };
        }
        try {
          return parseSystemOneResponse(questions, JSON.parse(result.body || "{}"));
        } catch {
          return { error: "invalid_response" };
        }
      },
    );
  } catch {
    return { error: "transport" };
  }
}

/**
 * Built-in TypeSafe Jev / System One decision-only provider adapter.
 * Intentionally omits chat/streaming codecs and never exposes tool capabilities.
 */
export const jevDecisionAdapter: ProviderAdapter = {
  kind: "decision_only",
  ids: ["jev", "typesafe_system_one", "decision_only"],
  supportsCalibratedChoiceConfidence: true,
  supportsQuestionBatch: true,

  defaultCapabilities(): ModelCapabilities {
    return { toolCalls: false, streaming: false, reasoning: false, decisionOnly: true };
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
    if (endpoint.discoverModels !== true) return null;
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

  *decide(input: DecisionExecutionInput): HostIoSteps<DecisionAnswer | DecisionFailure> {
    const single = input.questions.single ?? input.questions.q;
    if (!single) return { error: "invalid_response" };
    const result = yield* executeSystemOne(input, { q: single });
    if ("error" in result) return result;
    return result.answers.q;
  },

  *decideQuestions(input: DecisionExecutionInput): HostIoSteps<DecisionResponse | DecisionFailure> {
    return yield* executeSystemOne(input, input.questions);
  },
};
