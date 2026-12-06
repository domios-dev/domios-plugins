export type PromptMode = "normal" | "full_custom";
export interface NativeToolCall { id: string; name: string; arguments: string; sourceId?: string }
export interface ToolPart { index: number; id?: string; name?: string; args: string }
export interface ChatTurn {
  role: "user" | "assistant" | "tool";
  content: string;
  toolCalls?: NativeToolCall[];
  toolCallId?: string;
  sourceId?: string;
}
export interface Endpoint { id: string; baseUrl: string; secret?: string; models: string[] }
export interface Profile {
  id: string;
  name: string;
  endpoint: string;
  model: string;
  systemPrompt: string;
  root: string;
  allow: string[];
  deny: string[];
  readOnly?: boolean;
  context?: string;
  hostContext?: string;
  customPrompt?: string;
  promptMode?: PromptMode;
  ownTab?: { id: string; bindingNonce: string; padDir?: string };
  params?: { temperature?: number; top_p?: number; seed?: number; enable_thinking?: boolean };
  budgets: { tokens: number; turns: number; deadlineMs: number };
  targets?: { tabs?: string[]; plans?: string[]; blueprints?: string[]; providers?: string[]; memoryAreas?: string[] };
}
