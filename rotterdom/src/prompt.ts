import type { Profile, PromptMode } from "./types";
import { TOOL_SPECS } from "./toolspec";
const byteLength = (text: string): number => unescape(encodeURIComponent(text)).length;
export interface PromptSettings { customPrompt?: string; hostContext?: string; promptMode?: PromptMode }
export function withPromptSettings(profile: Profile, settings: PromptSettings): Profile {
  const next = { ...profile, ...settings };
  if (next.promptMode !== undefined && next.promptMode !== "normal" && next.promptMode !== "full_custom") throw new Error("invalid prompt mode");
  for (const fragment of [next.systemPrompt, next.hostContext, next.customPrompt]) {
    if (fragment !== undefined && (typeof fragment !== "string" || byteLength(fragment) > 256 * 1024)) throw new Error("system context exceeds limit");
  }
  return next;
}
export function composedPrompt(profile: Profile, offered: readonly string[]): { text: string; layers: { name: string; bytes: number }[] } {
  profile = withPromptSettings(profile, {});
  const custom = profile.customPrompt ?? profile.systemPrompt;
  if (profile.promptMode === "full_custom") return { text: custom, layers: [{ name: "full_custom", bytes: byteLength(custom) }] };
  if (byteLength(profile.systemPrompt) > 256 * 1024 || byteLength(profile.root) > 4096 || byteLength(profile.context ?? "") > 16384) throw new Error("system context exceeds limit");
  const tools = TOOL_SPECS.filter(tool => offered.includes(tool.name));
  const lines = ["You are Rotterdom, the Domios-native harness. Complete the user's task using only the supplied structured tools and verified results.", `Domios tab: ${profile.ownTab?.id ?? "unbound task"}. Project root: ${profile.root}. Model: ${profile.model}.`];
  if (tools.length) {
    lines.push("Available tools:", ...tools.map(tool => `${tool.name}: ${tool.description}`));
    lines.push("Issue structured calls only. Prose is not an executed action. Match each result to its call before continuing; report actual failures and uncertain effects without replaying them.");
  } else lines.push("No tools are available for this request. Answer without claiming actions or tool execution.");
  if (offered.includes("read_file")) lines.push("Read relevant current files before making changes; keep discovery inside the approved project root.");
  if (offered.includes("write_file") || offered.includes("edit_file")) lines.push("Read current content before writing. Supply the entire expected content; replacements must match exactly once. Re-read after stale-content refusal.");
  if (offered.includes("shell")) lines.push("Shell can write outside the project root and is not filesystem-confined. Use it only with explicit user and profile permission; obtain consent for broader or irreversible effects. Never use it to bypass a refused structured action.");
  if (tools.some(tool => tool.domios)) lines.push("Use Domios tools under the host-provided own-tab authority and approved targets. Follow the delivered Domios instructions; do not invent commands, override caller identity, or resend uncertain input or notifications.");
  if (profile.context) lines.push("Approved project context:", profile.context);
  const base = lines.join("\n\n");
  const fragments = [{ name: "base", text: base }, ...(profile.hostContext === undefined ? [] : [{ name: "host", text: profile.hostContext }]), { name: "custom", text: custom }];
  const text = fragments.map(fragment => fragment.text).join("\n\n");
  if (byteLength(text) > 288 * 1024) throw new Error("composed prompt exceeds limit");
  return { text, layers: fragments.map(fragment => ({ name: fragment.name, bytes: byteLength(fragment.text) })) };
}
