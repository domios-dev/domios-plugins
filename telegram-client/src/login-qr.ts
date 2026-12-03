const ANSI_ESCAPE = /\u001b(?:\[[0-?]*[ -/]*[@-~]|\][^\u0007\u001b]*(?:\u0007|\u001b\\))/g;
const TG_LOGIN_URL = /tg:\/\/login\?token=[A-Za-z0-9_%=-]+/gi;

export function stripAnsi(text: string): string {
  return String(text || "").replace(ANSI_ESCAPE, "");
}

/**
 * Return only newline-terminated lines so a partially written trailing line
 * from a live subprocess log is never parsed.
 */
export function completeLines(text: string): string[] {
  const raw = String(text || "");
  const lastNewline = raw.lastIndexOf("\n");
  if (lastNewline < 0) return [];
  return raw.slice(0, lastNewline).split(/\r?\n/);
}

/**
 * Extract the newest tg://login?token=... URL from complete stderr lines.
 * pinned tg v0.11.0 writes QR links only as plain stderr lines with no expiry
 * metadata, so this makes no freshness claim.
 */
export function extractLatestQrLink(text: string): string | null {
  const lines = completeLines(text);
  for (let i = lines.length - 1; i >= 0; i--) {
    const clean = stripAnsi(lines[i]);
    const matches = clean.match(TG_LOGIN_URL);
    if (!matches || !matches.length) continue;
    const newest = matches[matches.length - 1].replace(/[),.;]+$/, "");
    if (newest) return newest;
  }
  return null;
}
