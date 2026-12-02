import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import { createClient, normalizePool, normalizeToken } from "../src/client.js";

function fixture(name: string): unknown {
  const url = new URL(`../../fixtures/${name}.json`, import.meta.url);
  return JSON.parse(readFileSync(url, "utf8")) as unknown;
}

const fixtures: Record<string, unknown> = {
  trending_pools: fixture("trending_pools"),
  new_pools: fixture("new_pools"),
  token_info: fixture("token_info"),
  token_pools: fixture("token_pools"),
  pool_ohlcv: fixture("pool_ohlcv"),
  token_price: fixture("token_price"),
};

const CLAUDIA = "2j5SaS7xy776qCBpyPQbZjyQSAtKiFgrwjfErthnW2ZM";
const WSOL = "So11111111111111111111111111111111111111112";

describe("recorded client", () => {
  const client = createClient({ mode: "recorded", fixtures });

  it("normalizes trending pools from the fixture", async () => {
    const pools = await client.trendingPools();
    assert.equal(pools.length, 20);
    const first = pools[0];
    assert.equal(first.baseSymbol, "CLAUDIA");
    assert.equal(first.quoteSymbol, "SOL");
    assert.equal(first.baseTokenAddress, CLAUDIA);
    assert.equal(first.poolAddress, "Fe7bpDYCs74GqiCUF14HwgUMToPKV1d9mDYVX5BTohFr");
    assert.equal(first.dexId, "pumpswap");
    assert.equal(first.source, "trending");
    // String numbers become real numbers.
    assert.ok(first.reserveUsd > 500_000);
    assert.ok(first.priceUsd > 0.01 && first.priceUsd < 0.02);
    assert.ok(Math.abs((first.priceChangePct.h24 ?? 0) - 96.233) < 0.01);
    assert.equal(first.txns.h24.uniqueTraders, 11864);
    assert.ok(first.volumeUsd.h24 > 9_000_000);
    assert.ok(first.fdvUsd !== null && first.fdvUsd > 13_000_000);
  });

  it("normalizes new pools (thin, brand-new long tail)", async () => {
    const pools = await client.newPools();
    assert.equal(pools.length, 20);
    assert.equal(pools[0].baseSymbol, "CHIMP");
    assert.equal(pools[0].source, "new");
    assert.ok(pools[0].reserveUsd > 1_000 && pools[0].reserveUsd < 2_000);
    assert.equal(pools[0].fdvUsd, null); // nulls stay null, never NaN
  });

  it("normalizes token info", async () => {
    const info = await client.tokenInfo(CLAUDIA);
    assert.equal(info.symbol, "CLAUDIA");
    assert.equal(info.name, "Claudia");
    assert.equal(info.decimals, 6);
    assert.equal(info.coingeckoCoinId, "claudia-2");
    assert.ok(info.priceUsd !== null && info.priceUsd > 0.01);
    assert.ok(info.totalSupply !== null && info.totalSupply > 900_000_000);
    assert.ok(info.volume24hUsd !== null && info.volume24hUsd > 13_000_000);
  });

  it("normalizes token pools with source=token", async () => {
    const pools = await client.tokenPools(CLAUDIA);
    assert.equal(pools.length, 20);
    assert.ok(pools.every((p) => p.source === "token"));
    // The top pool is CLAUDIA-based; the list also includes pools where
    // CLAUDIA is the quote token (e.g. "MEMSYNC / CLAUDIA").
    assert.equal(pools[0].baseTokenAddress, CLAUDIA);
    assert.ok(
      pools.every((p) => p.baseTokenAddress === CLAUDIA || p.quoteSymbol === "CLAUDIA"),
    );
  });

  it("parses OHLCV into chronological candles", async () => {
    const candles = await client.poolOhlcv("Fe7bpDYCs74GqiCUF14HwgUMToPKV1d9mDYVX5BTohFr");
    assert.equal(candles.length, 24);
    for (let i = 1; i < candles.length; i++) {
      assert.ok(candles[i].ts > candles[i - 1].ts, "timestamps ascend");
    }
    const last = candles[candles.length - 1];
    assert.ok(last.close > 0.014 && last.close < 0.015);
    assert.ok(last.volumeUsd > 0);
  });

  it("respects the OHLCV limit", async () => {
    const candles = await client.poolOhlcv("any", "hour", 5);
    assert.equal(candles.length, 5);
  });

  it("parses simple token prices", async () => {
    const prices = await client.tokenPrices([CLAUDIA, WSOL]);
    assert.ok(prices[CLAUDIA] > 0.01 && prices[CLAUDIA] < 0.02);
    assert.ok(prices[WSOL] > 70 && prices[WSOL] < 75);
  });

  it("throws on a missing recorded fixture", async () => {
    const empty = createClient({ mode: "recorded", fixtures: {} });
    await assert.rejects(() => empty.trendingPools(), /fixture missing/);
  });
});

describe("normalizePool / normalizeToken (pure)", () => {
  it("prefers included[] token symbols over the pool name", () => {
    const raw = {
      id: "solana_PoolAddr1111111111111111111111111111111",
      type: "pool",
      attributes: {
        address: "PoolAddr1111111111111111111111111111111",
        name: "WRONG / SOL",
        pool_created_at: "2026-12-01T00:00:00Z",
        base_token_price_usd: "1.5",
        reserve_in_usd: "42000",
        fdv_usd: null,
        market_cap_usd: null,
        price_change_percentage: { h1: "2.5", h24: "-4" },
        volume_usd: { h1: "100", h6: "600", h24: "2400" },
        transactions: {
          h1: { buys: 3, sells: 1, buyers: 2, sellers: 1, unique_traders: 3 },
          h24: { buys: 30, sells: 10, buyers: 20, sellers: 8, unique_traders: 25 },
        },
      },
      relationships: {
        base_token: { data: { id: "solana_BaseAddr111111111111111111111111111111", type: "token" } },
        quote_token: { data: { id: `solana_${WSOL}`, type: "token" } },
        dex: { data: { id: "raydium", type: "dex" } },
      },
    };
    const included = [
      {
        id: "solana_BaseAddr111111111111111111111111111111",
        type: "token",
        attributes: { symbol: "RIGHT", name: "Right Token" },
      },
      { id: `solana_${WSOL}`, type: "token", attributes: { symbol: "SOL", name: "Wrapped SOL" } },
    ];
    const pool = normalizePool(raw, included, "trending");
    assert.equal(pool.baseSymbol, "RIGHT");
    assert.equal(pool.baseName, "Right Token");
    assert.equal(pool.baseTokenAddress, "BaseAddr111111111111111111111111111111");
    assert.equal(pool.priceUsd, 1.5);
    assert.equal(pool.reserveUsd, 42000);
    assert.equal(pool.priceChangePct.m5, null);
    assert.equal(pool.priceChangePct.h24, -4);
  });

  it("falls back to the pool name when included[] is absent", () => {
    const raw = {
      id: "solana_PoolAddr2222222222222222222222222222222",
      type: "pool",
      attributes: { address: "PoolAddr2222222222222222222222222222222", name: "PEPE / USDC" },
      relationships: {
        base_token: { data: { id: "solana_BaseAddr222222222222222222222222222222", type: "token" } },
        quote_token: { data: { id: "solana_QuoteAddr22222222222222222222222222222", type: "token" } },
        dex: { data: { id: "orca", type: "dex" } },
      },
    };
    const pool = normalizePool(raw, undefined, "new");
    assert.equal(pool.baseSymbol, "PEPE");
    assert.equal(pool.quoteSymbol, "USDC");
    assert.equal(pool.reserveUsd, 0);
    assert.equal(pool.priceUsd, 0);
  });

  it("normalizeToken accepts a full response or a data element", () => {
    const fromResponse = normalizeToken(fixtures.token_info);
    const data = (fixtures.token_info as { data: unknown }).data;
    const fromData = normalizeToken(data);
    assert.deepEqual(fromResponse, fromData);
    assert.equal(fromResponse.address, CLAUDIA);
  });
});

describe("live-mode request building (fake fetch)", () => {
  function fakeFetch(capture: { url?: string; headers?: Record<string, string> }) {
    return (async (url: string, init?: { headers?: Record<string, string> }) => {
      capture.url = url;
      capture.headers = init?.headers;
      return {
        ok: true,
        status: 200,
        json: async () => fixtures.trending_pools,
      };
    }) as unknown as typeof fetch;
  }

  it("pro mode hits the pro base with the API key header", async () => {
    const capture: { url?: string; headers?: Record<string, string> } = {};
    const client = createClient({ mode: "pro", apiKey: "CG-test-key", fetchFn: fakeFetch(capture) });
    const pools = await client.trendingPools();
    assert.equal(pools.length, 20);
    assert.ok(capture.url?.startsWith("https://pro-api.coingecko.com/api/v3/onchain/networks/solana/trending_pools"));
    assert.ok(capture.url?.includes("include=base_token,quote_token,dex"));
    assert.equal(capture.headers?.["x-cg-pro-api-key"], "CG-test-key");
  });

  it("public mode hits GeckoTerminal keyless", async () => {
    const capture: { url?: string; headers?: Record<string, string> } = {};
    const client = createClient({ mode: "public", fetchFn: fakeFetch(capture) });
    await client.newPools();
    assert.ok(capture.url?.startsWith("https://api.geckoterminal.com/api/v2/networks/solana/new_pools"));
    assert.equal(capture.headers?.["x-cg-pro-api-key"], undefined);
  });

  it("surfaces HTTP errors", async () => {
    const failing = (async () => ({
      ok: false,
      status: 429,
      json: async () => ({}),
    })) as unknown as typeof fetch;
    const client = createClient({ mode: "public", fetchFn: failing });
    await assert.rejects(() => client.trendingPools(), /HTTP 429/);
  });
});
