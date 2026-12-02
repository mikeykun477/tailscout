# TailScout — Autonomous Long-Tail Research Agent for Solana

TailScout is an AI agent that researches the long tail of Solana markets. Every cycle it discovers trending and newly-created Solana pools from CoinGecko's onchain data, scores each pool on six deterministic factors, writes a research brief per token, maintains a watchlist and a paper portfolio, and commits its decisions to Solana devnet as a verifiable attestation.

Built for the **Long Tail hackathon** (Superteam × CoinGecko API, 1–15 Dec 2026), **AI agents** track.

## What the agent does each cycle

1. **Discover** — pulls `trending_pools` and `new_pools` for Solana from the CoinGecko Onchain API (52M+ tokens, including pools minted seconds ago).
2. **Score** — a deterministic 0–100 composite from six sub-scores:
   - **Liquidity** — log-scaled reserve depth + reserve/FDV ratio
   - **Volume trend** — 1h run-rate vs 6h and 24h baselines (acceleration)
   - **Momentum** — blended 1h/6h/24h price change + hourly OHLCV slope, with an overheated penalty
   - **Pool age** — brand-new pools are risky; 12–72h is the sweet spot
   - **Trader breadth** — unique traders, with wash-trading detection
   - **Buy/sell balance** — buyers vs sellers across windows
   Risk flags (thin liquidity, sell pressure, overheated, brand-new pool, wash risk, FDV inflation, low breadth) are attached to every score.
3. **Decide** — `PAPER_BUY` (score ≥ 70, sized $100–$500 by score), `WATCH`, `RESEARCH`, or `AVOID`, each with a written rationale citing the actual numbers.
4. **Brief** — a per-token research brief: score breakdown, flags, key metrics, and 4–6 evidence bullets.
5. **Attest** — one Solana devnet Memo transaction per cycle containing the top decisions and a SHA-256 hash of the cycle's briefs. Anyone can recompute the hash from the published briefs and verify the agent committed to those calls at that slot.
6. **Track** — watchlist and paper portfolio persist across cycles; paper PnL is marked against live prices.

## Data

Market data comes from the **CoinGecko Onchain API** (`pro-api.coingecko.com/api/v3/onchain/...`):

| Endpoint | Used for |
|---|---|
| `GET /onchain/networks/solana/trending_pools` | discovery |
| `GET /onchain/networks/solana/new_pools` | discovery |
| `GET /onchain/networks/solana/tokens/{address}` | token metadata |
| `GET /onchain/networks/solana/tokens/{address}/pools` | token pool depth |
| `GET /onchain/networks/solana/pools/{pool}/ohlcv/hour` | momentum refinement + charts |
| `GET /onchain/simple/networks/solana/token_price/{addresses}` | paper PnL marks |

Three data modes (`COINGECKO_MODE`):

- `pro` — CoinGecko Pro API with `COINGECKO_API_KEY` (the hackathon Analyst key).
- `public` — keyless GeckoTerminal public API (the same CoinGecko onchain dataset). The public web demo uses this so judges see live data without any key exposure.
- `recorded` — bundled fixtures recorded from the live API (`fixtures/`), for offline tests and demos.

Every screen that shows market data carries the credit **"Data by Coingecko API"**.

## Run it

```bash
npm install
cp env.example .env        # add COINGECKO_API_KEY for pro mode
npm test                   # 34 unit tests (client, scoring, decisions, briefs)
npm run agent              # one full cycle + devnet attestation
npm run agent -- --no-attest
npm run demo               # build + serve the web demo on :4173
```

The agent writes `runs/latest.json` (and `docs/runs/latest.json`), which the web demo reads to display the latest attested cycle.

## Architecture

```
src/types.ts      shared contract (PoolSnapshot, ScoreBreakdown, Decision, Brief, ...)
src/client.ts     isomorphic CoinGecko Onchain client (pro | public | recorded)
src/scoring.ts    deterministic six-factor scoring engine + risk flags
src/decision.ts   action thresholds + paper position sizing
src/briefs.ts     per-token research brief generation
src/agent.ts      cycle orchestration: discover → score → decide → brief → attest
src/solana.ts     devnet Memo attestation (HTTP-confirmed, retry on expiry)
scripts/run-agent.ts   CLI runner
web/              browser demo (same engine, runs cycles in-page)
test/             node:test suites over recorded fixtures
fixtures/         recorded live API responses
```

The scoring and decision logic is a pure, deterministic engine shared verbatim between the Node agent and the browser demo — what judges see in the demo is exactly what the agent runs.

## Devnet attestation

Agent wallet (devnet): `6Q9FbEWJSMtQPdkwsWSywfPz9RtTBBQAoyKFchPajyjm`

Example attestation: [RY4yGRiJ…](https://explorer.solana.com/tx/RY4yGRiJUQ1QfZEzPh8HMrFybxhdhNkMxqJAY1NGkE3hCenw3DYPhXyifrD3hpnzSFfw4dkebkHSHrio87oxEvw?cluster=devnet)

Memo format: `tailscout/v1 cycle=<iso> decisions=<n> top=<SYM>:<score>:<ACTION>,... sha256=<hash of canonical briefs>`

Devnet only — no mainnet funds are ever touched. Paper positions are simulated.

## What was built during the hackathon

Everything in this repository was built during the Long Tail build window (from 2 Dec 2026): the CoinGecko client, scoring engine, decision policy, brief generator, devnet attestation, CLI agent, web demo, and the full test suite. The starter recipes were used only as endpoint references; TailScout's scoring model, decision policy, attestation journal, and UI are original work.
