import type { HostIoSteps } from "@codeterm/plugin-sdk";
import { MAX_BYTES } from "./constants";
import { cutText, sha256Hex, utf8Bytes } from "./message-utils";
import { historyRows, searchMessages, searchTerms } from "./parse";

const CURSOR_TTL_MS = 10 * 60_000;
const MAX_CURSORS = 12;
const SCAN_BUDGET_MS = 60_000;

export type HistoryWindow = { from?: string; before?: string; cursor?: string; maxPages: number };

export const HISTORY_OPTIONS = "[--from YYYY-MM-DD] [--before YYYY-MM-DD] [--cursor <cursor>] [--max-pages 1-5]";

export function parseHistoryWindow(flags: Map<string, string>): HistoryWindow | { error: string } {
  const from = flags.get("--from");
  const before = flags.get("--before");
  const cursor = flags.get("--cursor");
  const maxPages = flags.get("--max-pages") ?? "1";
  if ((from !== undefined && !validDate(from)) || (before !== undefined && !validDate(before)) || (from && before && from >= before)) {
    return { error: "invalid-request: Use UTC dates YYYY-MM-DD with --from earlier than --before." };
  }
  if (cursor !== undefined && !/^[a-f0-9]{32}$/.test(cursor)) return { error: "invalid-request: Use the returned nextCursor." };
  if (!/^[1-5]$/.test(maxPages)) return { error: "invalid-request: --max-pages must be an integer from 1 to 5." };
  return { from, before, cursor, maxPages: Number(maxPages) };
}

function validDate(date: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  const time = Date.parse(date);
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === date;
}

export type ChatPage = { messages: any[]; next: string };
type Item = { createdDateTime: string; content?: string; snippet?: string; untrusted: true };
type Position = {
  scope: string; at: number; started: boolean; next: string; pending: Item[]; recentLinks: string[]; truncated: boolean;
};
type Request = HistoryWindow & {
  identity: string; chat: { id: string; title: string }; query?: string; limit: number; maxBytes: number;
};
type ReadPage = (chat: string, next: string, timeout: number) => HostIoSteps<ChatPage | { error: string }>;

export function createChatHistory(now: () => number, readPage: ReadPage) {
  const positions = new Map<string, Position>();
  let sequence = 0;

  function* scan(request: Request): HostIoSteps<{ result: string } | { error: string }> {
    const { chat, cursor, from, before, query, limit, maxBytes } = request;
    const key = JSON.stringify([request.identity, chat.id, query ?? null, from ?? null, before ?? null]);
    const previous = cursor ? positions.get(cursor) : undefined;
    if (cursor && (!previous || previous.scope !== key || now() - previous.at >= CURSOR_TTL_MS)) {
      return { error: "invalid-request: History cursor expired or belongs to a different account, chat, query or date range. Repeat the original arguments or start again without --cursor." };
    }
    const startedAt = now();
    const position: Position = previous
      ? { ...previous, pending: [...previous.pending], recentLinks: [...previous.recentLinks] }
      : { scope: key, at: startedAt, started: false, next: "", pending: [], recentLinks: [], truncated: false };
    const lower = from ? Date.parse(from) : -Infinity;
    const upper = before ? Date.parse(before) : Infinity;
    const terms = query === undefined ? [] : searchTerms(query);
    const nextToken = sha256Hex(`chat-history:${startedAt}:${++sequence}:${Math.random()}`).slice(0, 32);
    const selected: Item[] = [];
    let scannedCount = 0;
    let oldest = Infinity;
    let pages = 0;
    let pageError: string | undefined;

    const output = (items: Item[], nextCursor: string | null) => ({
      ...(query === undefined ? { chatId: chat.id, messages: [...items].reverse() } : {
        query, chat, hits: items,
        scanned: { chats: 1, of: 1, messagesPerChat: 50 * request.maxPages, unreadable: [] },
      }),
      scannedCount, oldestTimestamp: Number.isFinite(oldest) ? new Date(oldest).toISOString() : null,
      pages, nextCursor, complete: nextCursor === null && !position.truncated && !pageError, truncated: position.truncated,
      ...(pageError ? { pageError } : {}),
    });

    while (selected.length < limit) {
      if (!position.pending.length) {
        const remaining = SCAN_BUDGET_MS - (now() - startedAt);
        if ((position.started && !position.next) || pages >= request.maxPages || remaining < 1000) break;
        const page = yield* readPage(chat.id, position.next, Math.min(30_000, remaining));
        if ("error" in page || (page.next && position.recentLinks.includes(page.next))) {
          const error = "error" in page ? page.error : "upstream-rejected: Teams repeated a continuation for this chat.";
          if (!selected.length && !pages) return { error };
          pageError = error;
          break;
        }
        pages++;
        position.started = true;
        position.next = page.next;
        position.recentLinks = [...position.recentLinks, page.next].slice(-12);
        scannedCount += page.messages.length;
        const inWindow = page.messages.filter(message => {
          const at = Date.parse(String(message?.originalarrivaltime || message?.composetime || ""));
          if (Number.isFinite(at)) {
            oldest = Math.min(oldest, at);
            return at >= lower && at < upper;
          }
          if (from || before) {
            if (/^(?:Text|RichText)/i.test(String(message?.messagetype || ""))) position.truncated = true;
            return false;
          }
          return true;
        });
        const rows = query === undefined ? historyRows(inWindow) : searchMessages(inWindow, terms, chat, true);
        position.pending = rows
          .sort((a, b) => (Date.parse(b.createdDateTime) || 0) - (Date.parse(a.createdDateTime) || 0))
          .map(row => ({ ...row, untrusted: true }));
        if (!position.pending.length) continue;
      }

      const item = position.pending[0];
      const candidate = [...selected, item];
      if (utf8Bytes(JSON.stringify(output(candidate, nextToken))) <= maxBytes - 120) {
        selected.push(item);
        position.pending.shift();
        continue;
      }
      if (selected.length) break;

      // Make progress even when one message exceeds the output budget.
      position.truncated = true;
      const field = query === undefined ? "content" : "snippet";
      const body = item[field] ?? "";
      const compact = query === undefined
        ? { ...item, [field]: "", contentTruncated: true }
        : { ...item, snippet: "", files: undefined, links: undefined, contentTruncated: true };
      let left = 0;
      let right = body.length;
      while (left < right) {
        const middle = Math.ceil((left + right) / 2);
        const clipped = { ...compact, [field]: cutText(body, middle) };
        if (utf8Bytes(JSON.stringify(output([clipped], nextToken))) <= maxBytes - 120) left = middle;
        else right = middle - 1;
      }
      const clipped = { ...compact, [field]: cutText(body, left) };
      if (utf8Bytes(JSON.stringify(output([clipped], nextToken))) <= maxBytes - 120) selected.push(clipped);
      position.pending.shift();
      break;
    }

    const more = !position.started || !!position.next || !!position.pending.length;
    if (more) {
      position.at = now();
      positions.set(nextToken, position);
      if (positions.size > MAX_CURSORS) positions.delete(positions.keys().next().value!);
    }
    const token = more ? nextToken : null;
    let result = JSON.stringify(output(selected, token));
    if (pageError && utf8Bytes(result) > maxBytes) {
      pageError = "The next Teams page could not be read.";
      result = JSON.stringify(output(selected, token));
    }
    return { result };
  }

  return { scan, clear: () => positions.clear() };
}
