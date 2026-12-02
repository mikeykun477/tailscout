/**
 * CoinGecko Onchain client (isomorphic — no Node-only imports, safe to
 * bundle for the browser with esbuild).
 *
 * Modes:
 *  - "pro":      https://pro-api.coingecko.com/api/v3/onchain/... with
 *                header `x-cg-pro-api-key`.
 *  - "public":   https://api.geckoterminal.com/api/v2/... (keyless; the
 *                same CoinGecko onchain dataset).
 *  - "recorded": parse pre-recorded API responses from `opts.fixtures`
 *                (keys: trending_pools, new_pools, token_info,
 *                token_pools, pool_ohlcv, token_price). Used for the
 *                offline demo and tests.
 *
 * All responses are JSON:API shaped ({ data: { attributes, relationships },
 * included: [...] }) and are normalized into the shared types in types.ts.
 */

import type { Candle, PoolSnapshot, TokenInfo, TxnWindow } from "./types.js";

export type ClientMode = "pro" | "public" | "recorded";

export interface ClientOptions {
  mode?: ClientMode;
  apiKey?: string;
  fixtures?: Record<string, unknown>;
  fetchFn?: typeof fetch;
}

export interface TailScoutClient {
  readonly mode: ClientMode;
  trendingPools(): Promise<PoolSnapshot[]>;
  newPools(): Promise<PoolSnapshot[]>;
  tokenInfo(address: string): Promise<TokenInfo>;
  tokenPools(address: string): Promise<PoolSnapshot[]>;
  poolOhlcv(poolAddress: string, timeframe?: string, limit?: number): Promise<Candle[]>;
  tokenPrices(addresses: string[]): Promise<Record<string, number>>;
}

const PRO_BASE = "https://pro-api.coingecko.com/api/v3/onchain";
const PUBLIC_BASE = "https://api.geckoterminal.com/api/v2";
const INCLUDE = "include=base_token,quote_token,dex";

/* ------------------------------------------------------------------ */
/* Small parsing helpers (null-safe, string numbers -> number)         */
/* ------------------------------------------------------------------ */

type Rec = Record<string, unknown>;

function asRec(v: unknown): Rec {
  return v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Rec) : {};
}

function asArr(v: unknown): unknown[] {
  return Array.isArray(v) ? v : [];
}

/** Parse a number that may arrive as a string; null when absent/invalid. */
export function num(v: unknown): number | null {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "string" && v.trim() !== "") {
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function numOr0(v: unknown): number {
  return num(v) ?? 0;
}

function str(v: unknown): string {
  return typeof v === "string" ? v : "";
}

/** "solana_<address>" -> "<address>"; plain ids pass through. */
function stripNetwork(id: string): string {
  const i = id.indexOf("_");
  return i >= 0 ? id.slice(i + 1) : id;
}

function relId(raw: Rec, key: string): string {
  const rel = asRec(asRec(raw.relationships)[key]);
  const data = asRec(rel.data);
  return str(data.id);
}

function parseTxnWindow(v: unknown): TxnWindow {
  const t = asRec(v);
  return {
    buys: numOr0(t.buys),
    sells: numOr0(t.sells),
    buyers: numOr0(t.buyers),
    sellers: numOr0(t.sellers),
    uniqueTraders: numOr0(t.unique_traders),
  };
}

/* ------------------------------------------------------------------ */
/* Normalizers (pure, exported for tests)                              */
/* ------------------------------------------------------------------ */

/**
 * Normalize one raw pool resource (a `data[]` element) into a PoolSnapshot.
 * `included` is the response-level `included[]` array (may be empty/absent
 * in recorded fixtures — token symbols then fall back to the pool name).
 */
export function normalizePool(
  raw: unknown,
  included: unknown,
  source: PoolSnapshot["source"],
): PoolSnapshot {
  const pool = asRec(raw);
  const attrs = asRec(pool.attributes);

  const includedById = new Map<string, Rec>();
  for (const item of asArr(included)) {
    const rec = asRec(item);
    const id = str(rec.id);
    if (id) includedById.set(id, rec);
  }

  const name = str(attrs.name);
  const nameParts = name.split("/").map((p) => p.trim());

  const baseTokenId = relId(pool, "base_token");
  const quoteTokenId = relId(pool, "quote_token");
  const baseIncluded = asRec(includedById.get(baseTokenId)?.attributes);
  const quoteIncluded = asRec(includedById.get(quoteTokenId)?.attributes);

  const baseSymbol = str(baseIncluded.symbol) || nameParts[0] || "UNKNOWN";
  const baseName = str(baseIncluded.name) || baseSymbol;
  const quoteSymbol = str(quoteIncluded.symbol) || nameParts[1] || "SOL";

  const pc = asRec(attrs.price_change_percentage);
  const vol = asRec(attrs.volume_usd);
  const txns = asRec(attrs.transactions);

  return {
    poolAddress: str(attrs.address) || stripNetwork(str(pool.id)),
    name,
    baseTokenAddress: stripNetwork(baseTokenId),
    baseSymbol,
    baseName,
    quoteSymbol,
    dexId: relId(pool, "dex"),
    createdAt: str(attrs.pool_created_at),
    priceUsd: num(attrs.base_token_price_usd) ?? num(attrs.token_price_usd) ?? 0,
    fdvUsd: num(attrs.fdv_usd),
    marketCapUsd: num(attrs.market_cap_usd),
    reserveUsd: numOr0(attrs.reserve_in_usd),
    priceChangePct: {
      m5: num(pc.m5),
      m15: num(pc.m15),
      m30: num(pc.m30),
      h1: num(pc.h1),
      h6: num(pc.h6),
      h24: num(pc.h24),
    },
    volumeUsd: {
      m5: numOr0(vol.m5),
      h1: numOr0(vol.h1),
      h6: numOr0(vol.h6),
      h24: numOr0(vol.h24),
    },
    txns: {
      h1: parseTxnWindow(txns.h1),
      h24: parseTxnWindow(txns.h24),
    },
    source,
  };
}

/**
 * Normalize a token resource into TokenInfo. Accepts either the `data`
 * element of a token response or the whole response object.
 */
export function normalizeToken(raw: unknown): TokenInfo {
  const root = asRec(raw);
  const data = asRec(root.data ?? root);
  const attrs = asRec(data.attributes);
  const vol = asRec(attrs.volume_usd);
  return {
    address: str(attrs.address) || stripNetwork(str(data.id)),
    name: str(attrs.name),
    symbol: str(attrs.symbol),
    decimals: num(attrs.decimals),
    coingeckoCoinId: str(attrs.coingecko_coin_id) || null,
    totalSupply: num(attrs.normalized_total_supply) ?? num(attrs.total_supply),
    priceUsd: num(attrs.price_usd),
    fdvUsd: num(attrs.fdv_usd),
    marketCapUsd: num(attrs.market_cap_usd),
    totalReserveUsd: num(attrs.total_reserve_in_usd),
    volume24hUsd: num(vol.h24),
  };
}

function parsePoolList(payload: unknown, source: PoolSnapshot["source"]): PoolSnapshot[] {
  const root = asRec(payload);
  const included = root.included;
  return asArr(root.data).map((item) => normalizePool(item, included, source));
}

function parseOhlcv(payload: unknown, limit: number): Candle[] {
  const root = asRec(payload);
  const attrs = asRec(asRec(root.data).attributes);
  const candles: Candle[] = [];
  for (const row of asArr(attrs.ohlcv_list)) {
    const r = asArr(row);
    const ts = num(r[0]);
    if (ts === null) continue;
    candles.push({
      ts,
      open: numOr0(r[1]),
      high: numOr0(r[2]),
      low: numOr0(r[3]),
      close: numOr0(r[4]),
      volumeUsd: numOr0(r[5]),
    });
  }
  // API returns newest first; expose chronological order, most recent `limit`.
  candles.sort((a, b) => a.ts - b.ts);
  return limit > 0 ? candles.slice(-limit) : candles;
}

function parseTokenPrices(payload: unknown, addresses: string[]): Record<string, number> {
  const root = asRec(payload);
  const attrs = asRec(asRec(root.data).attributes);
  const prices = asRec(attrs.token_prices);
  const out: Record<string, number> = {};
  const wanted = addresses.length > 0 ? addresses : Object.keys(prices);
  for (const addr of wanted) {
    const p = num(prices[addr]);
    if (p !== null) out[addr] = p;
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* Client factory                                                      */
/* ------------------------------------------------------------------ */

export function createClient(opts: ClientOptions = {}): TailScoutClient {
  const mode: ClientMode =
    opts.mode ?? (opts.fixtures ? "recorded" : opts.apiKey ? "pro" : "public");
  const fetchFn: typeof fetch = opts.fetchFn ?? globalThis.fetch;
  const fixtures = opts.fixtures ?? {};

  function fixture(key: string): unknown {
    if (!(key in fixtures)) {
      throw new Error(`recorded fixture missing: ${key}`);
    }
    return fixtures[key];
  }

  async function getJson(path: string): Promise<unknown> {
    const base = mode === "pro" ? PRO_BASE : PUBLIC_BASE;
    const headers: Record<string, string> = { accept: "application/json" };
    if (mode === "pro") {
      if (!opts.apiKey) throw new Error("pro mode requires an apiKey");
      headers["x-cg-pro-api-key"] = opts.apiKey;
    }
    const res = await fetchFn(`${base}${path}`, { headers });
    if (!res.ok) {
      throw new Error(`CoinGecko onchain request failed: HTTP ${res.status} for ${path}`);
    }
    return res.json();
  }

  return {
    mode,

    async trendingPools(): Promise<PoolSnapshot[]> {
      if (mode === "recorded") return parsePoolList(fixture("trending_pools"), "trending");
      return parsePoolList(
        await getJson(`/networks/solana/trending_pools?${INCLUDE}`),
        "trending",
      );
    },

    async newPools(): Promise<PoolSnapshot[]> {
      if (mode === "recorded") return parsePoolList(fixture("new_pools"), "new");
      return parsePoolList(await getJson(`/networks/solana/new_pools?${INCLUDE}`), "new");
    },

    async tokenInfo(address: string): Promise<TokenInfo> {
      if (mode === "recorded") return normalizeToken(fixture("token_info"));
      return normalizeToken(
        await getJson(`/networks/solana/tokens/${encodeURIComponent(address)}`),
      );
    },

    async tokenPools(address: string): Promise<PoolSnapshot[]> {
      if (mode === "recorded") return parsePoolList(fixture("token_pools"), "token");
      return parsePoolList(
        await getJson(`/networks/solana/tokens/${encodeURIComponent(address)}/pools?${INCLUDE}`),
        "token",
      );
    },

    async poolOhlcv(
      poolAddress: string,
      timeframe = "hour",
      limit = 24,
    ): Promise<Candle[]> {
      if (mode === "recorded") return parseOhlcv(fixture("pool_ohlcv"), limit);
      const payload = await getJson(
        `/networks/solana/pools/${encodeURIComponent(poolAddress)}/ohlcv/${encodeURIComponent(timeframe)}?limit=${limit}`,
      );
      return parseOhlcv(payload, limit);
    },

    async tokenPrices(addresses: string[]): Promise<Record<string, number>> {
      if (mode === "recorded") return parseTokenPrices(fixture("token_price"), addresses);
      const joined = addresses.map((a) => encodeURIComponent(a)).join(",");
      return parseTokenPrices(
        await getJson(`/simple/networks/solana/token_price/${joined}`),
        addresses,
      );
    },
  };
}
