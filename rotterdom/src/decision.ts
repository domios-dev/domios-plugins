import type {
  DecisionAnswer,
  DecisionFailure,
  DecisionModelCapability,
  DecisionModelInfo,
  DecisionPrimitives,
  DecisionQuestionsRequest,
  DecisionRequest,
  DecisionResponse,
  HostIoSteps,
  IoExports,
} from "@codeterm/plugin-sdk";
import { settings } from "./config";
import { listDecisionModels } from "./catalog";
import {
  declarationId,
  resolveProviderAdapter,
  type ProviderAdapter,
  type ProviderEndpoint,
} from "./providers";

interface DecisionSelection {
  endpoints: ProviderEndpoint[];
  endpoint: ProviderEndpoint;
  adapter: ProviderAdapter;
  model: string;
  maxDeadlineMs: number;
  maxTokens: number;
}

interface ExtendedDecisionConfig {
  profile?: string;
  endpoint?: string;
  model?: string;
  deadlineMs?: number;
  tokens?: number;
}

let selectedModel = "";

function resolveDecisionSelection(): DecisionSelection {
  const s = settings();
  const endpoints = s.endpoints as unknown as ProviderEndpoint[];
  const decisionCfg = (s.decision ?? {}) as ExtendedDecisionConfig;

  if (decisionCfg.endpoint) {
    const endpoint = endpoints.find((e) => e.id === decisionCfg.endpoint);
    if (!endpoint) throw new Error("decision endpoint unavailable");
    const adapter = resolveProviderAdapter(endpoint);
    const deadlineMs = decisionCfg.deadlineMs ?? 30000;
    const tokens = decisionCfg.tokens ?? 4096;
    if (
      !Number.isInteger(deadlineMs) ||
      deadlineMs <= 0 ||
      deadlineMs > 3600000 ||
      !Number.isInteger(tokens) ||
      tokens <= 0 ||
      tokens > 1000000
    ) {
      throw new Error("invalid decision budget");
    }
    const defaultModel = endpoint.models?.[0] ? declarationId(endpoint.models[0]) : "";
    return {
      endpoints,
      endpoint,
      adapter,
      model: selectedModel || decisionCfg.model || defaultModel,
      maxDeadlineMs: deadlineMs,
      maxTokens: tokens,
    };
  }

  const profile = s.profiles.find((p) => p.id === (decisionCfg.profile || s.defaultProfile));
  const endpoint = endpoints.find((e) => e.id === profile?.endpoint);
  if (!profile || !endpoint) throw new Error("decision profile unavailable");
  if (
    !Number.isInteger(profile.budgets?.deadlineMs) ||
    profile.budgets.deadlineMs <= 0 ||
    profile.budgets.deadlineMs > 3600000 ||
    !Number.isInteger(profile.budgets?.tokens) ||
    profile.budgets.tokens <= 0 ||
    profile.budgets.tokens > 1000000
  ) {
    throw new Error("invalid decision budget");
  }
  const adapter = resolveProviderAdapter(endpoint);
  return {
    endpoints,
    endpoint,
    adapter,
    model: selectedModel || decisionCfg.model || profile.model,
    maxDeadlineMs: profile.budgets.deadlineMs,
    maxTokens: profile.budgets.tokens,
  };
}

function* models(binaryFingerprint?: string | null): HostIoSteps<DecisionModelInfo[]> {
  try {
    const selected = resolveDecisionSelection();
    return yield* listDecisionModels(selected.endpoints, {
      endpointId: selected.endpoint.id,
      timeoutMs: Math.min(30000, selected.maxDeadlineMs),
      binaryFingerprint,
    });
  } catch {
    return [];
  }
}

export function resetSelectedDecisionModel(): void {
  selectedModel = "";
}

const decisionModel: IoExports<DecisionModelCapability> = {
  supportsCalibratedChoiceConfidence() {
    try {
      return resolveDecisionSelection().adapter.supportsCalibratedChoiceConfidence;
    } catch {
      return false;
    }
  },
  supportsQuestionBatch() {
    try {
      return resolveDecisionSelection().adapter.supportsQuestionBatch;
    } catch {
      return true;
    }
  },
  primitives(): DecisionPrimitives {
    return { choice: true, noul: true, score: true };
  },
  models,
  modelId() {
    try {
      return resolveDecisionSelection().model || null;
    } catch {
      return null;
    }
  },
  selectModel(id) {
    if (typeof id !== "string" || !id) return false;
    selectedModel = id;
    return true;
  },
  metadata() {
    try {
      const selected = resolveDecisionSelection();
      return {
        display_name: selected.endpoint.displayName || "Rotterdom",
        server_address: selected.endpoint.baseUrl,
      };
    } catch {
      return { display_name: "Rotterdom" };
    }
  },
  *decide(input: DecisionRequest, remainingMs?: number): HostIoSteps<DecisionAnswer | DecisionFailure> {
    if (remainingMs !== undefined && (!Number.isFinite(remainingMs) || remainingMs < 1)) {
      return { error: "timeout" };
    }
    let selected: DecisionSelection;
    let key: string | null;
    try {
      selected = resolveDecisionSelection();
      key = yield* selected.adapter.endpointKey(selected.endpoint);
    } catch {
      return { error: "unavailable" };
    }
    if (!selected.model) return { error: "unavailable" };
    return yield* selected.adapter.decide({
      endpoint: selected.endpoint,
      model: selected.model,
      state: input.state,
      questions: { single: { instructions: input.instructions, question: input.question } },
      remainingMs,
      maxDeadlineMs: selected.maxDeadlineMs,
      maxTokens: selected.maxTokens,
      key,
    });
  },
  *decideQuestions(
    input: DecisionQuestionsRequest,
    remainingMs?: number,
  ): HostIoSteps<DecisionFailure | DecisionResponse> {
    if (remainingMs !== undefined && (!Number.isFinite(remainingMs) || remainingMs < 1)) {
      return { error: "timeout" };
    }
    let selected: DecisionSelection;
    let key: string | null;
    try {
      selected = resolveDecisionSelection();
      key = yield* selected.adapter.endpointKey(selected.endpoint);
    } catch {
      return { error: "unavailable" };
    }
    if (!selected.model) return { error: "unavailable" };
    return yield* selected.adapter.decideQuestions({
      endpoint: selected.endpoint,
      model: selected.model,
      state: input.state,
      questions: input.questions,
      remainingMs,
      maxDeadlineMs: selected.maxDeadlineMs,
      maxTokens: selected.maxTokens,
      key,
    });
  },
};

export default decisionModel;
