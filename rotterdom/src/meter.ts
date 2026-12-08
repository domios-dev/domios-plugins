import type { HostIoSteps, UsageTokens } from "@codeterm/plugin-sdk";
import type { Profile } from "./types";
import { confinedPath, ownPadDir, MAX_FILE } from "./runtime";
import { headUnits, tailUnits, utf8Length } from "./textCut";

/** A tool result's persisted text is capped at this many characters (the call ledger and the wire share it). */
export const TOOL_RESULT_CHARS = 32768;

export interface StatusLineParts {
  turn: number;
  /** Tokens the context held after the last reply (its prompt plus its output); omitted when unreported. */
  contextTokens?: number;
  windowTokens?: number | null;
  /** Prompt tokens of the last reply served from the provider's prompt cache. */
  cachedTokens?: number;
  promptTokens?: number;
  elapsedMs?: number;
}

const count = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value >= 0;

/** One compact harness line the model sees after each tool round; unknown parts are left out. */
export function formatStatusLine(parts: StatusLineParts): string {
  const out = [`[rotterdom] turn ${Math.max(0, Math.floor(parts.turn))}`];
  if (count(parts.contextTokens) && parts.contextTokens > 0) {
    const used = Math.round(parts.contextTokens);
    const window = count(parts.windowTokens) && parts.windowTokens > 0 ? Math.round(parts.windowTokens) : undefined;
    out.push(
      window !== undefined
        ? `context ${used} / ${window} tokens (${Math.round((used * 100) / window)}%)`
        : `context ${used} tokens`,
    );
  }
  if (count(parts.cachedTokens) && count(parts.promptTokens) && parts.promptTokens > 0) {
    const percent = Math.round((Math.min(parts.cachedTokens, parts.promptTokens) * 100) / parts.promptTokens);
    if (percent > 0) out.push(`cached ${percent}%`);
  }
  if (count(parts.elapsedMs)) out.push(`elapsed ${(parts.elapsedMs / 1000).toFixed(1)}s`);
  return out.join(" | ");
}

/** The status-line parts for the reply that produced the tool round now complete. */
export function statusLineParts(
  turn: number,
  usage: UsageTokens | undefined,
  windowTokens: number | null,
  elapsedMs: number | undefined,
): StatusLineParts {
  return {
    turn,
    ...(usage ? { contextTokens: usage.input + usage.output, cachedTokens: usage.input - usage.uncached_input, promptTokens: usage.input } : {}),
    windowTokens,
    ...(elapsedMs !== undefined ? { elapsedMs } : {}),
  };
}

/**
 * Keeps the head and the tail of `text` within `budget` characters, marking what was left out between them.
 * Neither cut splits a surrogate pair.
 */
export function truncateMiddle(text: string, budget: number): string {
  if (text.length <= budget) return text;
  const keep = Math.max(0, Math.floor(budget));
  const head = headUnits(text, Math.floor(keep / 2));
  const tail = tailUnits(text, keep - Math.floor(keep / 2));
  const omittedChars = text.length - head.length - tail.length;
  let lines = 0;
  for (let i = head.length; i < text.length - tail.length; i++) if (text.charCodeAt(i) === 10) lines++;
  return `${head}\n…[${omittedChars} chars, ${lines} lines omitted]…\n${tail}`;
}

type ShellValue = Record<string, unknown> & { stdout?: unknown; stderr?: unknown };

function isShellValue(value: unknown): value is ShellValue {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const v = value as ShellValue;
  return typeof v.stdout === "string" || typeof v.stderr === "string";
}

/** Splits a character budget between stdout and stderr: what fits is kept whole, otherwise stdout gets two thirds. */
function splitBudget(out: number, err: number, budget: number): [number, number] {
  if (out + err <= budget) return [out, err];
  if (err <= Math.floor(budget / 3)) return [budget - err, err];
  if (out <= Math.floor((budget * 2) / 3)) return [out, budget - out];
  const outBudget = Math.floor((budget * 2) / 3);
  return [outBudget, budget - outBudget];
}

/** Middle-truncates a shell result's stdout and stderr so its JSON fits `limit` characters, appending `note` last. */
export function shrinkShellValue(value: ShellValue, note: string, limit = TOOL_RESULT_CHARS): ShellValue {
  const stdout = typeof value.stdout === "string" ? value.stdout : "";
  const stderr = typeof value.stderr === "string" ? value.stderr : "";
  let budget = Math.max(0, limit - 1024 - note.length);
  let candidate: ShellValue = value;
  for (let attempt = 0; attempt < 8; attempt++) {
    const [outBudget, errBudget] = splitBudget(stdout.length, stderr.length, budget);
    candidate = {
      ...value,
      ...(typeof value.stdout === "string" ? { stdout: truncateMiddle(stdout, outBudget) } : {}),
      ...(typeof value.stderr === "string" ? { stderr: truncateMiddle(stderr, errBudget) } : {}),
      note,
    };
    const size = JSON.stringify(candidate).length;
    if (size <= limit) return candidate;
    // Escaping (newlines, quotes, control characters) made the JSON longer than the text: shrink in proportion.
    budget = Math.max(0, Math.floor((budget * limit * 0.9) / size));
  }
  return candidate;
}

/** The full output written to the pad, bounded so `read_file` (which refuses files over its limit) can page it. */
export function spillText(value: ShellValue, maxBytes = MAX_FILE): { text: string; truncated: boolean } {
  const stdout = typeof value.stdout === "string" ? value.stdout : "";
  const stderr = typeof value.stderr === "string" ? value.stderr : "";
  const full = stderr ? `${stdout}${stdout && !stdout.endsWith("\n") ? "\n" : ""}--- stderr ---\n${stderr}` : stdout;
  let text = full;
  for (let attempt = 0; attempt < 8; attempt++) {
    const bytes = utf8Length(text);
    if (bytes <= maxBytes) break;
    text = truncateMiddle(text, Math.max(0, Math.floor((text.length * maxBytes * 0.95) / bytes) - 64));
  }
  return { text, truncated: text !== full };
}

function safeName(text: string): string {
  return text.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 120) || "call";
}

/**
 * Bounds an oversized shell result for the transcript: instead of cutting its JSON at the end (where build and test
 * errors are), it keeps the head and tail of stdout/stderr and saves the full output to the tab's own agent pad.
 * Without a pad (or when the write fails) nothing is written anywhere else; the note says so.
 */
export function* boundShellResult(
  profile: Profile,
  turn: number,
  callId: string,
  value: unknown,
  limit = TOOL_RESULT_CHARS,
): HostIoSteps<unknown> {
  if (!isShellValue(value)) return value;
  if (JSON.stringify(value).length <= limit) return value;
  const rel = `outputs/turn-${Math.max(0, Math.floor(turn))}-${safeName(callId)}.txt`;
  let note = "[full output not saved: agent pad unavailable]";
  if (ownPadDir(profile)) {
    try {
      const spill = spillText(value);
      const path = yield* confinedPath(profile, `pad:${rel}`, true);
      if (!(yield* host.io.fs.writeFileAtomic(path, spill.text))) throw new Error("write failed");
      note = `[full output${spill.truncated ? " (middle-truncated to fit the read limit)" : ""} saved to pad:${rel}; use read_file with offset/limit to inspect]`;
    } catch {
      note = "[full output not saved: agent pad write failed]";
    }
  }
  return shrinkShellValue(value, note, limit);
}
