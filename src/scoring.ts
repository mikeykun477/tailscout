/**
 * Pool scoring: six deterministic 0..100 sub-scores plus risk flags.
 *
 * Composite weights: liquidity .25, volumeTrend .20, momentum .20,
 * breadth .15, balance .10, age .10.
 *
 * Design notes:
 *  - Liquidity and breadth are log-scaled: long-tail pools span orders of
 *    magnitude, so linear scales would saturate or vanish.
 *  - Momentum uses diminishing returns (signed log) so a +30% day counts
 *    for much more than the difference between +300% and +400%, and
 *    extreme moves are actively penalized as overheated.
 *  - Volume trend compares hourly run-rates (h1 vs h6/6 vs h24/24):
 *    acceleration scores up, deceleration scores down.
 *  - Everything is a pure function of the inputs (no randomness, no I/O);
 *    `now` is injectable for reproducible tests.
 */

import type { Candle, PoolSnapshot, RiskFlag, ScoreBreakdown } from "./types.js";

function clamp(v: number, lo = 0, hi = 100): number {
  return Math.min(hi, Math.max(lo, v));
}

function round1(v: number): number {
  return Math.round(v * 10) / 10;
}

/** Age of the pool in hours; null when the timestamp is unparseable. */
export function poolAgeHours(pool: PoolSnapshot, now: Date): number | null {
  const t = Date.parse(pool.createdAt);
  if (!Number.isFinite(t)) return null;
  return Math.max(0, (now.getTime() - t) / 3_600_000);
}

/* ------------------------------------------------------------------ */
/* Sub-scores                                                          */
/* ------------------------------------------------------------------ */

function liquidityScore(pool: PoolSnapshot): number {
  const reserve = pool.reserveUsd;
  if (!(reserve > 0)) return 0;
  // log10 scale calibrated: $1k -> ~10, $10k -> ~38, $100k -> ~65, $1M -> ~93
  let score = 27.5 * Math.log10(reserve) - 72.5;
  // Bonus/penalty for how much real liquidity backs the FDV.
  if (pool.fdvUsd !== null && pool.fdvUsd > 0) {
    const backing = reserve / pool.fdvUsd;
    if (backing >= 0.2) score += 8;
    else if (backing >= 0.1) score += 5;
    else if (backing >= 0.05) score += 2;
    else if (backing < 0.01) score -= 6;
  }
  return clamp(score);
}

function volumeTrendScore(pool: PoolSnapshot): number {
  const { h1, h6, h24 } = pool.volumeUsd;
  if (!(h24 > 0)) return 15; // no trading at all in 24h
  if (!(h1 > 0)) return 8; // traded earlier, dead now
  const r1 = h1;
  const r6 = h6 / 6;
  const r24 = h24 / 24;
  const vsDay = r24 > 0 ? Math.log2(r1 / r24) : 1;
  const vsSix = r6 > 0 ? Math.log2(r1 / r6) : vsDay;
  const trend = 0.6 * vsDay + 0.4 * vsSix;
  let score = clamp(50 + 22 * trend);
  // Tiny absolute volume makes run-rate ratios meaningless noise.
  if (h24 < 1_000) score = Math.min(score, 45);
  else if (h24 < 10_000) score = Math.min(score, 60);
  return score;
}

/** Signed-log transform of a % change: diminishing returns both ways. */
function pctComponent(pct: number): number {
  const mag = Math.log1p(Math.abs(pct) / 50);
  return clamp(50 + 30 * (pct >= 0 ? mag : -mag));
}

function ohlcvSlopeScore(candles: Candle[]): number | null {
  if (candles.length < 3) return null;
  const sorted = [...candles].sort((a, b) => a.ts - b.ts);
  const n = sorted.length;
  const meanX = (n - 1) / 2;
  const meanY = sorted.reduce((s, c) => s + c.close, 0) / n;
  if (!(meanY > 0)) return null;
  let num = 0;
  let den = 0;
  sorted.forEach((c, i) => {
    num += (i - meanX) * (c.close - meanY);
    den += (i - meanX) ** 2;
  });
  if (den === 0) return null;
  const relPerCandle = num / den / meanY; // fractional drift per candle
  return clamp(50 + relPerCandle * 800);
}

function momentumScore(pool: PoolSnapshot, ohlcv?: Candle[]): number {
  const parts: Array<{ pct: number; w: number }> = [];
  if (pool.priceChangePct.h1 !== null) parts.push({ pct: pool.priceChangePct.h1, w: 0.4 });
  if (pool.priceChangePct.h6 !== null) parts.push({ pct: pool.priceChangePct.h6, w: 0.3 });
  if (pool.priceChangePct.h24 !== null) parts.push({ pct: pool.priceChangePct.h24, w: 0.3 });

  let score: number;
  if (parts.length === 0) {
    score = 50;
  } else {
    const wSum = parts.reduce((s, p) => s + p.w, 0);
    score = parts.reduce((s, p) => s + pctComponent(p.pct) * (p.w / wSum), 0);
  }

  const slope = ohlcv ? ohlcvSlopeScore(ohlcv) : null;
  if (slope !== null) score = 0.7 * score + 0.3 * slope;

  // Overheated moves are punished, not rewarded: parabolic days on
  // long-tail pools usually mean the easy money already left.
  const h24 = pool.priceChangePct.h24 ?? 0;
  const h1 = pool.priceChangePct.h1 ?? 0;
  if (h24 > 300) score -= Math.min(35, 15 + (h24 - 300) / 20);
  if (h1 > 80) score -= 10;
  return clamp(score, 2, 100);
}

const AGE_BREAKPOINTS: Array<[hours: number, score: number]> = [
  [0.05, 5],
  [0.5, 12],
  [1, 20],
  [3, 40],
  [6, 62],
  [12, 80],
  [48, 85],
  [72, 80],
  [168, 72],
  [720, 62],
  [2160, 60],
];

function ageScore(pool: PoolSnapshot, now: Date): number {
  const hours = poolAgeHours(pool, now);
  if (hours === null) return 50;
  const x = Math.log10(Math.max(hours, 0.01));
  const pts = AGE_BREAKPOINTS.map(([h, s]) => [Math.log10(h), s] as const);
  if (x <= pts[0][0]) return pts[0][1];
  for (let i = 1; i < pts.length; i++) {
    if (x <= pts[i][0]) {
      const [x0, s0] = pts[i - 1];
      const [x1, s1] = pts[i];
      return s0 + ((s1 - s0) * (x - x0)) / (x1 - x0);
    }
  }
  return pts[pts.length - 1][1];
}

function breadthScore(pool: PoolSnapshot): number {
  const t = pool.txns.h24;
  const totalTxns = t.buys + t.sells;
  if (totalTxns === 0 && t.uniqueTraders === 0) return 5;
  // Log scale: 25 traders -> ~29, 100 -> ~48, 500 -> ~70, 2000 -> ~90.
  let score = 32 * Math.log10(t.uniqueTraders + 1) - 16;
  if (totalTxns > 0) {
    const ratio = t.uniqueTraders / totalTxns;
    // Few unique wallets behind many trades smells like wash trading.
    if (ratio < 0.15) score -= (0.15 - ratio) * 160; // up to -24
    else if (ratio >= 0.3) score += 5;
  }
  return clamp(score);
}

function shareScore(share: number): number {
  return clamp(50 + (share - 0.5) * 140);
}

function balanceScore(pool: PoolSnapshot): number {
  const windows = [pool.txns.h1, pool.txns.h24];
  let buyerShareSum = 0;
  let buyerWeight = 0;
  let buyShareSum = 0;
  let buyWeight = 0;
  windows.forEach((t, i) => {
    const w = i === 0 ? 0.5 : 0.5;
    const traders = t.buyers + t.sellers;
    if (traders > 0) {
      buyerShareSum += (t.buyers / traders) * w;
      buyerWeight += w;
    }
    const txns = t.buys + t.sells;
    if (txns > 0) {
      buyShareSum += (t.buys / txns) * w;
      buyWeight += w;
    }
  });
  if (buyerWeight === 0 && buyWeight === 0) return 40;

  const buyerPart = buyerWeight > 0 ? shareScore(buyerShareSum / buyerWeight) : 50;
  const buyPart = buyWeight > 0 ? shareScore(buyShareSum / buyWeight) : 50;
  let score = 0.55 * buyerPart + 0.45 * buyPart;

  // A handful of trades proves nothing; pull thin samples toward neutral.
  const sample = pool.txns.h24.buys + pool.txns.h24.sells;
  const confidence = Math.min(1, sample / 50);
  score = 50 + (score - 50) * confidence;
  return clamp(score);
}

/* ------------------------------------------------------------------ */
/* Risk flags                                                          */
/* ------------------------------------------------------------------ */

function computeFlags(pool: PoolSnapshot, now: Date): RiskFlag[] {
  const flags: RiskFlag[] = [];
  const h1 = pool.txns.h1;
  const h24 = pool.txns.h24;

  if (pool.reserveUsd < 5_000) flags.push("thin-liquidity");

  const sellHeavy = (t: typeof h1) =>
    t.buys + t.sells > 0 && t.sells > t.buys * 1.3;
  if (sellHeavy(h1) && sellHeavy(h24)) flags.push("sell-pressure");

  if ((pool.priceChangePct.h24 ?? 0) > 300 || (pool.priceChangePct.h1 ?? 0) > 80) {
    flags.push("overheated");
  }

  const age = poolAgeHours(pool, now);
  if (age !== null && age < 1) flags.push("brand-new-pool");

  const totalTxns = h24.buys + h24.sells;
  if (
    totalTxns > 0 &&
    h24.uniqueTraders / totalTxns < 0.15 &&
    pool.volumeUsd.h24 >= 50_000
  ) {
    flags.push("wash-risk");
  }

  if (
    pool.fdvUsd !== null &&
    pool.reserveUsd > 0 &&
    pool.fdvUsd > 20 * pool.reserveUsd
  ) {
    flags.push("fdv-inflated");
  }

  if (h24.uniqueTraders < 25) flags.push("low-breadth");

  return flags;
}

/* ------------------------------------------------------------------ */
/* Public API                                                          */
/* ------------------------------------------------------------------ */

export function scorePool(
  pool: PoolSnapshot,
  ohlcv?: Candle[],
  now: Date = new Date(),
): ScoreBreakdown {
  const liquidity = liquidityScore(pool);
  const volumeTrend = volumeTrendScore(pool);
  const momentum = momentumScore(pool, ohlcv);
  const age = ageScore(pool, now);
  const breadth = breadthScore(pool);
  const balance = balanceScore(pool);

  const total =
    liquidity * 0.25 +
    volumeTrend * 0.2 +
    momentum * 0.2 +
    breadth * 0.15 +
    balance * 0.1 +
    age * 0.1;

  return {
    total: Math.round(clamp(total)),
    liquidity: round1(liquidity),
    volumeTrend: round1(volumeTrend),
    momentum: round1(momentum),
    age: round1(age),
    breadth: round1(breadth),
    balance: round1(balance),
    flags: computeFlags(pool, now),
  };
}
