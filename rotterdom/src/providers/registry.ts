import type { ProviderAdapter, ProviderEndpoint, ProviderKind } from "./types";
import { openaiChatAdapter } from "./openai";
import { jevDecisionAdapter } from "./jev";

const BUILTIN_ADAPTERS: readonly ProviderAdapter[] = [openaiChatAdapter, jevDecisionAdapter];
const VALID_KINDS = new Set<ProviderKind>(["openai_chat", "decision_only"]);

export function resolveEndpointKind(endpoint: ProviderEndpoint): ProviderKind {
  const kind = endpoint.kind ?? "openai_chat";
  if (!VALID_KINDS.has(kind)) throw new Error(`unsupported provider kind: ${String(endpoint.kind)}`);
  return kind;
}

export function resolveProviderAdapter(endpoint: ProviderEndpoint): ProviderAdapter {
  const kind = resolveEndpointKind(endpoint);
  const adapterId = endpoint.adapter;
  if (adapterId !== undefined) {
    if (typeof adapterId !== "string" || !adapterId) throw new Error("invalid provider adapter id");
    const match = BUILTIN_ADAPTERS.find((a) => a.ids.includes(adapterId));
    if (!match) throw new Error(`unknown provider adapter: ${adapterId}`);
    if (match.kind !== kind) {
      throw new Error(`provider adapter ${adapterId} does not match kind ${kind}`);
    }
    return match;
  }
  const byKind = BUILTIN_ADAPTERS.find((a) => a.kind === kind);
  if (!byKind) throw new Error(`no adapter registered for provider kind: ${kind}`);
  return byKind;
}

export function isDecisionOnlyEndpoint(endpoint: ProviderEndpoint): boolean {
  return resolveEndpointKind(endpoint) === "decision_only";
}

export function assertChatCapableEndpoint(endpoint: ProviderEndpoint, modelId?: string): ProviderAdapter {
  const adapter = resolveProviderAdapter(endpoint);
  if (adapter.kind === "decision_only" || !adapter.buildChatRequest) {
    const label = modelId ? `${endpoint.id}/${modelId}` : endpoint.id;
    throw new Error(`decision_only provider/model (${label}) does not support chat or tool execution`);
  }
  return adapter;
}

export function registeredProviders(): readonly { kind: ProviderKind; ids: readonly string[] }[] {
  return BUILTIN_ADAPTERS.map((a) => ({ kind: a.kind, ids: a.ids }));
}
