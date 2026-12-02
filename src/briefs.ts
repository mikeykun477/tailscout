/**
 * Brief generation: a short, human-readable English research note per pool,
 * built entirely from the pool's real metrics and its score breakdown.
 */

import { fmtUsd } from "./decision.js";
import { poolAgeHours } from "./scoring.js";
import type { Brief, Decision, PoolSnapshot, ScoreBreakdown } from "./types.js";

export function fmtPct(v: number | null): string {
  if (v === null || !Number.isFinite(v)) return "n/a";
  const sign = v > 0 ? "+" : "";
  return `${sign}${v.toFixed(1)}%`;
}

export function fmtPrice(v: number): string {
  if (!Number.isFinite(v) || v <= 0) return "$0";
  if (v >= 1) return `$${v.toFixed(2)}`;
  if (v >= 0.01) return `$${v.toFixed(4)}`;
  return `$${v.toPrecision(3)}`;
}

function fmtAge(hours: number): string {
  if (hours < 1) return `${Math.max(1, Math.round(hours * 60))} minutes`;
  if (hours < 48) return `${hours.toFixed(1)} hours`;
  return `${(hours / 24).toFixed(1)} days`;
}

function fmtInt(v: number): string {
  return Math.round(v).toLocaleString("en-US");
}

const SUBSCORE_LABELS: Array<[keyof ScoreBreakdown, string]> = [
  ["liquidity", "liquidity"],
  ["volumeTrend", "volume trend"],
  ["momentum", "momentum"],
  ["breadth", "trader breadth"],
  ["balance", "buy/sell balance"],
  ["age", "pool maturity"],
];

export function makeBrief(
  pool: PoolSnapshot,
  score: ScoreBreakdown,
  decision: Decision,
  now: Date = new Date(),
): Brief {
  const ageHours = poolAgeHours(pool, now) ?? 0;
  const symbol = pool.baseSymbol;

  const title =
    decision.action === "PAPER_BUY"
      ? `${symbol} — score ${score.total}/100 · PAPER_BUY ${fmtUsd(decision.sizeUsd)}`
      : `${symbol} — score ${score.total}/100 · ${decision.action}`;

  const ranked = SUBSCORE_LABELS.map(([k, label]) => ({
    label,
    value: score[k] as number,
  })).sort((a, b) => b.value - a.value);
  const strength = ranked[0];
  const concern = ranked[ranked.length - 1];

  const flagClause =
    score.flags.length > 0
      ? ` Risk flags: ${score.flags.join(", ")}.`
      : " No risk flags triggered.";
  const summary =
    `${pool.name} scores ${score.total}/100 and is rated ${decision.action}: ` +
    `strongest on ${strength.label} (${strength.value}/100), weakest on ${concern.label} (${concern.value}/100), ` +
    `with ${fmtUsd(pool.reserveUsd)} of liquidity and a ${fmtPct(pool.priceChangePct.h24)} 24h move.` +
    flagClause;

  const fdvClause =
    pool.fdvUsd !== null && pool.fdvUsd > 0
      ? ` against ${fmtUsd(pool.fdvUsd)} FDV (${((pool.reserveUsd / pool.fdvUsd) * 100).toFixed(1)}% backed)`
      : "";
  const runRate24 = pool.volumeUsd.h24 / 24;
  const trendWord =
    pool.volumeUsd.h1 > runRate24 * 1.15
      ? "accelerating"
      : pool.volumeUsd.h1 < runRate24 * 0.85
        ? "decelerating"
        : "holding steady";
  const traders24 = pool.txns.h24.buyers + pool.txns.h24.sellers;
  const buyerShare =
    traders24 > 0 ? `${Math.round((pool.txns.h24.buyers / traders24) * 100)}%` : "n/a";

  const bullets: string[] = [
    `Liquidity: ${fmtUsd(pool.reserveUsd)} reserve${fdvClause} — liquidity score ${score.liquidity}/100.`,
    `Volume trend: ${fmtUsd(pool.volumeUsd.h1)} in the last hour vs a ${fmtUsd(runRate24)}/h 24h run-rate (${fmtUsd(pool.volumeUsd.h24)} total) — ${trendWord}, score ${score.volumeTrend}/100.`,
    `Momentum: ${fmtPct(pool.priceChangePct.h1)} (1h), ${fmtPct(pool.priceChangePct.h6)} (6h), ${fmtPct(pool.priceChangePct.h24)} (24h) at ${fmtPrice(pool.priceUsd)} — momentum score ${score.momentum}/100.`,
    `Pool age: ${fmtAge(ageHours)} old on ${pool.dexId || "unknown DEX"} — maturity score ${score.age}/100.`,
    `Breadth & balance: ${fmtInt(pool.txns.h24.uniqueTraders)} unique traders in 24h, buyers are ${buyerShare} of trader flow — breadth ${score.breadth}/100, balance ${score.balance}/100.`,
    score.flags.length > 0
      ? `Risk flags: ${score.flags.join(", ")} — factor these into position sizing.`
      : `Risk flags: none triggered.`,
  ];

  return {
    poolAddress: pool.poolAddress,
    baseTokenAddress: pool.baseTokenAddress,
    symbol,
    title,
    summary,
    bullets,
    score,
    decision,
    metrics: {
      priceUsd: pool.priceUsd,
      reserveUsd: pool.reserveUsd,
      fdvUsd: pool.fdvUsd,
      volume24hUsd: pool.volumeUsd.h24,
      volume1hUsd: pool.volumeUsd.h1,
      priceChange24hPct: pool.priceChangePct.h24,
      priceChange1hPct: pool.priceChangePct.h1,
      poolAgeHours: ageHours,
      uniqueTraders24h: pool.txns.h24.uniqueTraders,
    },
  };
}
