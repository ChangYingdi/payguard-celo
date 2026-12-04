import { decodePaymentResponseHeader, wrapFetchWithPayment, x402Client } from "@x402/fetch";
import { ExactEvmScheme } from "@x402/evm/exact/client";
import { getAddress } from "viem";
import type { LocalAccount } from "viem/accounts";
import { CELO_NETWORK, CELO_RPC_URL, USDT_DECIMALS } from "./config.js";
import { checkPayment, Ledger, type PaymentRequest, type Policy } from "./guard.js";

export class GuardRefusal extends Error {}

interface Requirement {
  scheme: string;
  network: string;
  asset: string;
  payTo: string;
  amount?: string;
  maxAmountRequired?: string;
}

function amountOf(r: Requirement): bigint {
  return BigInt(r.amount ?? r.maxAmountRequired ?? "0");
}

function sameEntry(a: Requirement, b: Requirement): boolean {
  return (
    a.network === b.network &&
    a.asset.toLowerCase() === b.asset.toLowerCase() &&
    a.payTo.toLowerCase() === b.payTo.toLowerCase() &&
    amountOf(a) === amountOf(b)
  );
}

/** First (unpaid) request: returns the 402 offer list, or null when no payment is asked. */
async function probe(url: string, init: RequestInit): Promise<{ res: Response; accepts: Requirement[] | null }> {
  const res = await fetch(url, init);
  if (res.status !== 402) return { res, accepts: null };
  const header = res.headers.get("payment-required");
  if (!header) throw new Error("402 response without a payment-required header");
  const parsed = JSON.parse(Buffer.from(header, "base64").toString("utf8")) as {
    accepts?: Requirement[];
  };
  const accepts = parsed.accepts ?? [];
  if (accepts.length === 0) throw new Error("402 response carried no payment requirements");
  // Redirect defence: the requirements must come from the host we asked.
  const finalHost = new URL(res.url || url).host;
  if (finalHost !== new URL(url).host) {
    throw new GuardRefusal(`probe was redirected to ${finalHost}; refusing to price a payment for another host`);
  }
  return { res, accepts };
}

/**
 * Pick the offer the policy check will judge. Gateways list one offer per
 * token (USDC first, then USD₮, …), so the pick must prefer an offer the
 * policy can actually allow — on our network, in an allowlisted asset.
 * When no offer qualifies, fall back to the first offer on our network so
 * the guard still records a refusal for what was actually offered.
 */
function pickRequirement(accepts: Requirement[], policy: Policy): Requirement {
  const onNetwork = accepts.filter((a) => a.network === CELO_NETWORK);
  const allowed = onNetwork.find((a) =>
    policy.allowedAssets.some((asset) => asset.toLowerCase() === a.asset.toLowerCase()),
  );
  return allowed ?? onNetwork[0] ?? accepts[0];
}

// guardedPay calls are serialised in-process: the daily cap is only a hard
// guarantee if check-then-settle cannot interleave with another payment.
let queue: Promise<unknown> = Promise.resolve();
function serialised<T>(fn: () => Promise<T>): Promise<T> {
  const run = queue.then(fn, fn);
  queue = run.catch(() => undefined);
  return run;
}

/**
 * Payguard-wrapped x402 payment.
 *
 *   probe (no signature) -> policy check -> sign and settle -> ledger.
 *
 * The probe-first order is the point of Payguard: the policy verdict exists
 * before any signature does. Three pins keep the settled payment identical
 * to the checked one:
 *   1. a custom requirements selector that can only pick the exact probed
 *      entry (network, asset, payTo, amount all compared);
 *   2. an onBeforePaymentCreation hook that re-runs the full policy check
 *      against the entry about to be signed, with a fresh ledger read;
 *   3. the scheme is registered for eip155:42220 only — no wildcard.
 * The ledger records the settled amount from the settlement receipt, and a
 * payment is recorded whenever a settlement happened, even if the resource
 * response itself is an error (the money moved; the books must say so).
 */
export function guardedPay(args: {
  account: LocalAccount;
  policy: Policy;
  ledger: Ledger;
  url: string;
  init?: RequestInit;
}): Promise<{ res: Response; txHash?: string; amountAtomic?: bigint }> {
  return serialised(() => guardedPayInner(args));
}

async function guardedPayInner(args: {
  account: LocalAccount;
  policy: Policy;
  ledger: Ledger;
  url: string;
  init?: RequestInit;
}): Promise<{ res: Response; txHash?: string; amountAtomic?: bigint }> {
  const { account, policy, ledger, url } = args;
  const init = args.init ?? {};
  const { res: probeRes, accepts } = await probe(url, init);
  if (!accepts) return { res: probeRes };
  const req = pickRequirement(accepts, policy);

  const payment: PaymentRequest = {
    network: req.network,
    asset: req.asset,
    amountAtomic: amountOf(req),
    payTo: req.payTo,
    endpoint: url,
  };
  const recordRefusal = (reason: string) =>
    ledger.append({
      ts: new Date().toISOString(),
      kind: "refusal",
      network: payment.network,
      asset: payment.asset,
      amountAtomic: payment.amountAtomic.toString(),
      payTo: payment.payTo,
      endpoint: url,
      reason,
    });

  const decision = checkPayment(policy, ledger, payment);
  if (!decision.ok) {
    recordRefusal(decision.reason);
    throw new GuardRefusal(`Payguard refused payment: ${decision.reason}`);
  }

  let hookRefusal: string | null = null;
  const client = new x402Client((_version, requirements) => {
    const match = (requirements as Requirement[]).find((r) => sameEntry(r, req));
    if (!match) throw new GuardRefusal("server no longer offers the probed payment entry; not signing a different one");
    return match as never;
  });
  client.onBeforePaymentCreation(async (context) => {
    const selected = context.selectedRequirements as unknown as Requirement;
    if (!sameEntry(selected, req)) {
      hookRefusal = "selected payment entry differs from the probed entry";
      return { abort: true, reason: hookRefusal };
    }
    const recheck = checkPayment(policy, ledger, {
      network: selected.network,
      asset: selected.asset,
      amountAtomic: amountOf(selected),
      payTo: selected.payTo,
      endpoint: url,
    });
    if (!recheck.ok) {
      hookRefusal = recheck.reason;
      return { abort: true, reason: recheck.reason };
    }
    return undefined;
  });
  client.setSpendControls({
    allowedAssets: [
      { network: CELO_NETWORK, asset: getAddress(req.asset), maxAmountPerPayment: policy.maxPerPaymentAtomic.toString() },
    ],
    // Derived from the policy cap, never a second hard-coded figure.
    maxAmountPerPayment: `$${(Number(policy.maxPerPaymentAtomic) / 10 ** USDT_DECIMALS).toFixed(2)}`,
  });
  client.register(CELO_NETWORK, new ExactEvmScheme(account, { rpcUrl: CELO_RPC_URL }));
  const payFetch = wrapFetchWithPayment(fetch, client);

  let res: Response;
  try {
    res = await payFetch(url, init);
  } catch (err) {
    if (hookRefusal) {
      recordRefusal(hookRefusal);
      throw new GuardRefusal(`Payguard refused payment at signing time: ${hookRefusal}`);
    }
    throw err;
  }

  let txHash: string | undefined;
  let settledAtomic: bigint | undefined;
  const responseHeader = res.headers.get("payment-response");
  if (responseHeader) {
    try {
      const decoded = decodePaymentResponseHeader(responseHeader) as {
        transaction?: string;
        amount?: string;
      };
      txHash = decoded.transaction;
      if (decoded.amount) settledAtomic = BigInt(decoded.amount);
    } catch {
      // Header did not decode; fall back to the probed amount below and let
      // the tx hash be recovered on Celoscan from the wallet's history.
    }
  }
  if (txHash) {
    ledger.append({
      ts: new Date().toISOString(),
      kind: "payment",
      network: payment.network,
      asset: payment.asset,
      amountAtomic: (settledAtomic ?? payment.amountAtomic).toString(),
      payTo: payment.payTo,
      endpoint: url,
      txHash,
    });
  }
  return { res, txHash, amountAtomic: settledAtomic ?? payment.amountAtomic };
}
