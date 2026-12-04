import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";

/**
 * Payguard — the pre-payment policy guard.
 *
 * Every payment the agent wants to make is checked BEFORE anything is signed:
 *   1. the asset and network must be on the allowlist;
 *   2. the payee host must be on the allowlist;
 *   3. the amount must fit the per-payment cap;
 *   4. the amount plus today's settled spend (from the ledger) must fit the daily cap.
 * A payment that fails any check is refused with the reason recorded; a payment
 * that passes is recorded in the append-only ledger once it settles.
 */

export interface PaymentRequest {
  /** CAIP-2 network, e.g. "eip155:42220". */
  network: string;
  /** Token contract address. */
  asset: string;
  /** Amount in the token's atomic units. */
  amountAtomic: bigint;
  /** Recipient address from the 402 requirements. */
  payTo: string;
  /** URL the payment unlocks. */
  endpoint: string;
}

export interface Policy {
  maxPerPaymentAtomic: bigint;
  maxPerDayAtomic: bigint;
  allowedNetworks: string[];
  allowedAssets: string[];
  allowedHosts: string[];
  /** Optional payee pin. Empty means "not pinned" — see checkPayment. */
  allowedPayTo: string[];
}

export interface LedgerEntry {
  ts: string;
  kind: "payment" | "refusal";
  network: string;
  asset: string;
  amountAtomic: string;
  payTo: string;
  endpoint: string;
  txHash?: string;
  reason?: string;
}

export class Ledger {
  constructor(private readonly path: string) {}

  entries(): LedgerEntry[] {
    if (!existsSync(this.path)) return [];
    return readFileSync(this.path, "utf8")
      .split("\n")
      .filter((l) => l.trim().length > 0)
      .map((l) => JSON.parse(l) as LedgerEntry);
  }

  append(entry: LedgerEntry): void {
    mkdirSync(dirname(this.path), { recursive: true });
    appendFileSync(this.path, JSON.stringify(entry) + "\n");
  }

  /** Settled spend (payments only) since the start of the given UTC day. */
  spentOn(dayISO: string): bigint {
    let total = 0n;
    for (const e of this.entries()) {
      if (e.kind === "payment" && e.ts.startsWith(dayISO)) total += BigInt(e.amountAtomic);
    }
    return total;
  }
}

export type Decision = { ok: true } | { ok: false; reason: string };

export function checkPayment(policy: Policy, ledger: Ledger, req: PaymentRequest, now = new Date()): Decision {
  if (!policy.allowedNetworks.includes(req.network)) {
    return { ok: false, reason: `network not allowlisted: ${req.network}` };
  }
  if (!policy.allowedAssets.some((a) => a.toLowerCase() === req.asset.toLowerCase())) {
    return { ok: false, reason: `asset not allowlisted: ${req.asset}` };
  }
  let host: string;
  try {
    host = new URL(req.endpoint).host;
  } catch {
    return { ok: false, reason: `unparseable endpoint: ${req.endpoint}` };
  }
  if (!policy.allowedHosts.includes(host)) {
    return { ok: false, reason: `host not allowlisted: ${host}` };
  }
  // Payee pin: when the policy names payees, the 402's payTo must be one of
  // them. When it does not, the payTo is still pinned by construction in
  // pay.ts (the entry that gets signed must equal the entry that was checked,
  // payTo included) — an unpinned policy trusts the allowlisted host's choice.
  if (
    policy.allowedPayTo.length > 0 &&
    !policy.allowedPayTo.some((p) => p.toLowerCase() === req.payTo.toLowerCase())
  ) {
    return { ok: false, reason: `payTo not allowlisted: ${req.payTo}` };
  }
  if (req.amountAtomic <= 0n) return { ok: false, reason: "amount must be positive" };
  if (req.amountAtomic > policy.maxPerPaymentAtomic) {
    return { ok: false, reason: `amount ${req.amountAtomic} exceeds per-payment cap ${policy.maxPerPaymentAtomic}` };
  }
  const today = now.toISOString().slice(0, 10);
  const spent = ledger.spentOn(today);
  if (spent + req.amountAtomic > policy.maxPerDayAtomic) {
    return {
      ok: false,
      reason: `amount ${req.amountAtomic} plus today's spend ${spent} exceeds daily cap ${policy.maxPerDayAtomic}`,
    };
  }
  return { ok: true };
}

/** Default policy for the demo job: USD₮ on Celo mainnet, Buy gateway only. */
export function demoPolicy(usdt: string): Policy {
  return {
    maxPerPaymentAtomic: 50_000n, // $0.05
    maxPerDayAtomic: 200_000n, // $0.20
    allowedNetworks: ["eip155:42220"],
    allowedAssets: [usdt],
    allowedHosts: ["gateway.usebuy.ai"],
    // Pin the gateway's payee when PAYGUARD_ALLOWED_PAYTO is set (learned from
    // the first live probe and recorded in the submission pack).
    allowedPayTo: (process.env.PAYGUARD_ALLOWED_PAYTO ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter((s) => s.length > 0),
  };
}
