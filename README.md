# TailScout — Autonomous Long-Tail Research Agent for Solana

TailScout is an AI agent that researches the long tail of Solana markets. Every cycle it discovers trending and newly-created Solana pools from CoinGecko's onchain data, scores each pool on six deterministic factors, writes a research brief per token, maintains a watchlist and a paper portfolio, and commits its decisions to Solana devnet as a verifiable attestation.

Built for the **Long Tail hackathon** (Superteam × CoinGecko API, 1–15 Dec 2026), **AI agents** track.

## Screenshots

| Discovery — scored long-tail pools | Research brief — score, flags, evidence |
|---|---|
| ![Discovery panel](docs/screenshots/01-discovery.png) | ![Research brief panel](docs/screenshots/02-brief.png) |

| Watchlist & paper portfolio | Agent journal — devnet attestation |
|---|---|
| ![Watchlist and paper portfolio](docs/screenshots/03-portfolio.png) | ![Agent journal with attestation](docs/screenshots/04-journal.png) |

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

## How Coingecko API is used

All market data comes from CoinGecko's onchain dataset through one isomorphic client (`src/client.ts`) shared by the Node agent and the browser demo. The client normalizes the JSON:API responses (`data[].attributes` + `included[]`) into typed `PoolSnapshot` / `TokenInfo` / `Candle` records that feed the scoring engine.

### Endpoints

| Endpoint | Where it is used |
|---|---|
| `GET /onchain/networks/solana/trending_pools?include=base_token,quote_token,dex` | Discovery — trending Solana pools (`client.trendingPools()`) |
| `GET /onchain/networks/solana/new_pools?include=base_token,quote_token,dex` | Discovery — newly created pools (`client.newPools()`) |
| `GET /onchain/networks/solana/pools/{pool}/ohlcv/hour?limit=24` | Momentum refinement — hourly candles for the top-5 candidates and the brief chart (`client.poolOhlcv()`) |
| `GET /onchain/networks/solana/tokens/{address}` | Token metadata: name, symbol, supply, FDV, total reserve (`client.tokenInfo()`) |
| `GET /onchain/networks/solana/tokens/{address}/pools` | All pools for a token — depth context (`client.tokenPools()`) |
| `GET /onchain/simple/networks/solana/token_price/{addresses}` | Live price marks for paper-portfolio PnL (`client.tokenPrices()`) |

Each cycle (`src/agent.ts`) fetches `trending_pools` and `new_pools` in parallel, de-duplicates by pool address, scores every pool, then refines the top 5 with hourly OHLCV before generating briefs. Pool attributes drive the six scoring factors: `reserve_in_usd` + FDV (liquidity), `volume_usd` m5/h1/h6/h24 (volume trend), `price_change_percentage` + OHLCV slope (momentum), `pool_created_at` (pool age), `transactions` buyers/sellers/unique traders (breadth + wash detection), and buy/sell counts (balance).

### Modes and key handling

Three data modes (`COINGECKO_MODE`):

- `pro` — CoinGecko Pro API at `pro-api.coingecko.com/api/v3/onchain/...` with the `x-cg-pro-api-key` header. The key is read from the `COINGECKO_API_KEY` environment variable (the hackathon Analyst key) and is never committed: `.env` is git-ignored and `env.example` / `.env.example` carry only a placeholder.
- `public` — keyless GeckoTerminal API (`api.geckoterminal.com/api/v2`), the same CoinGecko onchain dataset. The public web demo uses this mode so judges see live data with zero key exposure; if live data is unavailable the demo falls back to recorded fixtures automatically.
- `recorded` — bundled responses recorded from the live API (`fixtures/`), used by the 34 unit tests and offline demos.

### Attribution

Every panel that displays market data — Discovery, Research Brief, Watchlist & Paper Portfolio, Agent Journal — and the page footer carry the credit **"Data by Coingecko API"**, following the hackathon attribution guide.

## Run it

Prerequisites: Node.js ≥ 20 and npm.

```bash
npm install
cp .env.example .env       # add COINGECKO_API_KEY for pro mode (optional)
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

## How Solana is used

Solana is TailScout's accountability layer: the agent commits every cycle's decisions to **Solana devnet** as a verifiable attestation, so its track record can be audited by anyone instead of taken on trust. All Solana code lives in `src/solana.ts` (Node-side, `@solana/web3.js`); the browser demo reads the latest attestation from `runs/latest.json` and links to the explorer.

### Agent wallet

- Devnet keypair loaded from `agent-wallet.json` (created with mode `0600` on first run by `loadOrCreateAgentKeypair()`; the file is git-ignored and never committed).
- Agent wallet (devnet): `6Q9FbEWJSMtQPdkwsWSywfPz9RtTBBQAoyKFchPajyjm`, funded with devnet SOL for transaction fees (`ensureDevnetFunds()` requests a faucet airdrop when the balance drops below 0.005 SOL).
- RPC: `https://api.devnet.solana.com` by default, overridable via `SOLANA_DEVNET_RPC`.

### Decision attestation (Memo program)

Each cycle ends with one Memo-program transaction (`MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr`) whose memo binds the cycle's output:

```
tailscout/v1 cycle=<iso-timestamp> decisions=<n> top=<SYM>:<score>:<ACTION>,<SYM>:<score>:<ACTION>,<SYM>:<score>:<ACTION> sha256=<hash>
```

The `sha256` is computed by `briefsHash()` over a canonical JSON of the cycle's briefs (pool address, symbol, total score, action, paper size, sorted risk flags). Anyone can recompute the hash from the published briefs in `runs/latest.json` and verify the agent committed to exactly those calls at that slot. Confirmation is done by HTTP polling of signature status with resend on blockhash expiry (up to 3 attempts), which proved more reliable than websocket subscriptions in this environment.

Example attestations on devnet:

- [RY4yGRiJ…](https://explorer.solana.com/tx/RY4yGRiJUQ1QfZEzPh8HMrFybxhdhNkMxqJAY1NGkE3hCenw3DYPhXyifrD3hpnzSFfw4dkebkHSHrio87oxEvw?cluster=devnet) — first attested cycle
- [4s7TG6QQ…](https://explorer.solana.com/tx/4s7TG6QQ1mW5xrQdJVMjRghZgr5NkxFCvYxBPijBxiihaZWgQFc6ATF1gNsHEfEQDviHoRv3DXF6vgfcoH6ma8qa?cluster=devnet) — `top=TROLL:80:PAPER_BUY,SI:75:PAPER_BUY,Warren:74:PAPER_BUY`

### Paper portfolio

Trading is simulated: `PAPER_BUY` decisions open paper positions (sized $100–$500 by score) that persist in the cycle output and are marked against live prices from the CoinGecko `token_price` endpoint. No mainnet funds are ever touched — Solana mainnet is not used at all; devnet is used only for the attestation journal.

## What was built during the hackathon

Everything in this repository was built during the Long Tail build window (from 2 Dec 2026): the CoinGecko client, scoring engine, decision policy, brief generator, devnet attestation, CLI agent, web demo, and the full test suite. The starter recipes were used only as endpoint references; TailScout's scoring model, decision policy, attestation journal, and UI are original work.
