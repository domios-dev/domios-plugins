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
export interface ImageAttachmentRef {
  id: string;
  mimeType: string;
  /** File path in working area / pad / host attachments dir; never inline base64 in persisted history. */
  path?: string;
  /** SHA-256 hex digest of the image payload when known. */
  sha256?: string;
  /** Optional non-data HTTP(S) URL when no local file path was supplied. */
  url?: string;
}
export interface IncomingImageAttachment {
  id?: string;
  mimeType?: string;
  mime_type?: string;
  /** Raw base64 or `data:<mime>;base64,...` URI (never stored inline in persisted history). */
  data?: string;
  url?: string;
  path?: string;
}
export interface ChatTurn {
  role: "user" | "assistant" | "tool";
  content: string;
  toolCalls?: NativeToolCall[];
  toolCallId?: string;
  sourceId?: string;
  rowSeq?: number;
  /** Harness status line sent after this tool result on the wire; persisted so the cached prompt prefix stays stable. */
  meter?: string;
  /** Internal harness turn (e.g., automatic truncation continuation) sent on the wire but hidden from user transcript rows on reload. */
  synthetic?: boolean;
  /** Image attachments stored strictly by reference (path/hash/mimeType, never inline base64). */
  attachments?: ImageAttachmentRef[];
  /** Transcript ordinal of this turn's record in the session log; set once persisted, kept by copies. */
  tx?: number;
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
  /** Append a one-line harness status (turn, context, cache, elapsed) after each tool round; default on. */
  statusLine?: boolean;
  params?: { temperature?: number; top_p?: number; seed?: number; enable_thinking?: boolean };
  budgets: { tokens: number; turns: number; deadlineMs: number };
  targets?: { tabs?: string[]; plans?: string[]; blueprints?: string[]; providers?: string[]; memoryAreas?: string[] };
}
