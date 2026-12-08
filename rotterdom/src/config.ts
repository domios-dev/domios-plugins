import type { Endpoint, Profile, PromptMode } from "./types";
import { withPromptSettings } from "./prompt";
import { predefinedProfiles } from "./profiles";
import {
  assertModelChatCapable,
  isModelDeclaredOnEndpoint,
  normalizeModelDeclaration,
} from "./catalog";
import {
  assertChatCapableEndpoint,
  resolveProviderAdapter,
} from "./providers";
import {
  indexPluginVerbs,
  parseExternalToolRef,
  resolvePromptMode,
  validateSessionIdentity,
  validateSpecialization,
  validateSpecializationContext,
  type SessionIdentity,
  type SessionSpecialization,
  type StoredProfileRevision,
} from "./specializations";

export interface Settings {
  endpoints: Endpoint[];
  profiles: Profile[];
  defaultProfile?: string;
  decision?: { profile?: string; endpoint?: string; model?: string; deadlineMs?: number; tokens?: number };
  root?: string;
  model?: string;
  /** Default for profiles that do not set `statusLine`; the per-turn harness status line is on unless false. */
  statusLine?: boolean;
}

export interface ResolveOptions {
  id?: string;
  model?: string;
  customPrompt?: string;
  hostContext?: string;
  promptMode?: PromptMode;
  specialization?: SessionSpecialization;
  identity?: SessionIdentity;
  revisions?: Record<string, StoredProfileRevision>;
}

export function settings(): Settings {
  const value = JSON.parse(host.settingsJson() || "{}");
  if (!Array.isArray(value.endpoints)) throw new Error("configure endpoints first");
  const defaultEndpoint = value.endpoints[0];
  const firstModel = defaultEndpoint?.models?.[0];
  const defaultModelId =
    value.model || (typeof firstModel === "string" ? firstModel : (firstModel?.id || ""));
  if (value.profiles === undefined) {
    value.profiles = predefinedProfiles(defaultEndpoint?.id || "", defaultModelId, value.root || "");
    value.defaultProfile ||= "coding";
  } else if (Array.isArray(value.profiles)) {
    value.profiles = value.profiles.map((item: Profile) => ({
      ...item,
      source: item?.source ?? "user",
      revision: item?.revision ?? 1,
    }));
  }
  if (!Array.isArray(value.profiles)) throw new Error("invalid profiles");
  for (const group of [value.endpoints, value.profiles]) {
    const ids = new Set();
    for (const item of group) {
      if (!item || typeof item.id !== "string" || !/^[a-z0-9_-]+$/.test(item.id) || ids.has(item.id)) {
        throw new Error("invalid or duplicate config id");
      }
      ids.add(item.id);
    }
  }
  for (const endpoint of value.endpoints as Endpoint[]) {
    if (typeof endpoint.baseUrl !== "string" || !Array.isArray(endpoint.models)) {
      throw new Error("unknown or invalid endpoint");
    }
    if (endpoint.promptCacheKey !== undefined && typeof endpoint.promptCacheKey !== "boolean") {
      throw new Error("invalid endpoint promptCacheKey");
    }
    resolveProviderAdapter(endpoint);
    for (const entry of endpoint.models) normalizeModelDeclaration(entry, endpoint);
  }
  if (value.statusLine !== undefined && typeof value.statusLine !== "boolean") throw new Error("invalid statusLine");
  for (const item of value.profiles as Profile[]) {
    if (item.statusLine !== undefined && typeof item.statusLine !== "boolean") throw new Error("invalid profile statusLine");
  }
  return value;
}

function applyRevisionToProfile(profile: Profile, stored?: StoredProfileRevision): Profile {
  if (!stored || profile.source !== "user") return profile;
  const p = stored.patch;
  return {
    ...profile,
    revision: stored.revision,
    ...(p.displayName !== undefined ? { name: p.displayName } : {}),
    ...(p.summary !== undefined ? { summary: p.summary } : {}),
    ...(p.basePrompt !== undefined ? { basePrompt: p.basePrompt } : {}),
    ...(p.systemPrompt !== undefined ? { systemPrompt: p.systemPrompt } : {}),
    ...(p.customPrompt !== undefined ? { customPrompt: p.customPrompt } : {}),
    ...(p.promptMode !== undefined ? { promptMode: p.promptMode } : {}),
    ...(p.readOnly !== undefined ? { readOnly: p.readOnly } : {}),
    ...(p.toolPolicy !== undefined ? { toolPolicy: p.toolPolicy } : {}),
    ...(p.allow !== undefined ? { allow: [...p.allow] } : {}),
    ...(p.deny !== undefined ? { deny: [...p.deny] } : {}),
    ...(p.model !== undefined ? { model: p.model } : {}),
    ...(p.context !== undefined ? { context: { ...p.context } } : {}),
    ...(p.params !== undefined ? { params: { ...(profile.params ?? {}), ...p.params } } : {}),
    ...(p.budgets !== undefined ? { budgets: { ...profile.budgets, ...p.budgets } } : {}),
    ...(p.targets !== undefined ? { targets: { ...(profile.targets ?? {}), ...p.targets } } : {}),
  };
}

function applyHostSpecialization(
  base: Profile,
  spec: SessionSpecialization,
  sessionPromptMode?: PromptMode,
): Profile {
  const validated = validateSpecialization(spec);
  const baseAllowSet = new Set(base.allow);
  const verifiedVerbs = indexPluginVerbs(validated.pluginVerbs);

  let nextAllow: string[];
  if (!validated.tools) {
    nextAllow = [...base.allow];
  } else if (validated.tools.policy === "exclusive") {
    // Exclusive narrows strictly to validated.tools.allow: built-ins must already be in base.allow;
    // host-verified plugin:<id>:<verb> entries remain permitted.
    const seen = new Set<string>();
    nextAllow = [];
    for (const name of validated.tools.allow) {
      if (seen.has(name)) continue;
      const ext = parseExternalToolRef(name);
      const allowed = ext
        ? ext.kind === "plugin" && verifiedVerbs.has(name)
        : baseAllowSet.has(name);
      if (allowed) {
        seen.add(name);
        nextAllow.push(name);
      }
    }
  } else {
    // Default keeps base.allow intact and appends only host-verified plugin:<id>:<verb> entries
    // (never broadening built-in privileges beyond base.allow).
    const seen = new Set(base.allow);
    nextAllow = [...base.allow];
    for (const name of validated.tools.allow) {
      if (seen.has(name)) continue;
      const ext = parseExternalToolRef(name);
      if (ext?.kind === "plugin" && verifiedVerbs.has(name)) {
        seen.add(name);
        nextAllow.push(name);
      }
    }
  }

  const nextDeny = validated.tools?.deny
    ? [...new Set([...base.deny, ...validated.tools.deny])]
    : [...base.deny];
  const nextPolicy = validated.tools?.policy ?? base.toolPolicy ?? "default";
  const nextPromptMode = resolvePromptMode(sessionPromptMode, validated.promptMode, base.promptMode ?? "normal");

  return {
    ...base,
    name: validated.displayName ?? base.name,
    summary: validated.summary ?? base.summary,
    source: validated.source,
    revision: validated.revision ?? base.revision ?? 1,
    specializationId: validated.id,
    ...(validated.basePrompt !== undefined ? { basePrompt: validated.basePrompt } : {}),
    promptMode: nextPromptMode,
    toolPolicy: nextPolicy,
    allow: nextAllow,
    deny: nextDeny,
    ...(validated.context !== undefined ? { context: validated.context } : {}),
    ...(validated.pluginVerbs !== undefined ? { pluginVerbs: [...validated.pluginVerbs] } : {}),
  };
}

export function resolve(
  idOrOptions?: string | ResolveOptions,
  model?: string,
  customPrompt?: string,
  hostContext?: string,
  promptMode?: PromptMode,
): { profile: Profile; endpoint: Endpoint } {
  const opts: ResolveOptions =
    typeof idOrOptions === "object" && idOrOptions !== null
      ? idOrOptions
      : { id: idOrOptions, model, customPrompt, hostContext, promptMode };

  const s = settings();
  const rawProfile = s.profiles.find((p) => p.id === (opts.id || s.defaultProfile));
  if (!rawProfile) throw new Error("unknown profile");

  let working: Profile = applyRevisionToProfile(rawProfile, opts.revisions?.[rawProfile.id]);
  const validatedIdentity = opts.identity !== undefined ? validateSessionIdentity(opts.identity) : undefined;

  if (opts.specialization !== undefined) {
    working = applyHostSpecialization(working, opts.specialization, opts.promptMode);
  }

  const effectivePromptMode = resolvePromptMode(
    opts.promptMode,
    opts.specialization?.promptMode,
    working.promptMode ?? "normal",
  );

  const rawModel = opts.model || working.model;
  let normalizedModel = typeof rawModel === "string" ? rawModel.replace(/^rotterdom:/, "") : rawModel;
  let explicitEndpointId: string | undefined;
  if (typeof normalizedModel === "string") {
    const slash = normalizedModel.indexOf("/");
    if (slash > 0) {
      const candidateEndpoint = normalizedModel.slice(0, slash);
      const restModel = normalizedModel.slice(slash + 1);
      if (restModel && s.endpoints.some((e) => e.id === candidateEndpoint)) {
        explicitEndpointId = candidateEndpoint;
        normalizedModel = restModel;
      }
    }
  }

  const profile = withPromptSettings(
    {
      ...working,
      ...(explicitEndpointId ? { endpoint: explicitEndpointId } : {}),
      model: normalizedModel,
      root: validatedIdentity?.cwd ?? working.root,
      ownTab: undefined,
      hostContext: undefined,
      identity: validatedIdentity,
      decisionOnly: undefined,
      ...((working.statusLine ?? s.statusLine) === false ? { statusLine: false } : {}),
    },
    {
      ...(opts.customPrompt === undefined ? {} : { customPrompt: opts.customPrompt }),
      hostContext: opts.hostContext,
      promptMode: effectivePromptMode,
    },
  );

  let endpoint = s.endpoints.find((e) => e.id === (explicitEndpointId ?? working.endpoint));
  if (
    rawProfile.source === "bundled" &&
    endpoint &&
    Array.isArray(endpoint.models) &&
    !isModelDeclaredOnEndpoint(endpoint, profile.model)
  ) {
    const owner = s.endpoints.find(
      (e) =>
        typeof e.baseUrl === "string" &&
        Array.isArray(e.models) &&
        e.kind !== "decision_only" &&
        isModelDeclaredOnEndpoint(e, profile.model),
    );
    if (owner) {
      endpoint = owner;
      profile.endpoint = owner.id;
    }
  }
  if (!endpoint || typeof endpoint.baseUrl !== "string" || !Array.isArray(endpoint.models)) {
    throw new Error("unknown or invalid endpoint");
  }
  assertChatCapableEndpoint(endpoint, profile.model);
  assertModelChatCapable(endpoint, profile.model);
  if (!isModelDeclaredOnEndpoint(endpoint, profile.model)) {
    throw new Error("model is not configured on the selected profile endpoint");
  }
  if (
    !profile.model ||
    typeof profile.systemPrompt !== "string" ||
    typeof profile.root !== "string" ||
    !/^(\/|[A-Za-z]:[\\/])/.test(profile.root) ||
    !Array.isArray(profile.allow) ||
    !Array.isArray(profile.deny)
  ) {
    throw new Error("invalid profile");
  }
  for (const [key, ceiling] of [
    ["tokens", 10000000],
    ["turns", 100],
    ["deadlineMs", 3600000],
  ] as const) {
    const budget = profile.budgets?.[key];
    if (!Number.isInteger(budget) || budget <= 0 || budget > ceiling) throw new Error(`invalid ${key} budget`);
  }
  if (profile.context !== undefined) {
    if (typeof profile.context === "string") {
      if (profile.context.length > 16384) throw new Error("project context exceeds limit");
    } else {
      validateSpecializationContext(profile.context);
    }
  }
  if (profile.targets) {
    for (const values of Object.values(profile.targets)) {
      if (
        !Array.isArray(values) ||
        values.length > 128 ||
        values.some(
          (value) =>
            typeof value !== "string" ||
            !value ||
            value.length > 256 ||
            value.startsWith("-") ||
            /[\x00-\x1f]/.test(value),
        )
      ) {
        throw new Error("invalid target scope");
      }
    }
  }
  if (profile.params) {
    for (const [key, value] of Object.entries(profile.params)) {
      if (key === "enable_thinking") {
        if (typeof value !== "boolean") throw new Error("invalid thinking parameter");
        continue;
      }
      if (
        !["temperature", "top_p", "seed"].includes(key) ||
        typeof value !== "number" ||
        !Number.isFinite(value) ||
        (key === "temperature" && (value < 0 || value > 2)) ||
        (key === "top_p" && (value < 0 || value > 1)) ||
        (key === "seed" && !Number.isInteger(value))
      ) {
        throw new Error("invalid sampling parameter");
      }
    }
  }
  return { profile, endpoint };
}
