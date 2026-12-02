/**
 * Decision rules: turn a ScoreBreakdown into an agent action.
 *
 *  - total >= 70 and no thin-liquidity / brand-new-pool flag -> PAPER_BUY,
 *    sized linearly from $100 (at 70) to $500 (at 100), rounded to $10.
 *  - 55..69 -> WATCH (a 70+ pool blocked only by a hard flag also lands
 *    here: interesting, but not buyable yet).
 *  - 40..54 -> RESEARCH.
 *  - < 40, or thin-liquidity combined with sell-pressure -> AVOID.
 *
 * Paper trading only: TailScout never places real orders.
 */

import type { Decision, PoolSnapshot, ScoreBreakdown } from "./types.js";

export function fmtUsd(v: number): string {
  if (!Number.isFinite(v)) return "$0";
  const abs = Math.abs(v);
  if (abs >= 1_000_000) return `$${(v / 1_000_000).toFixed(2)}M`;
  if (abs >= 1_000) return `$${(v / 1_000).toFixed(1)}K`;
  return `$${v.toFixed(0)}`;
}

function paperSizeUsd(total: number): number {
  const raw = 100 + (total - 70) * (400 / 30);
  return Math.min(500, Math.max(100, Math.round(raw / 10) * 10));
}

export function decide(pool: PoolSnapshot, score: ScoreBreakdown): Decision {
  const flags = new Set(score.flags);
  const hardBlock = flags.has("thin-liquidity") || flags.has("brand-new-pool");
  const toxicCombo = flags.has("thin-liquidity") && flags.has("sell-pressure");

  let action: Decision["action"];
  let sizeUsd = 0;
  if (toxicCombo || score.total < 40) {
    action = "AVOID";
  } else if (score.total >= 70 && !hardBlock) {
    action = "PAPER_BUY";
    sizeUsd = paperSizeUsd(score.total);
  } else if (score.total >= 55) {
    action = "WATCH";
  } else {
    action = "RESEARCH";
  }

  const rationale: string[] = [
    `Composite score ${score.total}/100 against ${fmtUsd(pool.reserveUsd)} of pool liquidity.`,
  ];

  if (action === "PAPER_BUY") {
    rationale.push(
      `Liquidity ${score.liquidity}/100 and breadth ${score.breadth}/100 clear the buy bar; paper size ${fmtUsd(sizeUsd)} scales with the score.`,
    );
  } else if (action === "WATCH") {
    rationale.push(
      hardBlock && score.total >= 70
        ? `Score clears 70 but ${[...flags].filter((f) => f === "thin-liquidity" || f === "brand-new-pool").join(" + ")} blocks a buy for now.`
        : `Close to actionable: volume trend ${score.volumeTrend}/100 and momentum ${score.momentum}/100 need one more confirming cycle.`,
    );
  } else if (action === "RESEARCH") {
    rationale.push(
      `Mixed signals — momentum ${score.momentum}/100, balance ${score.balance}/100; worth a deeper look before any paper position.`,
    );
  } else {
    rationale.push(
      toxicCombo
        ? `Thin liquidity (${fmtUsd(pool.reserveUsd)}) under active sell pressure — exit would be expensive and unreliable.`
        : `Weak across the board: liquidity ${score.liquidity}/100, breadth ${score.breadth}/100.`,
    );
  }

  if (score.flags.length > 0) {
    rationale.push(`Risk flags: ${score.flags.join(", ")}.`);
  } else {
    rationale.push("No risk flags triggered.");
  }

  return { action, sizeUsd, rationale };
}
