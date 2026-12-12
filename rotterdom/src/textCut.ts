// A UTF-16 cut inside a surrogate pair leaves a lone surrogate. `encodeURIComponent` (every UTF-8 byte count)
// throws a URIError on one ("invalid character" in QuickJS), and a server's JSON parser may reject the request
// that carries it. Every bounded text Rotterdom builds cuts here (after codeterm plugins/provider-shared/textCut.ts),
// byte counts never throw, and every outbound request body is well-formed.

const isHigh = (unit: number) => unit >= 0xd800 && unit <= 0xdbff;
const isLow = (unit: number) => unit >= 0xdc00 && unit <= 0xdfff;

/** At most `units` leading UTF-16 units, one fewer when the cut would split a pair. */
export function headUnits(text: string, units: number): string {
  if (units >= text.length) return text;
  const end = Math.max(0, Math.floor(units));
  return end > 0 && isHigh(text.charCodeAt(end - 1)) && isLow(text.charCodeAt(end))
    ? text.slice(0, end - 1)
    : text.slice(0, end);
}

/**
 * At most `units` trailing UTF-16 units, one fewer when the cut would split a pair.
 * `units <= 0` yields "", unlike `slice(-0)`, which returns the whole string.
 */
export function tailUnits(text: string, units: number): string {
  if (units >= text.length) return text;
  if (units <= 0) return "";
  const start = text.length - Math.floor(units);
  return isLow(text.charCodeAt(start)) && isHigh(text.charCodeAt(start - 1)) ? text.slice(start + 1) : text.slice(start);
}

/** A lone surrogate: a high one not followed by a low one, or a low one not preceded by a high one. */
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

/** `text` with every lone surrogate replaced by U+FFFD (what a UTF-8 encoder writes for one). */
export function wellFormed(text: string): string {
  return text.replace(LONE_SURROGATE, "\uFFFD");
}

/** UTF-8 length of `text`; never throws: a lone surrogate counts as the 3 bytes of U+FFFD. */
export function utf8Length(text: string): number {
  try {
    return unescape(encodeURIComponent(text)).length;
  } catch {
    return unescape(encodeURIComponent(wellFormed(text))).length;
  }
}

/** `value` with every string (keys included) made well-formed; `fix` decides what else a string loses. */
function mapStrings(value: unknown, fix: (text: string) => string): unknown {
  if (typeof value === "string") return fix(value);
  if (Array.isArray(value)) return value.map((item) => mapStrings(item, fix));
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) out[fix(key)] = mapStrings(item, fix);
    return out;
  }
  return value;
}

/**
 * A JSON request body whose strings carry no lone surrogate. `JSON.stringify` writes a lone surrogate as a
 * `\uDxxx` escape that strict parsers (llama-server's nlohmann::json among them) reject; those strings get U+FFFD.
 * A body without a surrogate escape or a raw lone surrogate is returned as it is.
 */
export function wellFormedJson(body: string): string {
  if (!/\\u[dD][89a-fA-F]/.test(body) && wellFormed(body) === body) return body;
  try {
    return JSON.stringify(mapStrings(JSON.parse(body), wellFormed));
  } catch {
    return wellFormed(body);
  }
}

/**
 * Whether a server's error answer says it could not parse the request body (llama-server: HTTP 500 with a
 * `json.exception.parse_error`; others: 400/422 "invalid JSON", "malformed", "invalid UTF-8"), as opposed to
 * refusing what the request asks.
 */
export function malformedBodyRejection(status: number | undefined, body: string | undefined): boolean {
  if (status !== 400 && status !== 422 && status !== 500) return false;
  return /parse[_ ]error|json\.exception|surrogate|malformed|utf-?8|invalid (?:json|string|unicode|character|escape)|unexpected (?:token|character|end of)|(?:failed to|cannot|could not|unable to) parse/i.test(
    body ?? "",
  );
}

export interface ContextOverflowRejection {
  status: number;
  promptTokens?: number;
  contextTokens?: number;
}

const CONTEXT_OVERFLOW_BODY_LIMIT = 4096;

const CONTEXT_OVERFLOW_PATTERN =
  /exceed_context_size_error|context_length_exceeded|exceeds (?:the )?(?:available )?context (?:size|length|window|limit)|max(?:imum)? context (?:length|size|window)|prompt is too long|input is too long|too many tokens|context (?:window|length|size|limit) exceeded/i;

function positiveSafeInt(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

/**
 * Classifies an HTTP 400/413/422 error answer indicating the prompt exceeded the server's context window.
 * Inspects only a bounded prefix and never retains or returns raw upstream body text.
 */
export function contextOverflowRejection(
  status: number | undefined,
  body: string | undefined,
): ContextOverflowRejection | null {
  if (status !== 400 && status !== 413 && status !== 422) return null;
  const sample = headUnits(body ?? "", CONTEXT_OVERFLOW_BODY_LIMIT);
  if (!sample) return null;

  let matched = false;
  let promptTokens: number | undefined;
  let contextTokens: number | undefined;

  try {
    const parsed = JSON.parse(sample) as {
      error?: unknown;
      code?: unknown;
      type?: unknown;
      message?: unknown;
      n_prompt_tokens?: unknown;
      n_ctx?: unknown;
    };
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      const errObj =
        parsed.error && typeof parsed.error === "object" && !Array.isArray(parsed.error)
          ? (parsed.error as Record<string, unknown>)
          : null;
      const source = errObj ?? (parsed as Record<string, unknown>);
      const fields = [
        source.type,
        source.code,
        source.message,
        typeof parsed.error === "string" ? parsed.error : undefined,
      ];
      for (const field of fields) {
        if (typeof field === "string" && CONTEXT_OVERFLOW_PATTERN.test(field)) {
          matched = true;
          break;
        }
      }
      if (matched) {
        promptTokens = positiveSafeInt(source.n_prompt_tokens);
        contextTokens = positiveSafeInt(source.n_ctx);
      }
    }
  } catch {
    // Non-JSON or truncated body: fall back to bounded pattern check without extracting counts.
  }

  if (!matched && CONTEXT_OVERFLOW_PATTERN.test(sample)) {
    matched = true;
  }
  if (!matched) return null;
  return {
    status,
    ...(promptTokens !== undefined && contextTokens !== undefined ? { promptTokens, contextTokens } : {}),
  };
}

/** Formats a fixed safe user-facing reason for an upstream context-overflow rejection (never echoing raw body text). */
export function formatContextOverflowReason(rejection: ContextOverflowRejection): string {
  if (rejection.promptTokens !== undefined && rejection.contextTokens !== undefined) {
    return `Model server refused the request: prompt exceeds the server context limit (${rejection.promptTokens} > ${rejection.contextTokens} tokens, HTTP ${rejection.status}).`;
  }
  return `Model server refused the request: prompt exceeds the server context limit (HTTP ${rejection.status}).`;
}

/** C0 controls other than tab, newline and carriage return, and the noncharacters U+FFFE / U+FFFF. */
const UNSAFE_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g;

/**
 * The stronger repair after a server rejected a body as malformed: strings lose lone surrogates, control
 * characters other than whitespace and noncharacters, and the JSON is written in ASCII (`\uXXXX` escapes), so no
 * transport or UTF-8 decoder in between can change a byte of it.
 */
export function repairJsonBody(body: string): string {
  let json: string;
  try {
    json = JSON.stringify(mapStrings(JSON.parse(body), (text) => wellFormed(text).replace(UNSAFE_CHARS, "")));
  } catch {
    return wellFormed(body).replace(UNSAFE_CHARS, "");
  }
  return json.replace(/[\u007F-\uFFFF]/g, (ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, "0")}`);
}
