/**
 * Solana devnet attestation for TailScout agent decisions.
 *
 * Each agent cycle posts one Memo-program transaction on devnet containing
 * a compact digest of the cycle: how many decisions were made, the top
 * calls, and a SHA-256 hash of the canonical briefs JSON. Anyone can
 * recompute the hash from the published briefs and verify the agent
 * committed to those decisions at that slot — an auditable agent journal.
 *
 * Node-side only (not bundled into the web demo).
 */
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import {
  Connection,
  Keypair,
  PublicKey,
  Transaction,
  TransactionInstruction,
} from "@solana/web3.js";
import type { Brief } from "./types.js";

const MEMO_PROGRAM_ID = new PublicKey("MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr");
const DEFAULT_RPC = "https://api.devnet.solana.com";

export function devnetConnection(): Connection {
  return new Connection(process.env.SOLANA_DEVNET_RPC || DEFAULT_RPC, "confirmed");
}

/** Load the agent keypair from disk, or create + persist a new one (devnet only). */
export function loadOrCreateAgentKeypair(path: string): Keypair {
  if (existsSync(path)) {
    const secret = JSON.parse(readFileSync(path, "utf8")) as number[];
    return Keypair.fromSecretKey(Uint8Array.from(secret));
  }
  const kp = Keypair.generate();
  writeFileSync(path, JSON.stringify(Array.from(kp.secretKey)), { mode: 0o600 });
  return kp;
}

export async function ensureDevnetFunds(conn: Connection, kp: Keypair, minLamports = 5_000_000): Promise<number> {
  let balance = await conn.getBalance(kp.publicKey);
  if (balance < minLamports) {
    const sig = await conn.requestAirdrop(kp.publicKey, 1_000_000_000);
    await conn.confirmTransaction(sig, "confirmed");
    balance = await conn.getBalance(kp.publicKey);
  }
  return balance;
}

/** Canonical digest of a cycle's briefs: stable key order, no floats formatting surprises. */
export function briefsHash(briefs: Brief[]): string {
  const canonical = briefs.map((b) => ({
    pool: b.poolAddress,
    symbol: b.symbol,
    score: b.score.total,
    action: b.decision.action,
    sizeUsd: b.decision.sizeUsd,
    flags: [...b.score.flags].sort(),
  }));
  return createHash("sha256").update(JSON.stringify(canonical)).digest("hex");
}

export function buildMemo(briefs: Brief[], ranAtIso: string): string {
  const top = briefs
    .slice(0, 3)
    .map((b) => `${b.symbol}:${b.score.total}:${b.decision.action}`)
    .join(",");
  return `tailscout/v1 cycle=${ranAtIso} decisions=${briefs.length} top=${top} sha256=${briefsHash(briefs)}`;
}

export async function attestCycle(
  conn: Connection,
  kp: Keypair,
  briefs: Brief[],
  ranAtIso: string,
): Promise<{ txSignature: string; explorerUrl: string; memo: string }> {
  const memo = buildMemo(briefs, ranAtIso);
  // Confirm via HTTP polling: websocket subscriptions are unreliable in
  // proxied environments, so we poll signature status and resend with a
  // fresh blockhash if the previous one expires unlanded.
  let lastError: Error | null = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    const ix = new TransactionInstruction({
      programId: MEMO_PROGRAM_ID,
      keys: [{ pubkey: kp.publicKey, isSigner: true, isWritable: false }],
      data: Buffer.from(memo, "utf8"),
    });
    const tx = new Transaction().add(ix);
    const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash("confirmed");
    tx.recentBlockhash = blockhash;
    tx.feePayer = kp.publicKey;
    tx.sign(kp);
    const txSignature = await conn.sendRawTransaction(tx.serialize(), { skipPreflight: false });
    const deadline = Date.now() + 90_000;
    while (Date.now() < deadline) {
      const { value } = await conn.getSignatureStatuses([txSignature], { searchTransactionHistory: true });
      const st = value[0];
      if (st) {
        if (st.err) throw new Error(`attestation tx failed on-chain: ${JSON.stringify(st.err)}`);
        if (st.confirmationStatus === "confirmed" || st.confirmationStatus === "finalized") {
          return {
            txSignature,
            explorerUrl: `https://explorer.solana.com/tx/${txSignature}?cluster=devnet`,
            memo,
          };
        }
      }
      const height = await conn.getBlockHeight("confirmed");
      if (height > lastValidBlockHeight) break; // expired unlanded → resend
      await new Promise((r) => setTimeout(r, 2000));
    }
    lastError = new Error(`attestation attempt ${attempt + 1} expired before landing`);
  }
  throw lastError ?? new Error("attestation failed");
}
