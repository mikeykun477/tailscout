import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { decide } from "../src/decision.js";
import type { PoolSnapshot, RiskFlag, ScoreBreakdown } from "../src/types.js";

const pool: PoolSnapshot = {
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

function score(total: number, flags: RiskFlag[] = []): ScoreBreakdown {
  return { total, liquidity: 80, volumeTrend: 65, momentum: 60, age: 80, breadth: 75, balance: 62, flags };
}

describe("decide", () => {
  it("PAPER_BUY at 70 with $100, scaling to $500 at 100", () => {
    assert.deepEqual(
      { action: decide(pool, score(70)).action, sizeUsd: decide(pool, score(70)).sizeUsd },
      { action: "PAPER_BUY", sizeUsd: 100 },
    );
    assert.equal(decide(pool, score(85)).sizeUsd, 300);
    assert.equal(decide(pool, score(100)).sizeUsd, 500);
    assert.equal(decide(pool, score(75)).sizeUsd, 170); // rounded to $10
  });

  it("WATCH for 55..69, RESEARCH for 40..54, AVOID below 40", () => {
    assert.equal(decide(pool, score(69)).action, "WATCH");
    assert.equal(decide(pool, score(55)).action, "WATCH");
    assert.equal(decide(pool, score(54)).action, "RESEARCH");
    assert.equal(decide(pool, score(40)).action, "RESEARCH");
    assert.equal(decide(pool, score(39)).action, "AVOID");
    assert.equal(decide(pool, score(55)).sizeUsd, 0);
  });

  it("blocks PAPER_BUY when thin-liquidity or brand-new-pool is flagged", () => {
    const thin = decide(pool, score(78, ["thin-liquidity"]));
    assert.notEqual(thin.action, "PAPER_BUY");
    assert.equal(thin.action, "WATCH");
    assert.equal(thin.sizeUsd, 0);

    const fresh = decide(pool, score(92, ["brand-new-pool"]));
    assert.notEqual(fresh.action, "PAPER_BUY");
  });

  it("AVOIDs thin liquidity under sell pressure at any score", () => {
    const d = decide(pool, score(62, ["thin-liquidity", "sell-pressure"]));
    assert.equal(d.action, "AVOID");
    assert.equal(d.sizeUsd, 0);
  });

  it("allows PAPER_BUY with non-blocking flags", () => {
    const d = decide(pool, score(74, ["fdv-inflated"]));
    assert.equal(d.action, "PAPER_BUY");
    assert.ok(d.sizeUsd > 0);
  });

  it("writes a 2-4 line rationale citing real numbers", () => {
    const d = decide(pool, score(85));
    assert.ok(d.rationale.length >= 2 && d.rationale.length <= 4);
    const joined = d.rationale.join(" ");
    assert.ok(joined.includes("85/100"));
    assert.ok(joined.includes("$400.0K")); // real reserve figure
    assert.ok(joined.includes("$300")); // paper size

    const flagged = decide(pool, score(30, ["thin-liquidity", "low-breadth"]));
    assert.ok(flagged.rationale.join(" ").includes("thin-liquidity"));
  });
});
