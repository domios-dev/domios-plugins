import { MAX_COUNT, SEARCH_DEFAULT_LIMIT } from "./constants";
import { HISTORY_OPTIONS, parseHistoryWindow, type HistoryWindow } from "./chat-history";

const SEARCH_USAGE = `Usage: search-messages <query> [--chat <chat-id | name>] [--limit 1-50] ${HISTORY_OPTIONS}. Quote a multi-word chat name.`;
const PAGE_FLAGS = ["--from", "--before", "--cursor", "--max-pages"];

export function parseHistoryArgs(args: string[], defaultLimit: number): (HistoryWindow & { limit: number }) | { error: string } {
  const flags = new Map<string, string>();
  let limit = defaultLimit;
  let start = 0;
  if (args[0] !== undefined && !args[0].startsWith("--")) {
    if (!/^[0-9]{1,3}$/.test(args[0]) || Number(args[0]) < 1) return { error: "History count must be an integer from 1 to 50." };
    limit = Math.min(MAX_COUNT, Number(args[0]));
    start++;
  }
  for (let i = start; i < args.length; i += 2) {
    const flag = args[i];
    const value = args[i + 1];
    if (!(PAGE_FLAGS.includes(flag) || flag === "--limit") || !value || flags.has(flag)) {
      return { error: `invalid-request: Usage: history <chat-id> [n | --limit 1-50] ${HISTORY_OPTIONS}.` };
    }
    if (flag === "--limit") {
      if (start || !/^[0-9]{1,2}$/.test(value) || Number(value) < 1 || Number(value) > MAX_COUNT) {
        return { error: "invalid-request: Give one history limit from 1 to 50." };
      }
      limit = Number(value);
    }
    flags.set(flag, value);
  }
  const window = parseHistoryWindow(flags);
  return "error" in window ? window : { ...window, limit };
}

export function parseSearchArgs(args: string[]): (HistoryWindow & { query: string; chat?: string; limit: number }) | { error: string } {
  const words: string[] = [];
  const flags = new Map<string, string>();
  let chat: string | undefined;
  let limit = SEARCH_DEFAULT_LIMIT;
  for (let i = 0; i < args.length; i++) {
    const arg = String(args[i]);
    if (arg === "--chat") {
      const value = String(args[i + 1] ?? "").trim();
      if (chat !== undefined || !value || value.length > 512) return { error: `invalid-request: ${SEARCH_USAGE}` };
      chat = value;
      i++;
    } else if (arg === "--limit") {
      const value = String(args[i + 1] ?? "");
      if (!/^[0-9]{1,2}$/.test(value) || Number(value) < 1 || Number(value) > MAX_COUNT) return { error: `invalid-request: --limit must be an integer from 1 to ${MAX_COUNT}.` };
      limit = Number(value);
      i++;
    } else if (PAGE_FLAGS.includes(arg)) {
      const value = args[++i];
      if (!value || flags.has(arg)) return { error: `invalid-request: ${SEARCH_USAGE}` };
      flags.set(arg, value);
    } else words.push(arg);
  }
  const query = words.join(" ").trim();
  if (query.length < 2 || query.length > 200) return { error: `invalid-request: ${SEARCH_USAGE} The query needs 2 to 200 characters.` };
  if (flags.size && chat === undefined) return { error: "invalid-request: Date-range and pagination options require --chat." };
  const window = parseHistoryWindow(flags);
  return "error" in window ? window : { ...window, query, chat, limit };
}

