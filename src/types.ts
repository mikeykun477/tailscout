/**
 * TailScout shared types.
 *
 * Data shapes mirror the CoinGecko Onchain (GeckoTerminal) API:
 *   GET /onchain/networks/solana/trending_pools
 *   GET /onchain/networks/solana/new_pools
 *   GET /onchain/networks/solana/tokens/{address}
 *   GET /onchain/networks/solana/tokens/{address}/pools
 *   GET /onchain/networks/solana/pools/{pool}/ohlcv/{timeframe}
 *   GET /onchain/simple/networks/solana/token_price/{addresses}
 * Pro base: https://pro-api.coingecko.com/api/v3  (header x-cg-pro-api-key)
 */

export interface TxnWindow {
  buys: number;
  sells: number;
  buyers: number;
  sellers: number;
  uniqueTraders: number;
}

export interface PoolSnapshot {
  poolAddress: string;
  /** e.g. "CLAUDIA / SOL" */
  name: string;
  baseTokenAddress: string;
  baseSymbol: string;
  baseName: string;
  quoteSymbol: string;
  dexId: string;
  /** ISO timestamp */
  createdAt: string;
  priceUsd: number;
  fdvUsd: number | null;
  marketCapUsd: number | null;
  reserveUsd: number;
  priceChangePct: {
    m5: number | null;
    m15: number | null;
    m30: number | null;
    h1: number | null;
    h6: number | null;
    h24: number | null;
  };
  volumeUsd: { m5: number; h1: number; h6: number; h24: number };
  txns: { h1: TxnWindow; h24: TxnWindow };
  /** Where the pool was discovered. */
  source: "trending" | "new" | "token";
}

export interface TokenInfo {
  address: string;
  name: string;
  symbol: string;
  decimals: number | null;
  coingeckoCoinId: string | null;
  totalSupply: number | null;
  priceUsd: number | null;
  fdvUsd: number | null;
  marketCapUsd: number | null;
  totalReserveUsd: number | null;
  volume24hUsd: number | null;
}

export interface Candle {
  /** unix seconds */
  ts: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volumeUsd: number;
}

export type RiskFlag =
  | "thin-liquidity"
  | "sell-pressure"
  | "overheated"
  | "brand-new-pool"
  | "wash-risk"
  | "fdv-inflated"
  | "low-breadth";

export interface ScoreBreakdown {
  /** 0..100 composite */
  total: number;
  liquidity: number;
  volumeTrend: number;
  momentum: number;
  age: number;
  breadth: number;
  balance: number;
  flags: RiskFlag[];
}

export type AgentAction = "PAPER_BUY" | "WATCH" | "RESEARCH" | "AVOID";

export interface Decision {
  action: AgentAction;
  /** paper position size in USD (0 unless PAPER_BUY) */
  sizeUsd: number;
  rationale: string[];
}

export interface Brief {
  poolAddress: string;
  baseTokenAddress: string;
  symbol: string;
  title: string;
  summary: string;
  bullets: string[];
  score: ScoreBreakdown;
  decision: Decision;
  metrics: {
    priceUsd: number;
    reserveUsd: number;
    fdvUsd: number | null;
    volume24hUsd: number;
    volume1hUsd: number;
    priceChange24hPct: number | null;
    priceChange1hPct: number | null;
    poolAgeHours: number;
    uniqueTraders24h: number;
  };
}

export interface AgentCycleResult {
  ranAt: string;
  mode: "pro" | "public" | "recorded";
  discovered: number;
  briefs: Brief[];
  watchlist: Array<{ poolAddress: string; symbol: string; score: number; action: AgentAction }>;
  paperPortfolio: Array<{
    poolAddress: string;
    symbol: string;
    entryPriceUsd: number;
    sizeUsd: number;
    openedAt: string;
  }>;
  attestation: { txSignature: string; explorerUrl: string; memo: string } | null;
}
