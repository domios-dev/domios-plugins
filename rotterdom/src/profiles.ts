import type { Profile } from "./types";
import { bundledProfileDefinitions } from "./specializations";

/** Materializes bundled profiles from open data (`profiles.data.json`). */
export function predefinedProfiles(endpoint: string, model: string, root: string): Profile[] {
  return bundledProfileDefinitions().map((def) => ({
    id: def.id,
    name: def.displayName,
    summary: def.summary,
    source: "bundled",
    revision: def.revision,
    endpoint,
    model,
    root,
    ...(def.basePrompt !== undefined ? { basePrompt: def.basePrompt } : {}),
    systemPrompt: def.systemPrompt,
    promptMode: def.promptMode,
    ...(def.context !== undefined ? { context: { ...def.context } } : {}),
    toolPolicy: def.tools.policy,
    allow: [...def.tools.allow],
    deny: [...(def.tools.deny ?? [])],
    ...(def.readOnly !== undefined ? { readOnly: def.readOnly } : {}),
    budgets: { ...def.budgets },
    ...(def.targets ? { targets: { ...def.targets } } : {}),
  }));
}
