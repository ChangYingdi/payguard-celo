import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { BUY_GATEWAY, JOB_PATH, loadEnv, USDT, USDT_DECIMALS } from "./config.js";
import { demoPolicy, Ledger } from "./guard.js";
import { guardedPay } from "./pay.js";
import { loadAccount } from "./wallet.js";

/**
 * The demo job — a real task for a named user.
 *
 * Yingdi Chang (independent builder, Jining, China) tracks the Celo ecosystem
 * and wants a snapshot of what people are posting about Celo today.
 * Payguard buys that snapshot from Buy (usebuy.ai) over x402: the price is
 * probed first, the guard checks it against the policy, and only then is the
 * payment signed. The settled payment and its tx hash land in the ledger.
 *
 * The snapshot source is live Celo chain data bought from Chainstack
 * through the same gateway: the gateway's social-search endpoints were
 * retired or upstream-exhausted at run time (see JOB_PATH in config.ts
 * for the full history), and current chain state is the ecosystem
 * snapshot the job falls back to — same guard, same gateway, same caps.
 */

loadEnv();
const account = loadAccount();
const ledgerPath = resolve(process.cwd(), "data/ledger.jsonl");
const ledger = new Ledger(ledgerPath);
const policy = demoPolicy(USDT);

const url = BUY_GATEWAY + JOB_PATH;
console.log(`job: live Celo chain snapshot (eth_chainId + eth_blockNumber) via ${url}`);
console.log(`guard: max $${((Number(policy.maxPerPaymentAtomic) / 10 ** USDT_DECIMALS)).toFixed(2)}/payment, $${((Number(policy.maxPerDayAtomic) / 10 ** USDT_DECIMALS)).toFixed(2)}/day, hosts ${policy.allowedHosts.join(",")}`);

const { res, txHash, amountAtomic } = await guardedPay({
  account,
  policy,
  ledger,
  url,
  init: {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify([
      { jsonrpc: "2.0", id: 1, method: "eth_chainId", params: [] },
      { jsonrpc: "2.0", id: 2, method: "eth_blockNumber", params: [] },
    ]),
  },
});

if (!res.ok) {
  console.error(`job failed: HTTP ${res.status}: ${(await res.text()).slice(0, 400)}`);
  process.exit(1);
}

const raw = await res.text();
mkdirSync(resolve(process.cwd(), "data"), { recursive: true });
const stamp = new Date().toISOString();
const rawPath = resolve(process.cwd(), `data/snapshot-${stamp.slice(0, 10)}.json`);
writeFileSync(rawPath, raw);

let blockLine = "unknown";
try {
  const parsed = JSON.parse(raw) as unknown;
  const responses = Array.isArray(parsed) ? parsed : [parsed];
  const block = responses.find(
    (r): r is { result: string } =>
      r !== null && typeof r === "object" && (r as { id?: unknown }).id === 2 && typeof (r as { result?: unknown }).result === "string",
  );
  if (block) blockLine = `${parseInt(block.result, 16)} (hex ${block.result})`;
} catch {
  // Non-JSON payload: the raw file is the evidence; the brief says so.
}

const brief = [
  `# Celo chain snapshot — ${stamp.slice(0, 10)}`,
  ``,
  `Bought by Payguard for Yingdi Chang via x402 on Celo mainnet.`,
  ``,
  `- Data: eth_chainId + eth_blockNumber (Chainstack RPC via Buy gateway)`,
  `- Celo block height at purchase: ${blockLine}`,
  `- Paid: ${amountAtomic !== undefined ? `$${((Number(amountAtomic) / 10 ** USDT_DECIMALS)).toFixed(6)} USD₮` : "see ledger"}`,
  `- Settlement tx: ${txHash ?? "see ledger / Celoscan"}`,
  `- Raw response: ${rawPath.split("/").pop()}`,
  ``,
].join("\n");
const briefPath = resolve(process.cwd(), `data/brief-${stamp.slice(0, 10)}.md`);
writeFileSync(briefPath, brief);
console.log(brief);
console.log(`ledger: ${ledgerPath}`);
