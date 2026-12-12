import { ioThen, type DecisionModelInfo, type FetchResult, type HostIoSteps, type Model } from "@codeterm/plugin-sdk";
import {
  declarationId,
  parseEndpointPropsVision,
  propsUrlForEndpoint,
  resolveEndpointKind,
  resolveProviderAdapter,
  type DiscoveredModel,
  type ModelCapabilities,
  type ModelDeclaration,
  type ModelSpec,
  type ProviderEndpoint,
  type StructuredModelDeclaration,
} from "./providers";

const CACHE_TTL_MS = 60_000;
const CACHE_MAX_ENTRIES = 16;

export const CATALOG_CACHE_TTL_MS = CACHE_TTL_MS;
export const MAX_REPORTED_TOKENS = 10_000_000;

interface EndpointDiscoveryEntry {
  baseUrl: string;
  discoveredAtMs: number;
  models: DiscoveredModel[];
}

interface CatalogCacheBucket {
  fingerprint: string;
  byEndpoint: Map<string, EndpointDiscoveryEntry>;
}

interface PropsVisionEntry {
  discoveredAtMs: number;
  vision: boolean;
}

const discoveryCache = new Map<string, CatalogCacheBucket>();
const propsVisionCache = new Map<string, PropsVisionEntry>();

export function clearCatalogCache(): void {
  discoveryCache.clear();
  propsVisionCache.clear();
}

export function normalizeModelDeclaration(
  entry: ModelDeclaration,
  endpoint: ProviderEndpoint,
): StructuredModelDeclaration {
  const kind = resolveEndpointKind(endpoint);
  if (typeof entry === "string") {
    if (!entry) throw new Error("empty model id");
    return { id: entry };
  }
  if (!entry || typeof entry !== "object" || Array.isArray(entry) || typeof entry.id !== "string" || !entry.id) {
    throw new Error("invalid model declaration");
  }
  if (
    entry.contextWindow !== undefined &&
    entry.contextWindow !== null &&
    (typeof entry.contextWindow !== "number" ||
      !Number.isSafeInteger(entry.contextWindow) ||
      entry.contextWindow <= 0)
  ) {
    throw new Error(`invalid contextWindow for model ${entry.id}`);
  }
  if (
    entry.maxOutputTokens !== undefined &&
    entry.maxOutputTokens !== null &&
    (typeof entry.maxOutputTokens !== "number" ||
      !Number.isSafeInteger(entry.maxOutputTokens) ||
      entry.maxOutputTokens <= 0)
  ) {
    throw new Error(`invalid maxOutputTokens for model ${entry.id}`);
  }
  if (entry.vision !== undefined && typeof entry.vision !== "boolean") {
    throw new Error(`invalid vision for model ${entry.id}`);
  }
  if (kind === "decision_only" && entry.vision === true) {
    throw new Error(`decision_only model ${entry.id} cannot enable chat or tool capabilities`);
  }
  if (entry.capabilities !== undefined) {
    if (!entry.capabilities || typeof entry.capabilities !== "object" || Array.isArray(entry.capabilities)) {
      throw new Error(`invalid capabilities for model ${entry.id}`);
    }
    for (const key of ["toolCalls", "streaming", "reasoning", "vision", "decisionOnly"] as const) {
      const value = entry.capabilities[key];
      if (value !== undefined && typeof value !== "boolean") {
        throw new Error(`invalid capability ${key} for model ${entry.id}`);
      }
    }
    if (
      kind === "decision_only" &&
      (entry.capabilities.toolCalls === true ||
        entry.capabilities.streaming === true ||
        entry.capabilities.reasoning === true ||
        entry.capabilities.vision === true ||
        entry.capabilities.decisionOnly === false)
    ) {
      throw new Error(`decision_only model ${entry.id} cannot enable chat or tool capabilities`);
    }
  }
  return entry;
}

export function isModelDeclaredOnEndpoint(endpoint: ProviderEndpoint, modelId: string): boolean {
  return (endpoint.models || []).some((entry) => declarationId(entry) === modelId);
}

export function findDeclaredModel(
  endpoint: ProviderEndpoint,
  modelId: string,
): StructuredModelDeclaration | null {
  for (const entry of endpoint.models || []) {
    if (declarationId(entry) === modelId) {
      return normalizeModelDeclaration(entry, endpoint);
    }
  }
  return null;
}

/** Fingerprint covers config metadata only (never secret values). */
export function catalogFingerprint(
  endpoints: readonly ProviderEndpoint[],
  extraFingerprint?: string | null,
): string {
  const shape = endpoints.map((e) => ({
    id: e.id,
    baseUrl: e.baseUrl,
    kind: e.kind ?? "openai_chat",
    adapter: e.adapter ?? null,
    secret: e.secret ?? null,
    group: e.group ?? null,
    discoverModels: e.discoverModels ?? null,
    models: (e.models || []).map((m) =>
      typeof m === "string"
        ? m
        : {
            id: m.id,
            displayName: m.displayName ?? null,
            contextWindow: m.contextWindow ?? null,
            maxOutputTokens: m.maxOutputTokens ?? null,
            vision: m.vision ?? null,
            capabilities: m.capabilities ?? null,
            group: m.group ?? null,
            description: m.description ?? null,
            available: m.available ?? null,
          },
    ),
  }));
  return JSON.stringify({ extra: extraFingerprint ?? null, endpoints: shape });
}

function getOrCreateCacheBucket(fingerprint: string): CatalogCacheBucket {
  const existing = discoveryCache.get(fingerprint);
  if (existing) {
    // Refresh insertion order for bounded LRU eviction.
    discoveryCache.delete(fingerprint);
    discoveryCache.set(fingerprint, existing);
    return existing;
  }
  if (discoveryCache.size >= CACHE_MAX_ENTRIES) {
    const oldest = discoveryCache.keys().next().value;
    if (oldest !== undefined) discoveryCache.delete(oldest);
  }
  const created: CatalogCacheBucket = { fingerprint, byEndpoint: new Map() };
  discoveryCache.set(fingerprint, created);
  return created;
}

function mergeCapabilities(
  defaults: ModelCapabilities,
  providerKind: "openai_chat" | "decision_only",
  discovered?: Partial<ModelCapabilities>,
  declared?: Partial<ModelCapabilities>,
  declaredVision?: boolean,
): ModelCapabilities {
  if (providerKind === "decision_only") {
    return { toolCalls: false, streaming: false, reasoning: false, decisionOnly: true };
  }
  const merged: ModelCapabilities = {
    toolCalls: declared?.toolCalls ?? discovered?.toolCalls ?? defaults.toolCalls,
    streaming: declared?.streaming ?? discovered?.streaming ?? defaults.streaming,
    reasoning: declared?.reasoning ?? discovered?.reasoning ?? defaults.reasoning,
  };
  const vision = declaredVision ?? declared?.vision ?? discovered?.vision ?? defaults.vision;
  if (vision !== undefined) merged.vision = vision;
  const decisionOnly = declared?.decisionOnly ?? discovered?.decisionOnly ?? defaults.decisionOnly;
  if (decisionOnly !== undefined) merged.decisionOnly = decisionOnly;
  return merged;
}

function clampPositiveContextTokens(value: number | null | undefined): number | null {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0) return null;
  return Math.min(MAX_REPORTED_TOKENS, value);
}

/**
 * Combines explicit context caps (profile `windowTokens`, declared model `contextWindow`) with a live
 * discovered operational window using cap (`Math.min`) semantics.
 *
 * Explicit `declaredContextWindow === null` without a positive profile cap stays `null` (unknown).
 */
export function resolveCappedContextWindow(params: {
  profileWindowTokens?: number | null;
  declaredContextWindow?: number | null;
  discoveredContextWindow?: number | null;
}): number | null {
  const profileCap = clampPositiveContextTokens(params.profileWindowTokens);
  if (profileCap === null && params.declaredContextWindow === null) {
    return null;
  }
  const declaredCap = clampPositiveContextTokens(params.declaredContextWindow);
  const discoveredCap = clampPositiveContextTokens(params.discoveredContextWindow);
  let effective: number | null = null;
  for (const candidate of [profileCap, declaredCap, discoveredCap]) {
    if (candidate !== null) {
      effective = effective === null ? candidate : Math.min(effective, candidate);
    }
  }
  return effective;
}

function buildEndpointSpecs(
  endpoint: ProviderEndpoint,
  discovered: readonly DiscoveredModel[] | null,
  secretAvailable: boolean,
): ModelSpec[] {
  const adapter = resolveProviderAdapter(endpoint);
  const providerKind = adapter.kind;
  const defaults = adapter.defaultCapabilities();
  const effectiveDiscovered = endpoint.discoverModels === false ? null : discovered;

  const discoveredById = new Map<string, DiscoveredModel>();
  if (effectiveDiscovered) {
    for (const item of effectiveDiscovered) discoveredById.set(item.id, item);
  }

  const specs: ModelSpec[] = [];
  const seen = new Set<string>();

  for (const rawDecl of endpoint.models || []) {
    const decl = normalizeModelDeclaration(rawDecl, endpoint);
    if (seen.has(decl.id)) continue;
    seen.add(decl.id);
    const live = discoveredById.get(decl.id);
    const contextWindow = resolveCappedContextWindow({
      declaredContextWindow: decl.contextWindow,
      discoveredContextWindow: live?.contextWindow ?? null,
    });
    const maxOutputTokens =
      decl.maxOutputTokens !== undefined ? decl.maxOutputTokens : (live?.maxOutputTokens ?? null);
    const capabilities = mergeCapabilities(defaults, providerKind, live?.capabilities, decl.capabilities, decl.vision);
    const group = decl.group ?? live?.group ?? endpoint.group ?? endpoint.id;
    const description = decl.description ?? live?.description;
    specs.push({
      id: decl.id,
      displayName: decl.displayName ?? live?.displayName ?? decl.id,
      endpointId: endpoint.id,
      providerKind,
      contextWindow,
      ...(maxOutputTokens !== null ? { maxOutputTokens } : {}),
      capabilities,
      available: secretAvailable && (decl.available ?? true),
      ...(group ? { group } : {}),
      ...(description ? { description } : {}),
    });
  }

  if (effectiveDiscovered) {
    for (const live of effectiveDiscovered) {
      if (seen.has(live.id)) continue;
      seen.add(live.id);
      const capabilities = mergeCapabilities(defaults, providerKind, live.capabilities, undefined);
      const group = live.group ?? endpoint.group ?? endpoint.id;
      specs.push({
        id: live.id,
        displayName: live.displayName ?? live.id,
        endpointId: endpoint.id,
        providerKind,
        contextWindow: resolveCappedContextWindow({
          discoveredContextWindow: live.contextWindow ?? null,
        }),
        ...(live.maxOutputTokens !== undefined && live.maxOutputTokens !== null ? { maxOutputTokens: live.maxOutputTokens } : {}),
        capabilities,
        available: secretAvailable,
        ...(group ? { group } : {}),
        ...(live.description ? { description: live.description } : {}),
      });
    }
  }

  return specs;
}

export interface CatalogQueryOptions {
  endpointId?: string;
  timeoutMs?: number;
  binaryFingerprint?: string | null;
  skipDiscovery?: boolean;
}

export function* listCatalog(
  endpoints: readonly ProviderEndpoint[],
  options: CatalogQueryOptions = {},
): HostIoSteps<ModelSpec[]> {
  const targetEndpoints = options.endpointId
    ? endpoints.filter((e) => e.id === options.endpointId)
    : endpoints;
  if (!targetEndpoints.length) return [];

  const fingerprint = catalogFingerprint(endpoints, options.binaryFingerprint);
  const bucket = getOrCreateCacheBucket(fingerprint);
  const now = host.unixNowMs();
  const timeoutMs = options.timeoutMs ?? 15_000;
  const specs: ModelSpec[] = [];

  for (const endpoint of targetEndpoints) {
    const adapter = resolveProviderAdapter(endpoint);
    let key: string | null = null;
    let secretAvailable = true;
    try {
      key = yield* adapter.endpointKey(endpoint);
    } catch {
      secretAvailable = false;
    }

    let discovered: DiscoveredModel[] | null = null;
    if (secretAvailable && !options.skipDiscovery && endpoint.discoverModels !== false) {
      const cached = bucket.byEndpoint.get(endpoint.id);
      if (
        cached &&
        cached.baseUrl === endpoint.baseUrl &&
        now - cached.discoveredAtMs >= 0 &&
        now - cached.discoveredAtMs < CACHE_TTL_MS
      ) {
        discovered = cached.models;
      } else {
        const fresh = yield* adapter.discoverModels(endpoint, key, timeoutMs);
        // Only cache successful discovery; failed probes never poison config or cache stale errors.
        if (fresh !== null) {
          bucket.byEndpoint.set(endpoint.id, {
            baseUrl: endpoint.baseUrl,
            discoveredAtMs: host.unixNowMs(),
            models: fresh,
          });
          discovered = fresh;
        }
      }
    }

    specs.push(...buildEndpointSpecs(endpoint, discovered, secretAvailable));
  }

  return specs;
}

export function formatModelDescription(spec: ModelSpec): string {
  const facts: string[] = [];
  if (spec.contextWindow !== null) {
    facts.push(`${spec.contextWindow} ctx`);
  }
  if (spec.providerKind === "decision_only" || spec.capabilities.decisionOnly) {
    facts.push("decision-only, no tools");
  } else {
    const caps: string[] = [];
    if (spec.capabilities.toolCalls) caps.push("tools");
    if (spec.capabilities.streaming) caps.push("streaming");
    if (spec.capabilities.reasoning) caps.push("reasoning");
    if (spec.capabilities.vision) caps.push("vision");
    facts.push(caps.length ? caps.join(", ") : "chat");
  }
  const summary = facts.join(" · ");
  return spec.description ? `${spec.description} (${summary})` : summary;
}

export function projectPluginModel(spec: ModelSpec): Model {
  return {
    id: spec.id,
    displayName: spec.displayName,
    description: formatModelDescription(spec),
    available: spec.available,
    group: spec.group ?? null,
  };
}

export function projectDecisionModel(spec: ModelSpec): DecisionModelInfo {
  return {
    id: spec.id,
    display_name: spec.displayName,
  };
}

export function* listPluginModels(
  endpoints: readonly ProviderEndpoint[],
  options: CatalogQueryOptions = {},
): HostIoSteps<Model[]> {
  const specs = yield* listCatalog(endpoints, options);
  const declaredCounts = new Map<string, number>();
  for (const endpoint of endpoints) {
    for (const raw of endpoint.models || []) {
      const id = typeof raw === "string" ? raw : raw?.id;
      if (typeof id === "string" && id) {
        declaredCounts.set(id, (declaredCounts.get(id) ?? 0) + 1);
      }
    }
  }
  const seen = new Set<string>();
  const out: Model[] = [];
  for (const spec of specs) {
    const qualifiedId =
      (declaredCounts.get(spec.id) ?? 0) > 1 ? `${spec.endpointId}/${spec.id}` : spec.id;
    if (seen.has(qualifiedId)) continue;
    seen.add(qualifiedId);
    out.push({
      ...projectPluginModel(spec),
      id: qualifiedId,
    });
  }
  return out;
}

export function* listDecisionModels(
  endpoints: readonly ProviderEndpoint[],
  options: CatalogQueryOptions = {},
): HostIoSteps<DecisionModelInfo[]> {
  const specs = yield* listCatalog(endpoints, options);
  const seen = new Set<string>();
  const out: DecisionModelInfo[] = [];
  for (const spec of specs) {
    if (!spec.available || seen.has(spec.id)) continue;
    seen.add(spec.id);
    out.push(projectDecisionModel(spec));
  }
  return out;
}

export function isDecisionOnlyModel(endpoint: ProviderEndpoint, modelId?: string): boolean {
  if (resolveEndpointKind(endpoint) === "decision_only") return true;
  if (!modelId) return false;
  const declared = findDeclaredModel(endpoint, modelId);
  return declared?.capabilities?.decisionOnly === true;
}

export function assertModelChatCapable(endpoint: ProviderEndpoint, modelId: string): void {
  if (isDecisionOnlyModel(endpoint, modelId)) {
    throw new Error(`decision_only model (${endpoint.id}/${modelId}) cannot be used in chat or tool sessions`);
  }
}

function findFreshEndpointDiscovery(
  endpoint: ProviderEndpoint,
  allEndpoints?: readonly ProviderEndpoint[],
): EndpointDiscoveryEntry | undefined {
  if (endpoint.discoverModels === false) return undefined;
  const now = host.unixNowMs();
  const buckets = allEndpoints?.length
    ? ([discoveryCache.get(catalogFingerprint(allEndpoints))].filter(Boolean) as CatalogCacheBucket[])
    : [...discoveryCache.values()].reverse();
  for (const bucket of buckets) {
    const cached = bucket.byEndpoint.get(endpoint.id);
    if (
      !cached ||
      cached.baseUrl !== endpoint.baseUrl ||
      now - cached.discoveredAtMs < 0 ||
      now - cached.discoveredAtMs >= CACHE_TTL_MS
    ) {
      continue;
    }
    return cached;
  }
  return undefined;
}

export function cachedDiscoveredContextWindow(
  endpoint: ProviderEndpoint,
  modelId: string,
  allEndpoints?: readonly ProviderEndpoint[],
): number | null | undefined {
  const cached = findFreshEndpointDiscovery(endpoint, allEndpoints);
  if (!cached) return undefined;
  const found = cached.models.find((m) => m.id === modelId);
  return found ? found.contextWindow : null;
}

export function cachedDiscoveredMaxOutputTokens(
  endpoint: ProviderEndpoint,
  modelId: string,
  allEndpoints?: readonly ProviderEndpoint[],
): number | null | undefined {
  const cached = findFreshEndpointDiscovery(endpoint, allEndpoints);
  if (!cached) return undefined;
  const found = cached.models.find((m) => m.id === modelId);
  if (found && found.maxOutputTokens !== undefined) return found.maxOutputTokens;
  return undefined;
}

export function resolveModelMaxOutputTokens(
  endpoint: ProviderEndpoint,
  modelId: string,
  allEndpoints?: readonly ProviderEndpoint[],
): number | null {
  const declared = findDeclaredModel(endpoint, modelId);
  if (declared && declared.maxOutputTokens !== undefined) {
    return declared.maxOutputTokens;
  }
  const cached = cachedDiscoveredMaxOutputTokens(endpoint, modelId, allEndpoints);
  return cached ?? null;
}

export function cachedDiscoveredVision(
  endpoint: ProviderEndpoint,
  modelId: string,
  allEndpoints?: readonly ProviderEndpoint[],
): boolean | undefined {
  const cached = findFreshEndpointDiscovery(endpoint, allEndpoints);
  if (!cached) return undefined;
  const found = cached.models.find((m) => m.id === modelId);
  if (found && typeof found.capabilities?.vision === "boolean") return found.capabilities.vision;
  return undefined;
}

/**
 * Resolves whether a model supports vision image inputs:
 * explicit `models[].vision` -> `models[].capabilities.vision` -> discovered `/models` vision ->
 * cached/live llama-server `GET /props` (`modalities.vision`) -> false.
 */
export function* resolveModelVision(
  endpoint: ProviderEndpoint,
  modelId: string,
  allEndpoints?: readonly ProviderEndpoint[],
): HostIoSteps<boolean> {
  if (resolveEndpointKind(endpoint) === "decision_only") return false;
  const declared = findDeclaredModel(endpoint, modelId);
  if (declared?.vision !== undefined) return declared.vision;
  if (declared?.capabilities?.vision !== undefined) return declared.capabilities.vision;

  const cachedModelVision = cachedDiscoveredVision(endpoint, modelId, allEndpoints);
  if (cachedModelVision !== undefined) return cachedModelVision;

  const cacheKey = `${endpoint.id}|${endpoint.baseUrl}`;
  const now = host.unixNowMs();
  const cachedProps = propsVisionCache.get(cacheKey);
  if (cachedProps && now - cachedProps.discoveredAtMs >= 0 && now - cachedProps.discoveredAtMs < CACHE_TTL_MS) {
    return cachedProps.vision;
  }

  try {
    const adapter = resolveProviderAdapter(endpoint);
    const key = yield* adapter.endpointKey(endpoint);
    const url = propsUrlForEndpoint(endpoint.baseUrl);
    const headers: Record<string, string> = {
      accept: "application/json",
      ...(key ? { authorization: `Bearer ${key}` } : {}),
    };
    const discovered = yield* ioThen(
      host.io.fetch({ url, method: "GET", headers, timeoutMs: 3000 }),
      (result: FetchResult) => {
        if (result.error || !result.status || result.status < 200 || result.status >= 300) return null;
        return parseEndpointPropsVision(result.body);
      },
    );
    if (discovered !== null) {
      if (propsVisionCache.size >= CACHE_MAX_ENTRIES) {
        const oldest = propsVisionCache.keys().next().value;
        if (oldest !== undefined) propsVisionCache.delete(oldest);
      }
      propsVisionCache.set(cacheKey, { discoveredAtMs: now, vision: discovered });
      return discovered;
    }
  } catch {
    // Failed /props probes never poison config or crash the turn.
  }
  return false;
}

export function* resolveDiscoveredContextWindow(
  endpoint: ProviderEndpoint,
  modelId: string,
  allEndpoints?: readonly ProviderEndpoint[],
): HostIoSteps<number | null> {
  if (endpoint.discoverModels === false) return null;
  const cached = cachedDiscoveredContextWindow(endpoint, modelId, allEndpoints);
  if (cached !== undefined) return cached;

  const endpoints = allEndpoints && allEndpoints.length ? allEndpoints : [endpoint];
  yield* listCatalog(endpoints, { endpointId: endpoint.id, timeoutMs: 3000 });
  const afterProbe = cachedDiscoveredContextWindow(endpoint, modelId, endpoints);
  return afterProbe ?? null;
}

export function* resolveCatalogContextWindow(
  endpoint: ProviderEndpoint,
  modelId: string,
  allEndpoints?: readonly ProviderEndpoint[],
): HostIoSteps<number | null> {
  const declared = findDeclaredModel(endpoint, modelId);
  if (declared && declared.contextWindow === null) {
    return null;
  }
  const discovered = yield* resolveDiscoveredContextWindow(endpoint, modelId, allEndpoints);
  return resolveCappedContextWindow({
    declaredContextWindow: declared?.contextWindow,
    discoveredContextWindow: discovered,
  });
}
