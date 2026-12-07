import type { Profile, PromptMode } from "./types";
import { TOOL_SPECS } from "./toolspec";
import { bundledHarnessBase, indexPluginVerbs, parseExternalToolRef } from "./specializations";

const byteLength = (text: string): number => unescape(encodeURIComponent(text)).length;

export interface PromptSettings {
  customPrompt?: string;
  hostContext?: string;
  promptMode?: PromptMode;
}

export interface ComposedLayer {
  name: string;
  bytes: number;
  chars: number;
  text: string;
}

export function withPromptSettings(profile: Profile, settings: PromptSettings): Profile {
  const next = { ...profile, ...settings };
  if (next.promptMode !== undefined && next.promptMode !== "normal" && next.promptMode !== "full_custom") {
    throw new Error("invalid prompt mode");
  }
  for (const fragment of [next.basePrompt, next.systemPrompt, next.hostContext, next.customPrompt]) {
    if (fragment !== undefined && (typeof fragment !== "string" || byteLength(fragment) > 256 * 1024)) {
      throw new Error("system context exceeds limit");
    }
  }
  return next;
}

function buildIdentityLine(profile: Profile): string {
  const tab = profile.identity?.tabId ?? profile.ownTab?.id ?? "unbound task";
  const cwd = profile.identity?.cwd ?? profile.root;
  const parts = [`Harness: Rotterdom.`, `Domios tab: ${tab}.`];
  if (profile.identity?.teamId) parts.push(`Team: ${profile.identity.teamId}.`);
  if (profile.identity?.role) parts.push(`Role: ${profile.identity.role}.`);
  parts.push(`Project root: ${cwd}.`, `Model: ${profile.model}.`);
  return parts.join(" ");
}

function buildPolicyLine(profile: Profile): string {
  const policyMode = profile.toolPolicy ?? "default";
  const access = profile.readOnly ? "read-only" : "read-write";
  return `Policy: mode=${policyMode}, access=${access}, budgets=(tokens=${profile.budgets.tokens}, turns=${profile.budgets.turns}, deadlineMs=${profile.budgets.deadlineMs}).`;
}

/**
 * Single authoritative 4-layer system-prompt composer boundary for Rotterdom.
 * Layer 1 (base): mandatory host identity facts + open data-driven/specialization basePrompt + offered tools + policy limits.
 * Layer 2 (host): opaque Domios-owned host context (`ctx.systemPrompt`), never rewritten.
 * Layer 3 (custom): replaceable task/session custom section (`ctx.customPrompt` or profile default).
 * Layer 4 (full_custom): explicit typed opt-in (`promptMode: "full_custom"`) replacing layers 1-3 without broadening tools/policy.
 */
export function composedPrompt(
  profile: Profile,
  offered: readonly string[],
): { text: string; layers: ComposedLayer[] } {
  profile = withPromptSettings(profile, {});
  const custom = profile.customPrompt ?? profile.systemPrompt;
  if (profile.promptMode === "full_custom") {
    const fullText = profile.customPrompt ?? profile.basePrompt ?? profile.systemPrompt;
    const layer: ComposedLayer = {
      name: "full_custom",
      bytes: byteLength(fullText),
      chars: fullText.length,
      text: fullText,
    };
    return { text: fullText, layers: [layer] };
  }

  const projectContext = typeof profile.context === "string" ? profile.context : "";
  const cwd = profile.identity?.cwd ?? profile.root;
  if (
    byteLength(profile.systemPrompt) > 256 * 1024 ||
    byteLength(cwd) > 4096 ||
    byteLength(projectContext) > 16384
  ) {
    throw new Error("system context exceeds limit");
  }

  const harnessBase = bundledHarnessBase();
  const guidance = harnessBase.toolGuidance;
  const builtInTools = TOOL_SPECS.filter((tool) => offered.includes(tool.name));
  const verbMap = indexPluginVerbs(profile.pluginVerbs);
  const externalTools = offered.filter((name) => parseExternalToolRef(name)?.kind === "plugin");

  const lines: string[] = [
    profile.basePrompt !== undefined ? profile.basePrompt : harnessBase.defaultBasePrompt,
    buildIdentityLine(profile),
    buildPolicyLine(profile),
  ];

  if (builtInTools.length || externalTools.length) {
    const toolEntries: string[] = [
      ...builtInTools.map((tool) => `${tool.name}: ${tool.description}`),
      ...externalTools.map((name) => {
        const verb = verbMap.get(name);
        return verb?.usage
          ? `${name}: External plugin verb (${verb.usage}).`
          : `${name}: External plugin verb executed under the owning plugin's grants.`;
      }),
    ];
    lines.push("Available tools:", ...toolEntries);
    lines.push(guidance.withTools);
  } else {
    lines.push(guidance.withoutTools);
  }

  if (offered.includes("read_file")) lines.push(guidance.readFile);
  if (offered.includes("write_file") || offered.includes("edit_file")) lines.push(guidance.writeOrEdit);
  if (offered.includes("shell")) {
    lines.push(guidance.shell);
    if (typeof host !== "undefined" && typeof host.platform === "function" && host.platform() === "windows") {
      lines.push(
        "Shell environment: Windows PowerShell 5.1 (not bash, not PowerShell 7). Do not use `&&` or `||` command chaining — use `;` and check `$LASTEXITCODE` or `$?`. Use PowerShell cmdlets instead of POSIX-only utilities (`head -n`, `tail -n`, `rm -rf`, `grep`).",
      );
    }
  }
  if (builtInTools.some((tool) => tool.domios)) lines.push(guidance.domios);
  if (externalTools.length) lines.push(guidance.external);
  if (projectContext) lines.push("Approved project context:", projectContext);

  const base = lines.join("\n\n");
  const fragments = [
    { name: "base", text: base },
    ...(profile.hostContext === undefined ? [] : [{ name: "host", text: profile.hostContext }]),
    { name: "custom", text: custom },
  ];
  const text = fragments.map((fragment) => fragment.text).join("\n\n");
  if (byteLength(text) > 288 * 1024) throw new Error("composed prompt exceeds limit");

  return {
    text,
    layers: fragments.map((fragment) => ({
      name: fragment.name,
      bytes: byteLength(fragment.text),
      chars: fragment.text.length,
      text: fragment.text,
    })),
  };
}
