import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { BUY_GATEWAY, loadEnv, USDT, USDT_DECIMALS, X_SEARCH_PATH } from "./config.js";
import { demoPolicy, Ledger } from "./guard.js";
import { guardedPay } from "./pay.js";
import { loadAccount } from "./wallet.js";

/**
 * The demo job — a real task for a named user.
 *
 * Yingdi Chang (independent builder, Jining, China) tracks the Celo ecosystem
 * and wants a snapshot of what people are posting about Celo on X today.
 * Payguard buys that snapshot from Buy (usebuy.ai) over x402: the price is
 * probed first, the guard checks it against the policy, and only then is the
 * payment signed. The settled payment and its tx hash land in the ledger.
 */

loadEnv();
const account = loadAccount();
const ledgerPath = resolve(process.cwd(), "data/ledger.jsonl");
const ledger = new Ledger(ledgerPath);
const policy = demoPolicy(USDT);

const url = BUY_GATEWAY + X_SEARCH_PATH;
console.log(`job: X post search for "celo" via ${url}`);
console.log(`guard: max $${((Number(policy.maxPerPaymentAtomic) / 10 ** USDT_DECIMALS)).toFixed(2)}/payment, $${((Number(policy.maxPerDayAtomic) / 10 ** USDT_DECIMALS)).toFixed(2)}/day, hosts ${policy.allowedHosts.join(",")}`);

const { res, txHash, amountAtomic } = await guardedPay({
  account,
  policy,
  ledger,
  url,
  init: {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ query: "celo" }),
  },
});

if (!res.ok) {
  console.error(`job failed: HTTP ${res.status}: ${(await res.text()).slice(0, 400)}`);
  process.exit(1);
}

const raw = await res.text();
mkdirSync(resolve(process.cwd(), "data"), { recursive: true });
const stamp = new Date().toISOString();
const rawPath = resolve(process.cwd(), `data/x-search-${stamp.slice(0, 10)}.json`);
writeFileSync(rawPath, raw);

let count = "unknown";
try {
  const parsed = JSON.parse(raw) as unknown;
  const arr = Array.isArray(parsed)
    ? parsed
    : Array.isArray((parsed as { data?: unknown[] }).data)
      ? (parsed as { data: unknown[] }).data
      : Array.isArray((parsed as { results?: unknown[] }).results)
        ? (parsed as { results: unknown[] }).results
        : null;
  if (arr) count = String(arr.length);
} catch {
  // Non-JSON payload: the raw file is the evidence; the brief says so.
}

const brief = [
  `# Celo market snapshot — ${stamp.slice(0, 10)}`,
  ``,
  `Bought by Payguard for Yingdi Chang via x402 on Celo mainnet.`,
  ``,
  `- Query: "celo" (X post search, Buy gateway)`,
  `- Paid: ${amountAtomic !== undefined ? `$${((Number(amountAtomic) / 10 ** USDT_DECIMALS)).toFixed(6)} USD₮` : "see ledger"}`,
  `- Settlement tx: ${txHash ?? "see ledger / Celoscan"}`,
  `- Results returned: ${count}`,
  `- Raw response: ${rawPath.split("/").pop()}`,
  ``,
].join("\n");
const briefPath = resolve(process.cwd(), `data/brief-${stamp.slice(0, 10)}.md`);
writeFileSync(briefPath, brief);
console.log(brief);
console.log(`ledger: ${ledgerPath}`);
