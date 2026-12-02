/**
 * TailScout agent CLI.
 *
 *   npm run agent                 # cycle + devnet attestation
 *   npm run agent -- --no-attest  # cycle only, no on-chain write
 *
 * Data mode: COINGECKO_MODE env, else 'pro' when COINGECKO_API_KEY is set,
 * else 'recorded' (fixtures/). Writes runs/latest.json and
 * docs/runs/latest.json (the web demo reads the latter).
 */
import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createClient } from "../src/client.js";
import { runCycle } from "../src/agent.js";
import { attestCycle, devnetConnection, ensureDevnetFunds, loadOrCreateAgentKeypair } from "../src/solana.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

// Minimal .env loader (no dependency).
const envPath = join(root, ".env");
if (existsSync(envPath)) {
  for (const line of readFileSync(envPath, "utf8").split("\n")) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && !(m[1] in process.env)) process.env[m[1]] = m[2];
  }
}

const apiKey = process.env.COINGECKO_API_KEY || undefined;
const mode = (process.env.COINGECKO_MODE as "pro" | "public" | "recorded" | undefined) ??
  (apiKey ? "pro" : "recorded");
const noAttest = process.argv.includes("--no-attest");

function loadFixtures(): Record<string, unknown> {
  const dir = join(root, "fixtures");
  const names = ["trending_pools", "new_pools", "token_info", "token_pools", "pool_ohlcv", "token_price"];
  const out: Record<string, unknown> = {};
  for (const n of names) out[n] = JSON.parse(readFileSync(join(dir, `${n}.json`), "utf8"));
  return out;
}

async function main() {
  console.log(`TailScout cycle — mode=${mode}${noAttest ? " (no attestation)" : ""}`);
  const client = createClient({ mode, apiKey, fixtures: mode === "recorded" ? loadFixtures() : undefined });

  const result = await runCycle(client, {
    mode,
    attest: noAttest
      ? undefined
      : async (briefs, ranAt) => {
          const conn = devnetConnection();
          const kp = loadOrCreateAgentKeypair(join(root, "agent-wallet.json"));
          console.log(`agent wallet (devnet): ${kp.publicKey.toBase58()}`);
          const bal = await ensureDevnetFunds(conn, kp);
          console.log(`devnet balance: ${bal / 1e9} SOL`);
          return attestCycle(conn, kp, briefs, ranAt);
        },
  });

  console.log(`discovered ${result.discovered} pools; briefs:`);
  for (const b of result.briefs) {
    console.log(`  ${b.symbol.padEnd(10)} score=${b.score.total} action=${b.decision.action} size=$${b.decision.sizeUsd}`);
  }
  if (result.attestation) {
    console.log(`attestation tx: ${result.attestation.txSignature}`);
    console.log(`explorer: ${result.attestation.explorerUrl}`);
  }

  for (const dir of [join(root, "runs"), join(root, "docs", "runs")]) {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "latest.json"), JSON.stringify(result, null, 2));
  }
  console.log("wrote runs/latest.json + docs/runs/latest.json");
}

main().catch((e) => {
  console.error("cycle failed:", e instanceof Error ? e.message : e);
  process.exit(1);
});
