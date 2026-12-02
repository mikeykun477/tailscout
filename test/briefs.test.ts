import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import { makeBrief } from "../src/briefs.js";
import { createClient } from "../src/client.js";
import { decide } from "../src/decision.js";
import { scorePool } from "../src/scoring.js";
import type { PoolSnapshot } from "../src/types.js";

const NOW = new Date("2026-12-02T12:00:00Z");

const healthy: PoolSnapshot = {
  poolAddress: "Pool111111111111111111111111111111111111111",
  name: "HEALTHY / SOL",
  baseTokenAddress: "Base111111111111111111111111111111111111111",
  baseSymbol: "HEALTHY",
  baseName: "Healthy",
  quoteSymbol: "SOL",
  dexId: "raydium",
  createdAt: "2026-12-01T06:00:00Z",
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
};

describe("makeBrief", () => {
  it("builds a PAPER_BUY brief with symbol, score and size in the title", () => {
    const score = scorePool(healthy, undefined, NOW);
    const decision = decide(healthy, score);
    assert.equal(decision.action, "PAPER_BUY");

    const brief = makeBrief(healthy, score, decision, NOW);
    assert.equal(brief.symbol, "HEALTHY");
    assert.ok(brief.title.startsWith("HEALTHY — score "));
    assert.ok(brief.title.includes(`${score.total}/100`));
    assert.ok(brief.title.includes("PAPER_BUY $"));
    assert.ok(brief.summary.includes("HEALTHY / SOL"));
    assert.ok(brief.summary.includes(`${score.total}/100`));
  });

  it("includes 4-6 bullets carrying real formatted metrics", () => {
    const score = scorePool(healthy, undefined, NOW);
    const brief = makeBrief(healthy, score, decide(healthy, score), NOW);
    assert.ok(brief.bullets.length >= 4 && brief.bullets.length <= 6);
    const joined = brief.bullets.join("\n");
    assert.ok(joined.includes("$400.0K")); // reserve
    assert.ok(joined.includes("$2.00M")); // FDV
    assert.ok(joined.includes("+35.0%")); // 24h change
    assert.ok(joined.includes("900 unique traders"));
    assert.ok(joined.includes("30.0 hours")); // pool age
  });

  it("fills metrics from the pool snapshot", () => {
    const score = scorePool(healthy, undefined, NOW);
    const brief = makeBrief(healthy, score, decide(healthy, score), NOW);
    assert.equal(brief.poolAddress, healthy.poolAddress);
    assert.equal(brief.baseTokenAddress, healthy.baseTokenAddress);
    assert.equal(brief.metrics.reserveUsd, 400_000);
    assert.equal(brief.metrics.priceUsd, 0.05);
    assert.equal(brief.metrics.volume24hUsd, 600_000);
    assert.equal(brief.metrics.priceChange24hPct, 35);
    assert.equal(brief.metrics.uniqueTraders24h, 900);
    assert.ok(Math.abs(brief.metrics.poolAgeHours - 30) < 0.01);
    assert.equal(brief.score, score);
    assert.equal(brief.decision.action, "PAPER_BUY");
  });

  it("briefs a real recorded pool end-to-end (client -> score -> decide -> brief)", async () => {
    const load = (name: string) =>
      JSON.parse(readFileSync(new URL(`../../fixtures/${name}.json`, import.meta.url), "utf8")) as unknown;
    const client = createClient({
      mode: "recorded",
      fixtures: { trending_pools: load("trending_pools"), pool_ohlcv: load("pool_ohlcv") },
    });
    const [claudia] = await client.trendingPools();
    const candles = await client.poolOhlcv(claudia.poolAddress);
    const score = scorePool(claudia, candles, NOW);
    const brief = makeBrief(claudia, score, decide(claudia, score), NOW);

    assert.equal(brief.symbol, "CLAUDIA");
    assert.ok(brief.title.includes("CLAUDIA"));
    assert.ok(brief.bullets.join("\n").includes("11,864 unique traders"));
    assert.ok(brief.bullets.join("\n").includes("+96.2%"));
    assert.ok(brief.metrics.poolAgeHours > 24 * 30); // created 2026-10-07
    assert.ok(brief.summary.length > 40);
  });

  it("surfaces risk flags in the brief for a thin new pool", () => {
    const thin: PoolSnapshot = {
      ...healthy,
      baseSymbol: "RISKY",
      name: "RISKY / SOL",
      createdAt: "2026-12-02T11:45:00Z",
      reserveUsd: 900,
      fdvUsd: null,
      volumeUsd: { m5: 5, h1: 5, h6: 5, h24: 5 },
      txns: {
        h1: { buys: 2, sells: 1, buyers: 2, sellers: 1, uniqueTraders: 3 },
        h24: { buys: 2, sells: 1, buyers: 2, sellers: 1, uniqueTraders: 3 },
      },
    };
    const score = scorePool(thin, undefined, NOW);
    const brief = makeBrief(thin, score, decide(thin, score), NOW);
    assert.equal(brief.decision.action, "AVOID");
    assert.ok(brief.title.includes("AVOID"));
    assert.ok(brief.bullets.join("\n").includes("thin-liquidity"));
    assert.ok(brief.summary.includes("brand-new-pool"));
  });
});
