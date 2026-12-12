import { ioThen, type FetchResult, type HostIoSteps, type ModelGroupUsage } from "@codeterm/plugin-sdk";
import { resolveEndpointKey, type ProviderEndpoint } from "./providers/types";

const DEEPSEEK_HOST = "api.deepseek.com";
const DEEPSEEK_BALANCE_URL = "https://api.deepseek.com/user/balance";
const BALANCE_TTL_MS = 60_000;
const BALANCE_TIMEOUT_MS = 4000;

interface CacheEntry {
  atMs: number;
  cents: number | null;
}

const balanceCache = new Map<string, CacheEntry>();
let balanceGeneration = 0;

export function clearBalanceCache(): void {
  balanceCache.clear();
  balanceGeneration++;
}

export function isDeepseekEndpoint(endpoint: ProviderEndpoint): boolean {
  const raw = String(endpoint.baseUrl || "").trim();
  if (!raw) return false;
  const match = raw.match(/^https?:\/\/([^/:?#]+)/i);
  return match ? match[1].toLowerCase() === DEEPSEEK_HOST : false;
}

interface DeepseekBalanceInfo {
  currency?: unknown;
  total_balance?: unknown;
}

function isBalanceRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function parseDeepseekBalanceCents(
  response: { status?: number; body?: string } | null | undefined,
): number | null {
  if (!response || response.status !== 200 || typeof response.body !== "string") return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(response.body);
  } catch {
    return null;
  }
  if (!isBalanceRecord(parsed) || !Array.isArray(parsed.balance_infos)) return null;
  const infos: readonly unknown[] = parsed.balance_infos;
  // The spend snapshot renders USD amounts.
  const usd = infos.find(
    (info: unknown): info is DeepseekBalanceInfo => isBalanceRecord(info) && info.currency === "USD",
  );
  const total = usd?.total_balance;
  if (typeof total !== "string" || !/^-?\d+(?:\.\d+)?$/.test(total)) return null;
  const cents = Math.round(Number(total) * 100);
  return Number.isSafeInteger(cents) ? cents : null;
}

function* readDeepseekEndpointBalance(endpoint: ProviderEndpoint): HostIoSteps<number | null> {
  const cacheKey = `${endpoint.id}|${endpoint.secret ?? ""}`;
  const now = host.unixNowMs();
  const cached = balanceCache.get(cacheKey);
  if (cached && now - cached.atMs < BALANCE_TTL_MS) return cached.cents;

  let key: string | null = null;
  try {
    key = yield* resolveEndpointKey(endpoint);
  } catch {
    return null;
  }
  if (!key) return null;

  const gen = balanceGeneration;
  let result: FetchResult | null = null;
  try {
    result = yield* ioThen(
      host.io.fetch({
        url: DEEPSEEK_BALANCE_URL,
        method: "GET",
        headers: { authorization: `Bearer ${key}` },
        timeoutMs: BALANCE_TIMEOUT_MS,
      }),
      (reply: FetchResult) => reply,
    );
  } catch {
    // Unavailable balance stays unknown; never fail the usage probe.
  }
  const cents = parseDeepseekBalanceCents(result);
  if (gen === balanceGeneration) {
    balanceCache.set(cacheKey, { atMs: host.unixNowMs(), cents });
  }
  return cents;
}

function modelIdsOf(endpoint: ProviderEndpoint): string[] {
  if (!Array.isArray(endpoint.models)) return [];
  const ids: string[] = [];
  for (const entry of endpoint.models) {
    const raw = typeof entry === "string" ? entry : entry && typeof entry === "object" ? entry.id : "";
    const trimmed = String(raw || "").trim();
    if (trimmed && !ids.includes(trimmed)) ids.push(trimmed);
  }
  return ids;
}

export function* listModelGroupUsage(
  endpoints: readonly ProviderEndpoint[],
): HostIoSteps<ModelGroupUsage[]> {
  const out: ModelGroupUsage[] = [];
  const seen = new Set<string>();
  const push = (group: string, cents: number) => {
    if (!group || seen.has(group)) return;
    seen.add(group);
    out.push({
      group,
      messages: 0,
      input_tokens: 0,
      output_tokens: 0,
      cache_read_tokens: 0,
      cache_write_tokens: 0,
      cost_micros: 0,
      spend_remaining_cents: cents,
    });
  };
  for (const endpoint of endpoints) {
    if (!isDeepseekEndpoint(endpoint)) continue;
    const cents = yield* readDeepseekEndpointBalance(endpoint);
    if (cents == null) continue;
    push(endpoint.id, cents);
    // Single-endpoint models are reported as bare leaf ids by sessionInfo(), so index them too.
    for (const modelId of modelIdsOf(endpoint)) push(modelId, cents);
  }
  return out;
}
