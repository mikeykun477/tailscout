# Superteam Earn submission — Long Tail (AI agents track)

Listing: https://superteam.fun/earn/listing/long-tail-ai-agents-with-coingecko-data
Deadline: 15 Dec 2026, 23:59 UTC. Demo video: max 3 minutes (script in DEMO-SCRIPT.md runs ~100 seconds).

## Title
TailScout — Autonomous Long-Tail Research Agent for Solana

## One-liner
An AI agent that discovers, scores, and researches long-tail Solana tokens from live CoinGecko onchain data, manages a paper portfolio, and commits every decision to Solana devnet as a verifiable attestation.

## Description
The long tail of Solana — millions of tokens, most with minutes of history — is where information is scarcest and risk is highest. TailScout is an autonomous research agent built for exactly that frontier.

Each cycle, TailScout pulls trending and newly-created Solana pools from the CoinGecko Onchain API, then scores every pool 0–100 across six deterministic factors: liquidity depth, volume acceleration, momentum (with an overheated penalty), pool age, trader breadth (with wash-trading detection), and buy/sell balance. Risk flags — thin liquidity, sell pressure, overheated, brand-new pool, wash risk, FDV inflation, low breadth — ride along with every score.

From the score, the agent decides: PAPER_BUY (score ≥ 70, position sized $100–$500 by score), WATCH, RESEARCH, or AVOID — each with a written rationale citing the actual numbers. It writes a research brief per token, keeps a watchlist, and marks its paper portfolio against live prices across cycles.

Crucially, the agent is accountable: every cycle ends with a Solana devnet Memo transaction containing the top decisions and a SHA-256 hash of the cycle's briefs. Anyone can recompute the hash from the published briefs and verify the agent made those calls at that slot — an auditable agent journal, not a screenshot.

The same deterministic engine runs in the Node agent and in the public web demo, so judges can watch the agent work on live data and reproduce every score.

## Links
- Live demo: https://mikeykun477.github.io/tailscout/
- Repository: https://github.com/mikeykun477/tailscout
- Example devnet attestation: https://explorer.solana.com/tx/RY4yGRiJUQ1QfZEzPh8HMrFybxhdhNkMxqJAY1NGkE3hCenw3DYPhXyifrD3hpnzSFfw4dkebkHSHrio87oxEvw?cluster=devnet
- Screenshots: in the repository README (Discovery, Research Brief, Watchlist & Paper Portfolio, Agent Journal) and under `docs/screenshots/`

## Track
AI agents

## What was built during the hackathon
Everything: the CoinGecko Onchain client (pro/public/recorded modes), the six-factor scoring engine with risk flags, the decision policy with score-based paper sizing, the research-brief generator, the devnet attestation journal, the CLI agent, the web demo, and 34 unit tests over recorded live API fixtures. Built from 2 Dec 2026 during the Long Tail build window.

## How it uses CoinGecko data
Discovery via `trending_pools` + `new_pools`; momentum refinement via pool OHLCV; token metadata and pool depth via token endpoints; paper PnL marks via `token_price`. All screens credit "Data by Coingecko API". The agent service uses the Pro API with the hackathon Analyst key; the public demo uses the keyless GeckoTerminal endpoint (same CoinGecko onchain dataset) so no key is exposed.

## How it uses Solana
The agent's decision journal is written to Solana devnet (Memo program): one transaction per cycle binding the briefs' SHA-256 hash, top calls, and timestamp. Agent wallet: 6Q9FbEWJSMtQPdkwsWSywfPz9RtTBBQAoyKFchPajyjm (devnet). Paper trading is simulated; no mainnet funds are touched.

## Tech
TypeScript, Node 24, @solana/web3.js, esbuild. Deterministic engine shared between agent and browser; 34/34 unit tests passing.

## Demo video
(link to be added after recording — script in DEMO-SCRIPT.md; keep under the 3-minute limit, record in Mikey's own voice over the live demo)
