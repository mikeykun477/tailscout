import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import { createClient } from "../src/client.js";
import { scorePool } from "../src/scoring.js";
import type { Candle, PoolSnapshot } from "../src/types.js";

const NOW = new Date("2026-12-02T12:00:00Z");

function makePool(overrides: Partial<PoolSnapshot> = {}): PoolSnapshot {
  return {
    poolAddress: "Pool111111111111111111111111111111111111111",
    name: "HEALTHY / SOL",
    baseTokenAddress: "Base111111111111111111111111111111111111111",
    baseSymbol: "HEALTHY",
    baseName: "Healthy",
    quoteSymbol: "SOL",
    dexId: "raydium",
    createdAt: "2026-12-01T06:00:00Z", // 30h before NOW
    priceUsd: 0.05,
    fdvUsd: 2_000_000,
    marketCapUsd: 2_000_000,
    reserveUsd: 400_000,
    priceChangePct: { m5: 0.5, m15: 1, m30: 2, h1: 4, h6: 12, h24: 35 },
    volumeUsd: { m5: 5_000, h1: 60_000, h6: 240_000, h24: 600_000 },
    txns: {
      h1: { buys: 220, sells: 150, buyers: 90, sellers: 60, uniqueTraders: 140 },
      h24: { buys: 3000, sells: 2100, buyers: 1100, sellers: 800, uniqueTraders: 900 },
    },
    source: "trending",
    ...overrides,
  };
}

describe("scorePool", () => {
  it("scores a healthy, liquid, accelerating pool above the buy bar", () => {
    const s = scorePool(makePool(), undefined, NOW);
    assert.ok(s.total >= 70, `expected >=70, got ${s.total}`);
    assert.ok(s.liquidity >= 75);
    assert.ok(!s.flags.includes("thin-liquidity"));
    assert.ok(!s.flags.includes("brand-new-pool"));
    assert.ok(!s.flags.includes("overheated"));
  });

  it("scores a thin brand-new pool low with the right flags", () => {
    const thin = makePool({
      createdAt: "2026-12-02T11:30:00Z", // 30 minutes old
      reserveUsd: 1_500,
      fdvUsd: 90_000,
      priceChangePct: { m5: 0, m15: 0, m30: 0, h1: 0, h6: 0, h24: 0 },
      volumeUsd: { m5: 10, h1: 10, h6: 10, h24: 10 },
      txns: {
        h1: { buys: 1, sells: 0, buyers: 1, sellers: 0, uniqueTraders: 1 },
        h24: { buys: 1, sells: 0, buyers: 1, sellers: 0, uniqueTraders: 1 },
      },
    });
    const s = scorePool(thin, undefined, NOW);
    assert.ok(s.total < 40, `expected <40, got ${s.total}`);
    assert.ok(s.flags.includes("thin-liquidity"));
    assert.ok(s.flags.includes("brand-new-pool"));
    assert.ok(s.flags.includes("low-breadth"));
    assert.ok(s.flags.includes("fdv-inflated")); // 90k FDV vs 1.5k reserve = 60x
    assert.ok(s.age < 25);
    assert.ok(s.liquidity < 25);
  });

  it("detects overheated momentum and punishes it", () => {
    const hot = makePool({
      priceChangePct: { m5: 5, m15: 12, m30: 20, h1: 45, h6: 180, h24: 450 },
    });
    const warm = makePool({
      priceChangePct: { m5: 2, m15: 4, m30: 6, h1: 10, h6: 40, h24: 120 },
    });
    const hotScore = scorePool(hot, undefined, NOW);
    const warmScore = scorePool(warm, undefined, NOW);
    assert.ok(hotScore.flags.includes("overheated"));
    assert.ok(!warmScore.flags.includes("overheated"));
    assert.ok(
      hotScore.momentum < warmScore.momentum,
      `overheated momentum ${hotScore.momentum} should be below warm ${warmScore.momentum}`,
    );
  });

  it("flags sell pressure only when both windows are sell-heavy", () => {
    const dumping = makePool({
      txns: {
        h1: { buys: 100, sells: 200, buyers: 60, sellers: 120, uniqueTraders: 150 },
        h24: { buys: 1000, sells: 1800, buyers: 500, sellers: 900, uniqueTraders: 800 },
      },
    });
    assert.ok(scorePool(dumping, undefined, NOW).flags.includes("sell-pressure"));

    const oneWindow = makePool({
      txns: {
        h1: { buys: 100, sells: 200, buyers: 60, sellers: 120, uniqueTraders: 150 },
        h24: { buys: 3000, sells: 2100, buyers: 1100, sellers: 800, uniqueTraders: 900 },
      },
    });
    assert.ok(!scorePool(oneWindow, undefined, NOW).flags.includes("sell-pressure"));
  });

  it("flags wash risk when few wallets drive huge volume", () => {
    const wash = makePool({
      volumeUsd: { m5: 50_000, h1: 400_000, h6: 2_000_000, h24: 5_000_000 },
      txns: {
        h1: { buys: 4000, sells: 3900, buyers: 40, sellers: 38, uniqueTraders: 60 },
        h24: { buys: 40_000, sells: 39_000, buyers: 90, sellers: 85, uniqueTraders: 120 },
      },
    });
    const s = scorePool(wash, undefined, NOW);
    assert.ok(s.flags.includes("wash-risk"));
    // Breadth is dragged down despite the raw trader count.
    const honest = scorePool(makePool(), undefined, NOW);
    assert.ok(s.breadth < honest.breadth);
  });

  it("rewards accelerating volume and punishes deceleration", () => {
    const accel = scorePool(makePool(), undefined, NOW);
    const decel = scorePool(
      makePool({ volumeUsd: { m5: 200, h1: 5_000, h6: 300_000, h24: 2_400_000 } }),
      undefined,
      NOW,
    );
    assert.ok(accel.volumeTrend > 60);
    assert.ok(decel.volumeTrend < 35);
    assert.ok(accel.total > decel.total);
  });

  it("uses OHLCV slope when candles are supplied", () => {
    const rising: Candle[] = Array.from({ length: 24 }, (_, i) => {
      const close = 0.04 * (1 + i * 0.02);
      return { ts: 1_796_000_000 + i * 3600, open: close, high: close, low: close, close, volumeUsd: 1000 };
    });
    const falling: Candle[] = rising.map((c, i) => ({
      ...c,
      close: 0.06 * (1 - i * 0.015),
      open: 0.06 * (1 - i * 0.015),
      high: 0.06 * (1 - i * 0.015),
      low: 0.06 * (1 - i * 0.015),
    }));
    const flat = makePool({
      priceChangePct: { m5: 0, m15: 0, m30: 0, h1: 0, h6: 0, h24: 0 },
    });
    const up = scorePool(flat, rising, NOW);
    const down = scorePool(flat, falling, NOW);
    assert.ok(up.momentum > down.momentum);
  });

  it("keeps every sub-score within 0..100 and is deterministic", () => {
    const pools = [
      makePool(),
      makePool({ reserveUsd: 0, volumeUsd: { m5: 0, h1: 0, h6: 0, h24: 0 } }),
      makePool({ reserveUsd: 50_000_000, priceChangePct: { m5: null, m15: null, m30: null, h1: null, h6: null, h24: null } }),
    ];
    for (const p of pools) {
      const a = scorePool(p, undefined, NOW);
      const b = scorePool(p, undefined, NOW);
      assert.deepEqual(a, b);
      for (const v of [a.total, a.liquidity, a.volumeTrend, a.momentum, a.age, a.breadth, a.balance]) {
        assert.ok(v >= 0 && v <= 100, `sub-score ${v} out of range`);
      }
    }
  });

  it("scores the real recorded CLAUDIA pool sanely", async () => {
    const load = (name: string) =>
      JSON.parse(readFileSync(new URL(`../../fixtures/${name}.json`, import.meta.url), "utf8")) as unknown;
    const client = createClient({
      mode: "recorded",
      fixtures: { trending_pools: load("trending_pools"), pool_ohlcv: load("pool_ohlcv") },
    });
    const [claudia] = await client.trendingPools();
    const candles = await client.poolOhlcv(claudia.poolAddress);
    const s = scorePool(claudia, candles, NOW);
    assert.ok(s.liquidity > 75, `liquidity ${s.liquidity}`);
    assert.ok(s.breadth > 80, `breadth ${s.breadth}`);
    assert.ok(!s.flags.includes("thin-liquidity"));
    assert.ok(!s.flags.includes("brand-new-pool"));
    assert.ok(s.total >= 50 && s.total <= 85, `total ${s.total}`);
  });
});
