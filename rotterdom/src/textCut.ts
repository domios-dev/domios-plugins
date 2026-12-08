// A UTF-16 cut inside a surrogate pair leaves a lone surrogate. `encodeURIComponent` (every UTF-8 byte count)
// throws a URIError on one ("invalid character" in QuickJS). Every bounded text Rotterdom builds cuts here (after
// codeterm plugins/provider-shared/textCut.ts), and byte counts never throw.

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
  return text.replace(LONE_SURROGATE, "�");
}

/** UTF-8 length of `text`; never throws: a lone surrogate counts as the 3 bytes of U+FFFD. */
export function utf8Length(text: string): number {
  try {
    return unescape(encodeURIComponent(text)).length;
  } catch {
    return unescape(encodeURIComponent(wellFormed(text))).length;
  }
}
