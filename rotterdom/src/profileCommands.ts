import { ioValue, type AgentCommandCtx, type HostIoSteps } from "@codeterm/plugin-sdk";
import { isDecisionOnlyModel, isModelDeclaredOnEndpoint } from "./catalog";
import type { ProviderEndpoint } from "./providers";
import {
  bundledHarnessBase,
  bundledProfileDefinitions,
  externalToolOpenAiSpec,
  indexPluginVerbs,
  loadProfileRevisions,
  parseExternalToolRef,
  resolveEffectiveTools,
  resolvePromptMode,
  saveProfileRevision,
  validateProfileRevisionPatch,
  type DomiosToolPolicyMeta,
  type EditableProfilePatch,
  type ProfileSource,
  type PromptMode,
  type SessionIdentity,
  type SpecializationContext,
  type StoredProfileRevision,
  type ToolPolicy,
  type VerifiedPluginVerb,
} from "./specializations";

export interface InspectableProfile {
  id: string;
  displayName: string;
  summary: string;
  source: ProfileSource;
  revision: number;
  endpoint: string;
  model: string;
  root: string;
  basePrompt?: string;
  systemPrompt: string;
  customPrompt?: string;
  promptMode: PromptMode;
  toolPolicy: ToolPolicy;
  allow: string[];
  deny: string[];
  readOnly?: boolean;
  context?: SpecializationContext;
  pluginVerbs?: readonly VerifiedPluginVerb[];
  params?: { temperature?: number; top_p?: number; seed?: number; enable_thinking?: boolean };
  budgets: { tokens: number; turns: number; deadlineMs: number };
  targets?: { tabs?: string[]; plans?: string[]; blueprints?: string[]; providers?: string[]; memoryAreas?: string[] };
}

export interface ComposedLayerPreview {
  name: string;
  bytes: number;
  chars: number;
  text: string;
}

export interface PromptPreviewResult {
  mode: PromptMode;
  text: string;
  layers: ComposedLayerPreview[];
}

export interface ProfileCommandDeps {
  endpoints(): ProviderEndpoint[];
  configuredProfiles(): InspectableProfile[];
  knownBuiltIns: ReadonlySet<string>;
  builtInWriters: ReadonlySet<string>;
  domiosMeta?: ReadonlyMap<string, DomiosToolPolicyMeta>;
  builtInToolSpecs(names: readonly string[]): unknown[];
  composePreview(
    profile: InspectableProfile,
    offered: readonly string[],
    identity?: SessionIdentity,
  ): PromptPreviewResult;
}

export type AgentCommandResponse =
  | { result: string; catalogueChanged?: boolean }
  | { error: string };

const byteLength = (text: string): number => unescape(encodeURIComponent(text)).length;

function applyRevisionPatch(base: InspectableProfile, stored: StoredProfileRevision): InspectableProfile {
  const p: EditableProfilePatch = stored.patch;
  return {
    ...base,
    revision: stored.revision,
    ...(p.displayName !== undefined ? { displayName: p.displayName } : {}),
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
    ...(p.params !== undefined ? { params: { ...(base.params ?? {}), ...p.params } } : {}),
    ...(p.budgets !== undefined ? { budgets: { ...base.budgets, ...p.budgets } } : {}),
    ...(p.targets !== undefined ? { targets: { ...(base.targets ?? {}), ...p.targets } } : {}),
  };
}

function sanitizeProfileView(profile: InspectableProfile): Record<string, unknown> {
  // Strictly omit secrets, tokens, auth headers, and endpoint secret names.
  return {
    id: profile.id,
    displayName: profile.displayName,
    summary: profile.summary,
    source: profile.source,
    revision: profile.revision,
    endpoint: profile.endpoint,
    model: profile.model,
    root: profile.root,
    promptMode: profile.promptMode,
    toolPolicy: profile.toolPolicy,
    readOnly: Boolean(profile.readOnly),
    basePrompt: profile.basePrompt ?? bundledHarnessBase().defaultBasePrompt,
    systemPrompt: profile.systemPrompt,
    ...(profile.customPrompt !== undefined ? { customPrompt: profile.customPrompt } : {}),
    ...(profile.context !== undefined ? { context: profile.context } : {}),
    allow: [...profile.allow],
    deny: [...profile.deny],
    ...(profile.params ? { params: { ...profile.params } } : {}),
    budgets: { ...profile.budgets },
    ...(profile.targets ? { targets: { ...profile.targets } } : {}),
  };
}

function* loadMergedProfiles(deps: ProfileCommandDeps): HostIoSteps<InspectableProfile[]> {
  let revisions: Record<string, StoredProfileRevision> = {};
  try {
    revisions = yield* loadProfileRevisions();
  } catch {
    revisions = {};
  }

  const configured = deps.configuredProfiles();
  const byId = new Map<string, InspectableProfile>();

  // Bundled defaults first (lowest precedence).
  const endpoints = deps.endpoints();
  const fallbackEndpoint = endpoints[0]?.id ?? "";
  const firstModel = endpoints[0]?.models?.[0];
  const fallbackModel = typeof firstModel === "string" ? firstModel : (firstModel?.id ?? "");
  for (const b of bundledProfileDefinitions()) {
    byId.set(b.id, {
      id: b.id,
      displayName: b.displayName,
      summary: b.summary,
      source: "bundled",
      revision: b.revision,
      endpoint: fallbackEndpoint,
      model: fallbackModel,
      root: "",
      ...(b.basePrompt !== undefined ? { basePrompt: b.basePrompt } : {}),
      systemPrompt: b.systemPrompt,
      promptMode: b.promptMode,
      ...(b.context !== undefined ? { context: { ...b.context } } : {}),
      toolPolicy: b.tools.policy,
      allow: [...b.tools.allow],
      deny: [...(b.tools.deny ?? [])],
      ...(b.readOnly !== undefined ? { readOnly: b.readOnly } : {}),
      budgets: { ...b.budgets },
      ...(b.targets ? { targets: { ...b.targets } } : {}),
    });
  }

  // Configured profiles override bundled entries; user revisions apply only to user-owned profiles.
  for (const item of configured) {
    const rev = item.source === "user" ? revisions[item.id] : undefined;
    byId.set(item.id, rev ? applyRevisionPatch(item, rev) : item);
  }

  return [...byId.values()];
}

function buildToolSchemas(
  offered: readonly string[],
  deps: ProfileCommandDeps,
  pluginVerbs: ReadonlyMap<string, VerifiedPluginVerb>,
): unknown[] {
  const builtInNames = offered.filter((n) => deps.knownBuiltIns.has(n));
  const schemas = [...deps.builtInToolSpecs(builtInNames)];
  for (const name of offered) {
    if (deps.knownBuiltIns.has(name)) continue;
    const ref = parseExternalToolRef(name);
    if (ref?.kind === "plugin") {
      schemas.push(externalToolOpenAiSpec(name, pluginVerbs.get(name)));
    }
  }
  return schemas;
}

export function* handleProfileCommand(
  ctx: AgentCommandCtx,
  deps: ProfileCommandDeps,
): HostIoSteps<AgentCommandResponse> {
  if (ctx.verb !== "profile") return { error: `unknown command verb: ${ctx.verb}` };
  const sub = ctx.args[0];

  try {
    const profiles = yield* loadMergedProfiles(deps);

    if (sub === "list") {
      if (ctx.args.length !== 1) return { error: "usage: profile list" };
      const items = profiles.map((p) => ({
        id: p.id,
        displayName: p.displayName,
        summary: p.summary,
        source: p.source,
        revision: p.revision,
        editable: p.source === "user",
        promptMode: p.promptMode,
        contextMode: p.context?.mode ?? "compact",
        toolPolicy: p.toolPolicy,
        readOnly: Boolean(p.readOnly),
        endpoint: p.endpoint,
        model: p.model,
      }));
      return { result: JSON.stringify({ profiles: items }) };
    }

    if (sub === "show") {
      const id = ctx.args[1];
      if (!id || ctx.args.length !== 2) return { error: "usage: profile show <id>" };
      const profile = profiles.find((p) => p.id === id);
      if (!profile) return { error: `unknown profile: ${id}` };

      const endpoint = deps.endpoints().find((e) => e.id === profile.endpoint);
      const decisionOnly = endpoint ? isDecisionOnlyModel(endpoint, profile.model) : false;
      let rootWritable = false;
      if (profile.root && !decisionOnly) {
        try {
          rootWritable = yield* ioValue<boolean>({ op: "projectWriteAllowed", root: profile.root });
        } catch {
          rootWritable = false;
        }
      }
      const verbMap = indexPluginVerbs(profile.pluginVerbs);
      const offered = resolveEffectiveTools({
        allow: profile.allow,
        deny: profile.deny,
        toolPolicy: profile.toolPolicy,
        readOnly: profile.readOnly,
        rootWritable,
        decisionOnly,
        knownBuiltIns: deps.knownBuiltIns,
        builtInWriters: deps.builtInWriters,
        domiosMeta: deps.domiosMeta,
        targets: profile.targets,
        pluginVerbs: verbMap,
      });

      const preview = deps.composePreview(profile, offered, {
        tabId: ctx.sessionId || "inspect",
        cwd: profile.root || "(unconfigured)",
      });
      const offeredTools = buildToolSchemas(offered, deps, verbMap);

      return {
        result: JSON.stringify({
          profile: sanitizeProfileView(profile),
          provenance: {
            source: profile.source,
            revision: profile.revision,
            editable: profile.source === "user",
          },
          prompt: {
            mode: resolvePromptMode(undefined, undefined, profile.promptMode),
            basePrompt: profile.basePrompt ?? bundledHarnessBase().defaultBasePrompt,
            layers: preview.layers,
          },
          offeredToolNames: offered,
          offeredTools,
        }),
      };
    }

    if (sub === "set") {
      const id = ctx.args[1];
      if (!id || ctx.args.length > 3) return { error: "usage: profile set <id> --from-pad -" };
      const rawBody = ctx.body ?? ctx.args[2];
      if (typeof rawBody !== "string" || !rawBody.trim() || byteLength(rawBody) > 32768) {
        return { error: "profile set requires a JSON update body (<= 32 KiB)" };
      }
      const profile = profiles.find((p) => p.id === id);
      if (!profile) return { error: `unknown profile: ${id}` };

      let parsedPatch: unknown;
      try {
        parsedPatch = JSON.parse(rawBody);
      } catch {
        return { error: "invalid JSON body for profile set" };
      }

      const patch = validateProfileRevisionPatch(profile, parsedPatch, deps.knownBuiltIns);

      if (patch.model !== undefined) {
        const endpoint = deps.endpoints().find((e) => e.id === profile.endpoint);
        if (!endpoint || !isModelDeclaredOnEndpoint(endpoint, patch.model)) {
          return { error: "model is not configured on the profile endpoint" };
        }
        if (isDecisionOnlyModel(endpoint, patch.model)) {
          return { error: "cannot assign decision_only model to a chat profile" };
        }
      }

      const nextRevision = (profile.revision || 1) + 1;
      const updatedAtMs = host.unixNowMs();
      const record: StoredProfileRevision = {
        id: profile.id,
        source: "user",
        revision: nextRevision,
        updatedAtMs,
        patch,
      };
      yield* saveProfileRevision(record);

      return {
        result: JSON.stringify({
          ok: true,
          id: profile.id,
          source: "user",
          revision: nextRevision,
          updatedAtMs,
        }),
      };
    }

    return { error: "usage: profile <list|show|set>" };
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
}
