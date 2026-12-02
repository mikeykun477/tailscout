/**
 * TailScout agent cycle: discover → score → decide → brief → attest.
 * Pure orchestration over the engine modules; Solana attestation is
 * injected so cycles can run (and be tested) without a network.
 */
import type { AgentCycleResult, Brief, PoolSnapshot } from "./types.js";
import { scorePool } from "./scoring.js";
import { decide } from "./decision.js";
import { makeBrief } from "./briefs.js";

export interface CycleClient {
  trendingPools(): Promise<PoolSnapshot[]>;
  newPools(): Promise<PoolSnapshot[]>;
  poolOhlcv(poolAddress: string, timeframe?: string, limit?: number): Promise<import("./types.js").Candle[]>;
}

export interface CycleOptions {
  mode: "pro" | "public" | "recorded";
  /** how many top briefs to publish */
  briefLimit?: number;
  /** fetch OHLCV for the top-N candidates to refine momentum */
  ohlcvTopN?: number;
  now?: Date;
  attest?: (briefs: Brief[], ranAtIso: string) => Promise<{ txSignature: string; explorerUrl: string; memo: string } | null>;
}

export async function runCycle(client: CycleClient, opts: CycleOptions): Promise<AgentCycleResult> {
  const now = opts.now ?? new Date();
  const ranAt = now.toISOString();
  const briefLimit = opts.briefLimit ?? 8;
  const ohlcvTopN = opts.ohlcvTopN ?? 5;

  const [trending, fresh] = await Promise.all([client.trendingPools(), client.newPools()]);
  const byPool = new Map<string, PoolSnapshot>();
  for (const p of [...trending, ...fresh]) {
    if (!byPool.has(p.poolAddress)) byPool.set(p.poolAddress, p);
  }
  const discovered = [...byPool.values()];

  // First pass: score without OHLCV.
  const firstPass = discovered
    .map((pool) => ({ pool, score: scorePool(pool, undefined, now) }))
    .sort((a, b) => b.score.total - a.score.total);

  // Second pass: refine the leaders with OHLCV momentum.
  const refined: Array<{ pool: PoolSnapshot; score: ReturnType<typeof scorePool> }> = [];
  for (let i = 0; i < firstPass.length; i++) {
    const { pool, score } = firstPass[i];
    if (i < ohlcvTopN) {
      try {
        const candles = await client.poolOhlcv(pool.poolAddress, "hour", 24);
        refined.push({ pool, score: scorePool(pool, candles, now) });
        continue;
      } catch {
        // OHLCV unavailable (e.g. recorded mode for non-sample pools): keep first-pass score.
      }
    }
    refined.push({ pool, score });
  }
  refined.sort((a, b) => b.score.total - a.score.total);

  const briefs: Brief[] = refined
    .slice(0, briefLimit)
    .map(({ pool, score }) => makeBrief(pool, score, decide(pool, score), now));

  const watchlist = refined
    .filter(({ pool, score }) => {
      const d = decide(pool, score);
      return d.action === "WATCH" || d.action === "PAPER_BUY";
    })
    .map(({ pool, score }) => ({
      poolAddress: pool.poolAddress,
      symbol: pool.baseSymbol,
      score: score.total,
      action: decide(pool, score).action,
    }));

  const paperPortfolio = briefs
    .filter((b) => b.decision.action === "PAPER_BUY")
    .map((b) => ({
      poolAddress: b.poolAddress,
      symbol: b.symbol,
      entryPriceUsd: b.metrics.priceUsd,
      sizeUsd: b.decision.sizeUsd,
      openedAt: ranAt,
    }));

  const attestation = opts.attest ? await opts.attest(briefs, ranAt) : null;

  return {
    ranAt,
    mode: opts.mode,
    discovered: discovered.length,
    briefs,
    watchlist,
    paperPortfolio,
    attestation,
  };
}
