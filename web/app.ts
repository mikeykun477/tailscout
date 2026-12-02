/**
 * TailScout web demo.
 *
 * Runs the full agent cycle in the browser against the shared engine:
 *   createClient -> trendingPools()/newPools() -> scorePool -> decide -> makeBrief
 *
 * Data modes:
 *   Live     — createClient({ mode: "public" }) against GeckoTerminal's keyless API.
 *   Recorded — createClient({ mode: "recorded", fixtures }) with the bundled
 *              fixture JSON imported below (esbuild inlines JSON imports).
 *
 * All API-derived strings are rendered with textContent / DOM APIs only,
 * never innerHTML, so token names cannot inject markup.
 */

import { createClient } from "../src/client.js";
import { scorePool } from "../src/scoring.js";
import { decide } from "../src/decision.js";
import { makeBrief } from "../src/briefs.js";
import type {
  AgentAction,
  AgentCycleResult,
  Brief,
  Candle,
  Decision,
  PoolSnapshot,
  RiskFlag,
  ScoreBreakdown,
} from "../src/types.js";

import trendingPoolsFixture from "../fixtures/trending_pools.json";
import newPoolsFixture from "../fixtures/new_pools.json";
import tokenInfoFixture from "../fixtures/token_info.json";
import tokenPoolsFixture from "../fixtures/token_pools.json";
import poolOhlcvFixture from "../fixtures/pool_ohlcv.json";
import tokenPriceFixture from "../fixtures/token_price.json";

/* ------------------------------------------------------------------ */
/* Engine contract (mirrors src/types.ts + the agreed client surface)  */
/* ------------------------------------------------------------------ */

interface TailScoutClient {
  trendingPools(): Promise<PoolSnapshot[]>;
  newPools(): Promise<PoolSnapshot[]>;
  tokenInfo(address: string): Promise<unknown>;
  tokenPools(address: string): Promise<PoolSnapshot[]>;
  poolOhlcv(poolAddress: string, timeframe?: string): Promise<Candle[]>;
  tokenPrices(addresses: string[]): Promise<Record<string, number>>;
}

interface CreateClientOptions {
  mode: "public" | "pro" | "recorded";
  apiKey?: string;
  fixtures?: Record<string, unknown>;
}

const makeClient = createClient as unknown as (opts: CreateClientOptions) => TailScoutClient;

/**
 * Fixture bundle handed to the recorded client. Both camelCase and
 * snake_case keys are provided so the engine finds its payloads under
 * either naming convention.
 */
const FIXTURES: Record<string, unknown> = {
  trendingPools: trendingPoolsFixture,
  newPools: newPoolsFixture,
  tokenInfo: tokenInfoFixture,
  tokenPools: tokenPoolsFixture,
  poolOhlcv: poolOhlcvFixture,
  tokenPrice: tokenPriceFixture,
  trending_pools: trendingPoolsFixture,
  new_pools: newPoolsFixture,
  token_info: tokenInfoFixture,
  token_pools: tokenPoolsFixture,
  pool_ohlcv: poolOhlcvFixture,
  token_price: tokenPriceFixture,
};

/* ------------------------------------------------------------------ */
/* State                                                               */
/* ------------------------------------------------------------------ */

type DataMode = "live" | "recorded";
type SortKey = "score" | "price" | "reserve" | "volume" | "change";

interface ScoredPool {
  pool: PoolSnapshot;
  score: ScoreBreakdown;
  decision: Decision;
}

interface PaperPosition {
  poolAddress: string;
  baseTokenAddress: string;
  symbol: string;
  entryPriceUsd: number;
  sizeUsd: number;
  openedAt: string;
  currentPriceUsd: number;
}

interface JournalEntry {
  at: Date;
  kind: "cycle" | "decision" | "info" | "error";
  text: string;
}

const state = {
  mode: "live" as DataMode,
  running: false,
  scored: [] as ScoredPool[],
  briefs: new Map<string, Brief>(),
  selectedPool: null as string | null,
  positions: new Map<string, PaperPosition>(),
  journal: [] as JournalEntry[],
  candlesCache: new Map<string, Candle[]>(),
  currentCandles: null as Candle[] | null,
  recordedSamplePool: null as string | null,
  lastCycleAt: null as Date | null,
  attestation: null as AgentCycleResult["attestation"],
  lastRun: null as AgentCycleResult | null,
  sort: { key: "score" as SortKey, dir: -1 as 1 | -1 },
};

const MAX_JOURNAL = 60;
const BRIEF_COUNT = 8;
const DEFAULT_PAPER_SIZE_USD = 100;

/* ------------------------------------------------------------------ */
/* DOM helpers                                                         */
/* ------------------------------------------------------------------ */

function el<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Missing element #${id}`);
  return node as T;
}

function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function clear(node: HTMLElement): void {
  node.replaceChildren();
}

/* ------------------------------------------------------------------ */
/* Formatting                                                          */
/* ------------------------------------------------------------------ */

const usdCompact = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  notation: "compact",
  maximumFractionDigits: 2,
});

function fmtUsd(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return "—";
  return usdCompact.format(value);
}

function fmtPrice(value: number): string {
  if (!Number.isFinite(value)) return "—";
  if (value >= 1) {
    return `$${value.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 4 })}`;
  }
  if (value >= 0.01) return `$${value.toFixed(4)}`;
  if (value >= 0.0001) return `$${value.toFixed(6)}`;
  if (value > 0) return `$${value.toPrecision(3)}`;
  return "$0";
}

function fmtPct(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return "—";
  return `${value > 0 ? "+" : ""}${value.toFixed(2)}%`;
}

function pctClass(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value) || value === 0) return "flat";
  return value > 0 ? "pos" : "neg";
}

function fmtCount(value: number): string {
  return Math.round(value).toLocaleString("en-US");
}

function fmtAgeHours(hours: number): string {
  if (!Number.isFinite(hours) || hours < 0) return "—";
  if (hours < 1) return `${Math.max(1, Math.round(hours * 60))}m`;
  if (hours < 48) return `${hours.toFixed(1)}h`;
  return `${(hours / 24).toFixed(1)}d`;
}

function fmtClock(date: Date): string {
  return date.toLocaleTimeString("en-GB", { hour12: false });
}

function fmtDateTime(date: Date): string {
  return `${date.toLocaleDateString("en-GB", { day: "2-digit", month: "short" })} ${fmtClock(date)}`;
}

function shortAddr(address: string): string {
  if (address.length <= 12) return address;
  return `${address.slice(0, 6)}…${address.slice(-6)}`;
}

/* ------------------------------------------------------------------ */
/* Badges & labels                                                     */
/* ------------------------------------------------------------------ */

function scoreClass(total: number): string {
  if (total >= 70) return "score-high";
  if (total >= 55) return "score-mid";
  if (total >= 40) return "score-low";
  return "score-bad";
}

function scoreBadge(total: number): HTMLSpanElement {
  return h("span", `badge score-badge ${scoreClass(total)}`, String(Math.round(total)));
}

const ACTION_LABELS: Record<AgentAction, string> = {
  PAPER_BUY: "Paper buy",
  WATCH: "Watch",
  RESEARCH: "Research",
  AVOID: "Avoid",
};

function actionBadge(action: AgentAction): HTMLSpanElement {
  const cls = `badge action-badge action-${action.toLowerCase().replace("_", "-")}`;
  return h("span", cls, ACTION_LABELS[action]);
}

const FLAG_LABELS: Record<RiskFlag, string> = {
  "thin-liquidity": "Thin liquidity",
  "sell-pressure": "Sell pressure",
  overheated: "Overheated",
  "brand-new-pool": "Brand-new pool",
  "wash-risk": "Wash-trading risk",
  "fdv-inflated": "Inflated FDV",
  "low-breadth": "Low trader breadth",
};

const SUB_SCORES: Array<{ key: keyof ScoreBreakdown; label: string }> = [
  { key: "liquidity", label: "Liquidity" },
  { key: "volumeTrend", label: "Volume trend" },
  { key: "momentum", label: "Momentum" },
  { key: "age", label: "Pool age" },
  { key: "breadth", label: "Trader breadth" },
  { key: "balance", label: "Buy/sell balance" },
];

/* ------------------------------------------------------------------ */
/* Status, pipeline, journal                                           */
/* ------------------------------------------------------------------ */

const STAGES = ["discover", "score", "decide", "brief", "attest"] as const;

function setStage(stage: (typeof STAGES)[number] | null): void {
  const activeIdx = stage === null ? STAGES.length : STAGES.indexOf(stage);
  for (const [i, name] of STAGES.entries()) {
    const node = el(`stage-${name}`);
    node.classList.toggle("is-active", i === activeIdx);
    node.classList.toggle("is-done", i < activeIdx);
  }
}

function setAgentState(text: string, kind: "running" | "ok" | "error" | "idle"): void {
  el("status-state").textContent = text;
  const dot = el("status-dot");
  dot.classList.toggle("is-running", kind === "running");
  dot.classList.toggle("is-ok", kind === "ok");
  dot.classList.toggle("is-error", kind === "error");
}

function setModeLabel(): void {
  el("status-mode").textContent =
    state.mode === "live" ? "Live · GeckoTerminal public" : "Recorded · bundled fixtures";
  el("mode-live").classList.toggle("is-active", state.mode === "live");
  el("mode-recorded").classList.toggle("is-active", state.mode === "recorded");
  el("mode-live").setAttribute("aria-pressed", String(state.mode === "live"));
  el("mode-recorded").setAttribute("aria-pressed", String(state.mode === "recorded"));
}

function journal(kind: JournalEntry["kind"], text: string): void {
  state.journal.push({ at: new Date(), kind, text });
  if (state.journal.length > MAX_JOURNAL) {
    state.journal.splice(0, state.journal.length - MAX_JOURNAL);
  }
  renderJournal();
}

function renderJournal(): void {
  const list = el<HTMLOListElement>("journal-list");
  clear(list);
  el("journal-empty").hidden = state.journal.length > 0;
  for (const entry of [...state.journal].reverse()) {
    const li = h("li", `journal-entry is-${entry.kind}`);
    li.append(h("span", "journal-time", fmtClock(entry.at)));
    li.append(h("span", "journal-text", entry.text));
    list.append(li);
  }
}

/* ------------------------------------------------------------------ */
/* OHLCV fetching & chart                                              */
/* ------------------------------------------------------------------ */

function normalizeCandles(raw: unknown): Candle[] {
  let list: unknown = raw;
  if (list && typeof list === "object" && !Array.isArray(list)) {
    const maybe = list as { candles?: unknown };
    if (Array.isArray(maybe.candles)) list = maybe.candles;
  }
  if (!Array.isArray(list)) return [];
  const candles = list.filter(
    (c): c is Candle =>
      !!c &&
      typeof c === "object" &&
      Number.isFinite((c as Candle).ts) &&
      Number.isFinite((c as Candle).close),
  );
  candles.sort((a, b) => a.ts - b.ts);
  return candles;
}

async function fetchOhlcv(
  client: TailScoutClient,
  poolAddress: string,
): Promise<Candle[] | null> {
  if (state.mode === "recorded" && poolAddress !== state.recordedSamplePool) {
    return null;
  }
  const cacheKey = `${state.mode}:${poolAddress}`;
  const cached = state.candlesCache.get(cacheKey);
  if (cached) return cached;
  try {
    const raw: unknown = await client.poolOhlcv(poolAddress);
    const candles = normalizeCandles(raw);
    if (candles.length === 0) return null;
    state.candlesCache.set(cacheKey, candles);
    return candles;
  } catch {
    return null;
  }
}

function fmtAxisPrice(value: number): string {
  if (value >= 1) return value.toFixed(2);
  if (value >= 0.01) return value.toFixed(4);
  if (value >= 0.0001) return value.toFixed(6);
  return value.toPrecision(2);
}

function fmtAxisTime(ts: number, spanSeconds: number): string {
  const d = new Date(ts * 1000);
  if (spanSeconds > 2 * 24 * 3600) {
    return d.toLocaleDateString("en-GB", { day: "2-digit", month: "short" });
  }
  return d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", hour12: false });
}

function drawChart(candles: Candle[]): void {
  const canvas = el<HTMLCanvasElement>("ohlcv-chart");
  const wrap = el("chart-wrap");
  const width = wrap.clientWidth;
  const height = 190;
  if (width === 0 || candles.length === 0) return;

  const dpr = window.devicePixelRatio || 1;
  canvas.width = Math.round(width * dpr);
  canvas.height = Math.round(height * dpr);
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, width, height);

  const padL = 6;
  const padR = 66;
  const padT = 10;
  const padB = 20;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;
  const volumeH = plotH * 0.16;
  const priceH = plotH - volumeH - 6;

  let min = Infinity;
  let max = -Infinity;
  let volMax = 0;
  for (const c of candles) {
    min = Math.min(min, c.low);
    max = Math.max(max, c.high);
    volMax = Math.max(volMax, c.volumeUsd);
  }
  if (!Number.isFinite(min) || !Number.isFinite(max) || max <= min) {
    const mid = candles[candles.length - 1].close;
    min = mid * 0.99;
    max = mid * 1.01;
  }
  const span = max - min;
  min -= span * 0.06;
  max += span * 0.06;

  const y = (price: number): number => padT + (1 - (price - min) / (max - min)) * priceH;
  const slot = plotW / candles.length;
  const bodyW = Math.max(1, Math.min(9, slot * 0.62));
  const x = (i: number): number => padL + slot * i + slot / 2;

  // Grid + price labels
  ctx.font = "10.5px ui-monospace, Consolas, monospace";
  ctx.textBaseline = "middle";
  for (let g = 0; g <= 4; g++) {
    const price = min + ((max - min) * g) / 4;
    const gy = y(price);
    ctx.strokeStyle = "rgba(147, 165, 187, 0.13)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(padL, gy);
    ctx.lineTo(padL + plotW, gy);
    ctx.stroke();
    ctx.fillStyle = "#5f7189";
    ctx.textAlign = "left";
    ctx.fillText(fmtAxisPrice(price), padL + plotW + 7, gy);
  }

  // Volume bars
  if (volMax > 0) {
    for (const [i, c] of candles.entries()) {
      const vh = (c.volumeUsd / volMax) * volumeH;
      ctx.fillStyle = c.close >= c.open ? "rgba(52, 211, 153, 0.32)" : "rgba(248, 113, 113, 0.32)";
      ctx.fillRect(x(i) - bodyW / 2, padT + priceH + 6 + (volumeH - vh), bodyW, vh);
    }
  }

  // Candles
  for (const [i, c] of candles.entries()) {
    const up = c.close >= c.open;
    const color = up ? "#34d399" : "#f87171";
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x(i), y(c.high));
    ctx.lineTo(x(i), y(c.low));
    ctx.stroke();
    const top = y(Math.max(c.open, c.close));
    const bottom = y(Math.min(c.open, c.close));
    ctx.fillRect(x(i) - bodyW / 2, top, bodyW, Math.max(1, bottom - top));
  }

  // Last price line
  const last = candles[candles.length - 1];
  const ly = y(last.close);
  ctx.strokeStyle = "rgba(45, 212, 191, 0.55)";
  ctx.setLineDash([4, 4]);
  ctx.beginPath();
  ctx.moveTo(padL, ly);
  ctx.lineTo(padL + plotW, ly);
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.fillStyle = "#2dd4bf";
  ctx.textAlign = "left";
  ctx.fillText(fmtAxisPrice(last.close), padL + plotW + 7, ly);

  // Time labels: first / middle / last
  const spanSeconds = last.ts - candles[0].ts;
  ctx.fillStyle = "#5f7189";
  const picks: Array<{ idx: number; align: CanvasTextAlign }> = [
    { idx: 0, align: "left" },
    { idx: Math.floor(candles.length / 2), align: "center" },
    { idx: candles.length - 1, align: "right" },
  ];
  for (const pick of picks) {
    ctx.textAlign = pick.align;
    ctx.fillText(fmtAxisTime(candles[pick.idx].ts, spanSeconds), x(pick.idx), height - 8);
  }

  const changePct = candles[0].open > 0 ? ((last.close / candles[0].open) - 1) * 100 : null;
  el("chart-note").textContent =
    `${candles.length} candles · last ${fmtPrice(last.close)}` +
    (changePct != null ? ` · ${fmtPct(changePct)} in window` : "");
}

function showChartMessage(message: string | null): void {
  const msg = el("chart-msg");
  if (message === null) {
    msg.hidden = true;
    msg.textContent = "";
  } else {
    msg.hidden = false;
    msg.textContent = message;
  }
}

/* ------------------------------------------------------------------ */
/* Rendering: discovery                                                */
/* ------------------------------------------------------------------ */

function sortedScored(): ScoredPool[] {
  const { key, dir } = state.sort;
  const valueOf = (sp: ScoredPool): number => {
    switch (key) {
      case "price": return sp.pool.priceUsd;
      case "reserve": return sp.pool.reserveUsd;
      case "volume": return sp.pool.volumeUsd.h24;
      case "change": return sp.pool.priceChangePct.h24 ?? -Infinity;
      default: return sp.score.total;
    }
  };
  return [...state.scored].sort((a, b) => (valueOf(a) - valueOf(b)) * dir);
}

function renderDiscovery(): void {
  const body = el<HTMLTableSectionElement>("discovery-body");
  clear(body);
  el("discovery-empty").hidden = state.scored.length > 0;

  for (const sp of sortedScored()) {
    const { pool, score, decision } = sp;
    const row = h("tr", "pool-row");
    row.tabIndex = 0;
    row.dataset.pool = pool.poolAddress;
    if (pool.poolAddress === state.selectedPool) row.classList.add("is-selected");
    row.setAttribute("aria-label", `Open brief for ${pool.baseSymbol}`);

    const symbolCell = h("td");
    const symbolLine = h("span", "pool-symbol", pool.baseSymbol);
    symbolCell.append(symbolLine);
    if (pool.source === "trending" || pool.source === "new") {
      const tag = h("span", `source-tag${pool.source === "new" ? " is-new" : ""}`, pool.source === "new" ? "New" : "Trending");
      symbolCell.append(tag);
    }
    symbolCell.append(h("span", "pool-pair", `${pool.name} · ${pool.dexId}`));
    row.append(symbolCell);

    row.append(h("td", "num", fmtPrice(pool.priceUsd)));
    row.append(h("td", "num", fmtUsd(pool.reserveUsd)));
    row.append(h("td", "num", fmtUsd(pool.volumeUsd.h24)));
    row.append(h("td", `num ${pctClass(pool.priceChangePct.h24)}`, fmtPct(pool.priceChangePct.h24)));

    const scoreCell = h("td", "num");
    scoreCell.append(scoreBadge(score.total));
    row.append(scoreCell);

    const actionCell = h("td");
    actionCell.append(actionBadge(decision.action));
    row.append(actionCell);

    row.addEventListener("click", () => void selectPool(pool.poolAddress));
    row.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        void selectPool(pool.poolAddress);
      }
    });
    body.append(row);
  }

  // Sort header affordances
  document.querySelectorAll<HTMLButtonElement>(".th-sort").forEach((btn) => {
    const isSorted = btn.dataset.sort === state.sort.key;
    btn.classList.toggle("is-sorted", isSorted);
    btn.classList.toggle("is-asc", isSorted && state.sort.dir === 1);
  });
}

/* ------------------------------------------------------------------ */
/* Rendering: brief                                                    */
/* ------------------------------------------------------------------ */

function getBrief(sp: ScoredPool): Brief {
  const existing = state.briefs.get(sp.pool.poolAddress);
  if (existing) return existing;
  const brief = makeBrief(sp.pool, sp.score, sp.decision);
  state.briefs.set(sp.pool.poolAddress, brief);
  return brief;
}

function renderBrief(sp: ScoredPool): void {
  const brief = getBrief(sp);
  el("brief-empty").hidden = true;
  el("brief-content").hidden = false;

  el("brief-title").textContent = brief.title;
  el("brief-pair").textContent = `${sp.pool.name} · ${sp.pool.dexId} · pool ${shortAddr(sp.pool.poolAddress)}`;

  const scoreNum = el("brief-score-num");
  scoreNum.textContent = String(Math.round(brief.score.total));
  scoreNum.className = `brief-score-num mono ${scoreClass(brief.score.total)}`;

  const actionSlot = el("brief-action");
  clear(actionSlot);
  actionSlot.append(actionBadge(brief.decision.action));

  el("brief-summary").textContent = brief.summary;

  // Score breakdown bars
  const bars = el("score-bars");
  clear(bars);
  for (const sub of SUB_SCORES) {
    const value = brief.score[sub.key] as number;
    bars.append(scoreBarRow(sub.label, value, false));
  }
  bars.append(scoreBarRow("Composite", brief.score.total, true));

  // Risk flags
  const flags = el("risk-flags");
  clear(flags);
  if (brief.score.flags.length === 0) {
    flags.append(h("span", "flag-none", "No risk flags raised"));
  } else {
    for (const flag of brief.score.flags) {
      flags.append(h("span", "flag-chip", FLAG_LABELS[flag] ?? flag));
    }
  }

  // Metrics
  const metrics = el("brief-metrics");
  clear(metrics);
  const m = brief.metrics;
  const rows: Array<[string, string, string?]> = [
    ["Price", fmtPrice(m.priceUsd)],
    ["Reserve", fmtUsd(m.reserveUsd)],
    ["FDV", fmtUsd(m.fdvUsd)],
    ["Volume 24h", fmtUsd(m.volume24hUsd)],
    ["Volume 1h", fmtUsd(m.volume1hUsd)],
    ["Change 24h", fmtPct(m.priceChange24hPct), pctClass(m.priceChange24hPct)],
    ["Change 1h", fmtPct(m.priceChange1hPct), pctClass(m.priceChange1hPct)],
    ["Pool age", fmtAgeHours(m.poolAgeHours)],
    ["Traders 24h", fmtCount(m.uniqueTraders24h)],
  ];
  for (const [label, value, cls] of rows) {
    const wrap = h("div", "metric");
    wrap.append(h("dt", undefined, label));
    wrap.append(h("dd", cls, value));
    metrics.append(wrap);
  }

  // Bullets
  const bullets = el("brief-bullets");
  clear(bullets);
  for (const bullet of brief.bullets) {
    bullets.append(h("li", undefined, bullet));
  }

  // Decision
  const decisionLine = el("decision-line");
  clear(decisionLine);
  decisionLine.append(actionBadge(brief.decision.action));
  const sizeText =
    brief.decision.action === "PAPER_BUY"
      ? ` — paper size ${fmtUsd(brief.decision.sizeUsd > 0 ? brief.decision.sizeUsd : DEFAULT_PAPER_SIZE_USD)} at ${fmtPrice(m.priceUsd)}`
      : "";
  decisionLine.append(document.createTextNode(sizeText));

  const rationale = el("decision-rationale");
  clear(rationale);
  for (const reason of brief.decision.rationale) {
    rationale.append(h("li", undefined, reason));
  }

  const addressNode = el("brief-address");
  addressNode.textContent = sp.pool.poolAddress;
  addressNode.title = sp.pool.poolAddress;
}

function scoreBarRow(label: string, value: number, isTotal: boolean): HTMLDivElement {
  const row = h("div", `score-bar-row${isTotal ? " is-total" : ""}`);
  row.append(h("span", "score-bar-label", label));
  const track = h("div", "score-bar-track");
  const fill = h("div", `score-bar-fill ${scoreClass(value)}`);
  fill.style.width = `${Math.max(0, Math.min(100, value))}%`;
  track.append(fill);
  row.append(track);
  row.append(h("span", "score-bar-value", String(Math.round(value))));
  return row;
}

async function selectPool(poolAddress: string): Promise<void> {
  const sp = state.scored.find((s) => s.pool.poolAddress === poolAddress);
  if (!sp) return;
  state.selectedPool = poolAddress;
  renderDiscovery();
  renderWatchlist();
  renderBrief(sp);

  // Chart
  state.currentCandles = null;
  el("chart-note").textContent = "";
  if (state.mode === "recorded" && poolAddress !== state.recordedSamplePool) {
    showChartMessage("OHLCV recorded only for sample pool");
    const canvas = el<HTMLCanvasElement>("ohlcv-chart");
    const ctx = canvas.getContext("2d");
    if (ctx) ctx.clearRect(0, 0, canvas.width, canvas.height);
    return;
  }
  showChartMessage("Loading OHLCV…");
  const client = makeClient(
    state.mode === "live" ? { mode: "public" } : { mode: "recorded", fixtures: FIXTURES },
  );
  const candles = await fetchOhlcv(client, poolAddress);
  if (state.selectedPool !== poolAddress) return; // selection moved on
  if (!candles || candles.length === 0) {
    showChartMessage("OHLCV unavailable for this pool right now.");
    return;
  }
  state.currentCandles = candles;
  showChartMessage(null);
  drawChart(candles);
}

/* ------------------------------------------------------------------ */
/* Rendering: watchlist & paper portfolio                              */
/* ------------------------------------------------------------------ */

function renderWatchlist(): void {
  const list = el("watchlist");
  clear(list);
  const watching = state.scored.filter(
    (sp) => sp.decision.action === "WATCH" || sp.decision.action === "PAPER_BUY",
  );
  el("watchlist-empty").hidden = watching.length > 0;

  for (const sp of watching) {
    const row = h("button", "watch-row") as HTMLButtonElement;
    row.type = "button";
    if (sp.pool.poolAddress === state.selectedPool) row.classList.add("is-selected");
    row.append(h("span", "watch-symbol", sp.pool.baseSymbol));
    row.append(scoreBadge(sp.score.total));
    row.append(actionBadge(sp.decision.action));
    const meta = h("span", "watch-meta");
    meta.append(h("span", undefined, fmtPrice(sp.pool.priceUsd)));
    meta.append(h("span", pctClass(sp.pool.priceChangePct.h24), fmtPct(sp.pool.priceChangePct.h24)));
    row.append(meta);
    row.addEventListener("click", () => void selectPool(sp.pool.poolAddress));
    list.append(row);
  }
}

function positionPnl(pos: PaperPosition): { pct: number; usd: number } {
  if (pos.entryPriceUsd <= 0) return { pct: 0, usd: 0 };
  const ratio = pos.currentPriceUsd / pos.entryPriceUsd;
  return { pct: (ratio - 1) * 100, usd: pos.sizeUsd * (ratio - 1) };
}

function renderPortfolio(): void {
  const body = el<HTMLTableSectionElement>("portfolio-body");
  clear(body);
  const positions = [...state.positions.values()].sort((a, b) =>
    a.openedAt.localeCompare(b.openedAt),
  );
  el("portfolio-empty").hidden = positions.length > 0;
  el("portfolio-totals").hidden = positions.length === 0;

  let invested = 0;
  let value = 0;
  for (const pos of positions) {
    const pnl = positionPnl(pos);
    invested += pos.sizeUsd;
    value += pos.sizeUsd + pnl.usd;

    const row = h("tr");
    const tokenCell = h("td");
    tokenCell.append(h("span", "pool-symbol", pos.symbol));
    tokenCell.append(
      h("span", "pool-pair", `opened ${fmtDateTime(new Date(pos.openedAt))}`),
    );
    row.append(tokenCell);
    row.append(h("td", "num", fmtPrice(pos.entryPriceUsd)));
    row.append(h("td", "num", fmtPrice(pos.currentPriceUsd)));
    row.append(h("td", "num", fmtUsd(pos.sizeUsd)));
    const pnlCell = h("td", `num ${pctClass(pnl.pct)}`);
    pnlCell.textContent = `${pnl.usd >= 0 ? "+" : "−"}${fmtUsd(Math.abs(pnl.usd))} (${fmtPct(pnl.pct)})`;
    row.append(pnlCell);
    body.append(row);
  }

  if (positions.length > 0) {
    const totalPnl = value - invested;
    const totalPct = invested > 0 ? (totalPnl / invested) * 100 : 0;
    el("totals-invested").textContent = fmtUsd(invested);
    el("totals-value").textContent = fmtUsd(value);
    const pnlNode = el("totals-pnl");
    pnlNode.textContent = `${totalPnl >= 0 ? "+" : "−"}${fmtUsd(Math.abs(totalPnl))} (${fmtPct(totalPct)})`;
    pnlNode.className = `mono ${pctClass(totalPct)}`;
  }
}

function updatePortfolio(scored: ScoredPool[]): void {
  const byPool = new Map(scored.map((sp) => [sp.pool.poolAddress, sp]));
  for (const sp of scored) {
    if (sp.decision.action !== "PAPER_BUY") continue;
    const existing = state.positions.get(sp.pool.poolAddress);
    if (existing) {
      existing.currentPriceUsd = sp.pool.priceUsd;
    } else {
      state.positions.set(sp.pool.poolAddress, {
        poolAddress: sp.pool.poolAddress,
        baseTokenAddress: sp.pool.baseTokenAddress,
        symbol: sp.pool.baseSymbol,
        entryPriceUsd: sp.pool.priceUsd,
        sizeUsd: sp.decision.sizeUsd > 0 ? sp.decision.sizeUsd : DEFAULT_PAPER_SIZE_USD,
        openedAt: new Date().toISOString(),
        currentPriceUsd: sp.pool.priceUsd,
      });
      journal(
        "decision",
        `Opened paper position: ${sp.pool.baseSymbol} at ${fmtPrice(sp.pool.priceUsd)} (score ${Math.round(sp.score.total)}).`,
      );
    }
  }
  for (const pos of state.positions.values()) {
    const sp = byPool.get(pos.poolAddress);
    if (sp) pos.currentPriceUsd = sp.pool.priceUsd;
  }
}

/** Refresh prices for positions whose pool dropped out of discovery. */
async function refreshStalePrices(
  client: TailScoutClient,
  scored: ScoredPool[],
): Promise<void> {
  const seen = new Set(scored.map((sp) => sp.pool.poolAddress));
  const stale = [...state.positions.values()].filter((p) => !seen.has(p.poolAddress));
  if (stale.length === 0 || typeof client.tokenPrices !== "function") return;
  try {
    const raw: unknown = await client.tokenPrices(stale.map((p) => p.baseTokenAddress));
    const lookup = (address: string): number | null => {
      if (raw instanceof Map) {
        const v = raw.get(address);
        return typeof v === "number" ? v : null;
      }
      if (Array.isArray(raw)) {
        const hit = raw.find(
          (r) => r && typeof r === "object" && (r as { address?: string }).address === address,
        ) as { priceUsd?: number } | undefined;
        return typeof hit?.priceUsd === "number" ? hit.priceUsd : null;
      }
      if (raw && typeof raw === "object") {
        const v = (raw as Record<string, unknown>)[address];
        return typeof v === "number" ? v : null;
      }
      return null;
    };
    for (const pos of stale) {
      const price = lookup(pos.baseTokenAddress);
      if (price != null && price > 0) pos.currentPriceUsd = price;
    }
  } catch {
    // Keep last known prices; the next cycle will retry.
  }
}

/* ------------------------------------------------------------------ */
/* Attestation (runs/latest.json)                                      */
/* ------------------------------------------------------------------ */

function isSafeHttpUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}

async function loadAttestation(): Promise<void> {
  try {
    const res = await fetch("./runs/latest.json");
    if (!res.ok) return;
    const data = (await res.json()) as AgentCycleResult;
    if (!data || typeof data !== "object") return;
    state.lastRun = data;
    state.attestation = data.attestation ?? null;

    if (state.attestation && state.attestation.txSignature) {
      el("attestation").hidden = false;
      el("attestation-memo").textContent = state.attestation.memo || "Agent cycle digest";
      const link = el<HTMLAnchorElement>("attestation-link");
      link.textContent = state.attestation.txSignature;
      if (isSafeHttpUrl(state.attestation.explorerUrl)) {
        link.href = state.attestation.explorerUrl;
      } else {
        link.removeAttribute("href");
      }
      const ranAt = data.ranAt ? fmtDateTime(new Date(data.ranAt)) : "—";
      el("attestation-run").textContent =
        `Recorded run ${ranAt} · mode ${data.mode} · ${data.discovered} pools · ${data.briefs?.length ?? 0} briefs`;
      journal(
        "info",
        `Loaded latest attested run (${ranAt}): ${data.discovered} pools, tx ${shortAddr(state.attestation.txSignature)}.`,
      );
    } else if (data.ranAt) {
      journal(
        "info",
        `Last recorded agent run ${fmtDateTime(new Date(data.ranAt))} (${data.mode}): ${data.discovered} pools discovered.`,
      );
    }
  } catch {
    // No recorded run yet — the journal simply starts empty.
  }
}

/* ------------------------------------------------------------------ */
/* Agent cycle                                                         */
/* ------------------------------------------------------------------ */

async function executeCycle(mode: DataMode): Promise<boolean> {
  setStage("discover");
  setAgentState("Discovering pools…", "running");
  const client = makeClient(
    mode === "live" ? { mode: "public" } : { mode: "recorded", fixtures: FIXTURES },
  );

  const [trendingRes, newRes] = await Promise.allSettled([
    client.trendingPools(),
    client.newPools(),
  ]);
  const trending = trendingRes.status === "fulfilled" ? trendingRes.value : [];
  const fresh = newRes.status === "fulfilled" ? newRes.value : [];
  if (trendingRes.status === "rejected" && newRes.status === "rejected") {
    throw trendingRes.reason instanceof Error
      ? trendingRes.reason
      : new Error("Pool discovery failed");
  }
  if (trendingRes.status === "rejected" || newRes.status === "rejected") {
    journal("info", "One discovery feed failed; continuing with the pools that loaded.");
  }

  // Dedupe by pool address, trending first.
  const byAddress = new Map<string, PoolSnapshot>();
  for (const pool of [...trending, ...fresh]) {
    if (pool && pool.poolAddress && !byAddress.has(pool.poolAddress)) {
      byAddress.set(pool.poolAddress, pool);
    }
  }
  const pools = [...byAddress.values()];
  if (mode === "recorded") {
    state.recordedSamplePool = pools[0]?.poolAddress ?? null;
  }

  setStage("score");
  setAgentState("Scoring pools…", "running");
  const scored: ScoredPool[] = pools.map((pool) => {
    const score = scorePool(pool);
    return { pool, score, decision: decide(pool, score) };
  });
  scored.sort((a, b) => b.score.total - a.score.total);

  // Re-score the top candidates with OHLCV context where available.
  const top = scored.slice(0, BRIEF_COUNT);
  await Promise.all(
    top.map(async (sp) => {
      const candles = await fetchOhlcv(client, sp.pool.poolAddress);
      if (candles && candles.length > 1) {
        sp.score = scorePool(sp.pool, candles);
        sp.decision = decide(sp.pool, sp.score);
      }
    }),
  );
  scored.sort((a, b) => b.score.total - a.score.total);

  setStage("decide");
  setAgentState("Deciding actions…", "running");
  state.scored = scored;
  state.briefs = new Map();
  setStage("brief");
  for (const sp of scored.slice(0, BRIEF_COUNT)) {
    state.briefs.set(sp.pool.poolAddress, makeBrief(sp.pool, sp.score, sp.decision));
  }

  updatePortfolio(scored);
  await refreshStalePrices(client, scored);

  state.lastCycleAt = new Date();
  setStage("attest");

  const watchCount = scored.filter(
    (sp) => sp.decision.action === "WATCH" || sp.decision.action === "PAPER_BUY",
  ).length;
  journal(
    "cycle",
    `Cycle complete — ${mode === "live" ? "Live" : "Recorded"} · ${pools.length} pools discovered · ${state.briefs.size} briefs · ${watchCount} on watchlist · ${state.positions.size} paper positions.`,
  );
  for (const sp of scored.slice(0, BRIEF_COUNT)) {
    const lead = sp.decision.rationale[0] ?? "";
    journal(
      "decision",
      `${ACTION_LABELS[sp.decision.action]} ${sp.pool.baseSymbol} — score ${Math.round(sp.score.total)}.${lead ? ` ${lead}` : ""}`,
    );
  }

  renderAll();
  const first = scored[0];
  if (first) {
    await selectPool(first.pool.poolAddress);
  }
  setStage(null);
  setAgentState("Idle — cycle complete", "ok");
  return true;
}

async function runCycle(): Promise<void> {
  if (state.running) return;
  state.running = true;
  const runBtn = el<HTMLButtonElement>("run-cycle");
  runBtn.disabled = true;
  runBtn.textContent = "Running cycle…";
  try {
    await executeCycle(state.mode);
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unknown error";
    journal("error", `Cycle failed in ${state.mode} mode: ${message}`);
    if (state.mode === "live") {
      journal("info", "Live data unavailable — falling back to Recorded fixtures.");
      setMode("recorded");
      try {
        await executeCycle("recorded");
      } catch (fallbackErr) {
        const fbMessage = fallbackErr instanceof Error ? fallbackErr.message : "Unknown error";
        journal("error", `Recorded fallback also failed: ${fbMessage}`);
        setAgentState("Error — see journal", "error");
        setStage(null);
      }
    } else {
      setAgentState("Error — see journal", "error");
      setStage(null);
    }
  } finally {
    state.running = false;
    runBtn.disabled = false;
    runBtn.textContent = "Run agent cycle";
  }
}

function renderAll(): void {
  el("status-time").textContent = state.lastCycleAt ? fmtDateTime(state.lastCycleAt) : "—";
  el("status-pools").textContent = String(state.scored.length);
  el("status-briefs").textContent = String(state.briefs.size);
  renderDiscovery();
  renderWatchlist();
  renderPortfolio();
  renderJournal();
}

/* ------------------------------------------------------------------ */
/* Wiring                                                              */
/* ------------------------------------------------------------------ */

function setMode(mode: DataMode): void {
  state.mode = mode;
  setModeLabel();
}

function init(): void {
  setModeLabel();
  renderJournal();

  el("run-cycle").addEventListener("click", () => void runCycle());
  el("mode-live").addEventListener("click", () => {
    if (state.mode !== "live") {
      setMode("live");
      void runCycle();
    }
  });
  el("mode-recorded").addEventListener("click", () => {
    if (state.mode !== "recorded") {
      setMode("recorded");
      void runCycle();
    }
  });

  document.querySelectorAll<HTMLButtonElement>(".th-sort").forEach((btn) => {
    btn.addEventListener("click", () => {
      const key = btn.dataset.sort as SortKey;
      if (state.sort.key === key) {
        state.sort.dir = state.sort.dir === -1 ? 1 : -1;
      } else {
        state.sort = { key, dir: -1 };
      }
      renderDiscovery();
    });
  });

  el("copy-address").addEventListener("click", () => {
    const address = el("brief-address").textContent ?? "";
    if (!address || address === "—") return;
    const done = (): void => {
      const btn = el("copy-address");
      btn.textContent = "Copied";
      window.setTimeout(() => {
        btn.textContent = "Copy";
      }, 1400);
    };
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(address).then(done).catch(() => undefined);
    }
  });

  let resizeTimer = 0;
  window.addEventListener("resize", () => {
    window.clearTimeout(resizeTimer);
    resizeTimer = window.setTimeout(() => {
      if (state.currentCandles) drawChart(state.currentCandles);
    }, 150);
  });

  void loadAttestation();
  void runCycle();
}

init();
