import type { ProviderEndpoint } from "./providers/types";
import type {
  ProfileSource,
  PromptMode,
  SessionIdentity,
  SpecializationContext,
  SpecializationContextMode,
  ToolPolicy,
  VerifiedPluginVerb,
} from "./specializations";

export type { PromptMode };
export type ContextMode = SpecializationContextMode;
export type ContextConfig = SpecializationContext;
export interface NativeToolCall { id: string; name: string; arguments: string; sourceId?: string }
export interface ToolPart { index: number; id?: string; name?: string; args: string }
export interface ChatTurn {
  role: "user" | "assistant" | "tool";
  content: string;
  toolCalls?: NativeToolCall[];
  toolCallId?: string;
  sourceId?: string;
  rowSeq?: number;
}
export type Endpoint = ProviderEndpoint;
export interface Profile {
  id: string;
  name: string;
  summary?: string;
  source?: ProfileSource;
  revision?: number;
  endpoint: string;
  model: string;
  basePrompt?: string;
  systemPrompt: string;
  root: string;
  toolPolicy?: ToolPolicy;
  allow: string[];
  deny: string[];
  readOnly?: boolean;
  context?: string | SpecializationContext;
  hostContext?: string;
  customPrompt?: string;
  promptMode?: PromptMode;
  identity?: SessionIdentity;
  pluginVerbs?: VerifiedPluginVerb[];
  specializationId?: string;
  decisionOnly?: boolean;
  ownTab?: { id: string; bindingNonce: string };
  params?: { temperature?: number; top_p?: number; seed?: number; enable_thinking?: boolean };
  budgets: { tokens: number; turns: number; deadlineMs: number };
  targets?: { tabs?: string[]; plans?: string[]; blueprints?: string[]; providers?: string[]; memoryAreas?: string[] };
}
