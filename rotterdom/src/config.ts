import type { Endpoint, Profile, PromptMode } from "./types";
import { withPromptSettings } from "./prompt";
import { predefinedProfiles } from "./profiles";
export interface Settings { endpoints: Endpoint[]; profiles: Profile[]; defaultProfile?: string; decision?: { profile?: string }; root?: string; model?: string }
export function settings(): Settings {
  const value = JSON.parse(host.settingsJson() || "{}");
  if (!Array.isArray(value.endpoints)) throw new Error("configure endpoints first");
  if (value.profiles === undefined) {
    value.profiles = predefinedProfiles(value.endpoints[0]?.id || "", value.model || value.endpoints[0]?.models?.[0] || "", value.root || "");
    value.defaultProfile ||= "coding";
  }
  if (!Array.isArray(value.profiles)) throw new Error("invalid profiles");
  for (const group of [value.endpoints, value.profiles]) {
    const ids = new Set();
    for (const item of group) {
      if (!item || typeof item.id !== "string" || !/^[a-z0-9_-]+$/.test(item.id) || ids.has(item.id)) throw new Error("invalid or duplicate config id");
      ids.add(item.id);
    }
  }
  return value;
}
export function resolve(id?: string, model?: string, customPrompt?: string, hostContext?: string, promptMode?: PromptMode): { profile: Profile; endpoint: Endpoint } {
  const s = settings();
  const p = s.profiles.find(p => p.id === (id || s.defaultProfile));
  if (!p) throw new Error("unknown profile");
  const profile = withPromptSettings({ ...p, model: model || p.model, ownTab: undefined, hostContext: undefined }, {
    ...(customPrompt === undefined ? {} : { customPrompt }), hostContext, ...(promptMode === undefined ? {} : { promptMode }),
  });
  const endpoint = s.endpoints.find(e => e.id === p.endpoint);
  if (!endpoint || typeof endpoint.baseUrl !== "string" || !Array.isArray(endpoint.models)) throw new Error("unknown or invalid endpoint");
  if (!endpoint.models.includes(profile.model)) throw new Error("model is not configured on the selected profile endpoint");
  if (!profile.model || typeof profile.systemPrompt !== "string" || typeof profile.root !== "string"
    || !/^(\/|[A-Za-z]:[\\/])/.test(profile.root) || !Array.isArray(profile.allow) || !Array.isArray(profile.deny)) throw new Error("invalid profile");
  for (const [key, ceiling] of [["tokens", 1000000], ["turns", 100], ["deadlineMs", 3600000]] as const) {
    const budget = profile.budgets?.[key];
    if (!Number.isInteger(budget) || budget <= 0 || budget > ceiling) throw new Error(`invalid ${key} budget`);
  }
  if (profile.context !== undefined && (typeof profile.context !== "string" || profile.context.length > 16384)) throw new Error("project context exceeds limit");
  if (profile.targets) for (const values of Object.values(profile.targets)) {
    if (!Array.isArray(values) || values.length > 128 || values.some(value => typeof value !== "string" || !value || value.length > 256 || value.startsWith("-") || /[\x00-\x1f]/.test(value))) throw new Error("invalid target scope");
  }
  if (profile.params) {
    for (const [key, value] of Object.entries(profile.params)) {
      if (key === "enable_thinking") {
        if (typeof value !== "boolean") throw new Error("invalid thinking parameter");
        continue;
      }
      if (!["temperature", "top_p", "seed"].includes(key) || typeof value !== "number" || !Number.isFinite(value)
        || (key === "temperature" && (value < 0 || value > 2)) || (key === "top_p" && (value < 0 || value > 1))
        || (key === "seed" && !Number.isInteger(value))) throw new Error("invalid sampling parameter");
    }
  }
  return { profile, endpoint };
}
