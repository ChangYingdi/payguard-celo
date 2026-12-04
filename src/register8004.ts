import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { toDataSuffix, verifyTx } from "@celo/attribution-tags";
import {
  concat,
  createPublicClient,
  createWalletClient,
  encodeFunctionData,
  http,
  parseEventLogs,
  type Hex,
} from "viem";
import { celo } from "viem/chains";
import { attributionCode, CELO_RPC_URL, IDENTITY_REGISTRY, loadEnv } from "./config.js";
import { loadAccount } from "./wallet.js";

/**
 * ERC-8004 registration, two phases (per docs.celo.org):
 *   1. register(agentURI) with a registration file that has no `registrations`
 *      entry yet; read the agentId from the Registered event (never from the
 *      simulated return value — it can be raced).
 *   2. setAgentURI(agentId, uri) pointing at the completed file.
 * Both transactions carry the ERC-8021 attribution suffix, appended to the
 * calldata by hand so the tag is visible in the code path.
 *
 * Crash safety: the tx hash is written to data/agent8004.json (atomically,
 * tmp + rename) the moment the transaction is sent, before waiting for the
 * receipt. A rerun resumes from the recorded hash instead of registering a
 * second agent. The run stops if the attribution tag is not verifiable
 * onchain, and the MAX_COST_CELO bound below is enforced as a real fee cap
 * on the transaction, not just an estimate.
 */

const REGISTRY_ABI = [
  {
    type: "function",
    name: "register",
    stateMutability: "nonpayable",
    inputs: [{ name: "agentURI", type: "string" }],
    outputs: [{ type: "uint256" }],
  },
  {
    type: "function",
    name: "setAgentURI",
    stateMutability: "nonpayable",
    inputs: [
      { name: "agentId", type: "uint256" },
      { name: "newURI", type: "string" },
    ],
    outputs: [],
  },
  {
    type: "event",
    name: "Registered",
    inputs: [
      { name: "agentId", type: "uint256", indexed: true },
      { name: "agentURI", type: "string", indexed: false },
      { name: "owner", type: "address", indexed: true },
    ],
  },
] as const;

interface State {
  agentId?: string;
  registerTx?: string;
  setUriTx?: string;
}

const STATE_PATH = resolve(process.cwd(), "data/agent8004.json");
// Hard per-transaction fee cap, enforced via maxFeePerGas in sendTagged.
// Sized from live chain conditions (2026-12-05): gasPrice ~200 Gwei and
// register() estimates ~768k gas, i.e. ~0.184 CELO per tx — the previous
// 0.05 cap derived a maxFeePerGas (~54 Gwei) below the going gasPrice and
// would have stopped every send. 0.5 CELO (~$0.03) leaves ~2.5x headroom
// over the current estimate while still bounding a runaway fee: it is a
// ceiling on one registration tx, not a budget.
const MAX_COST_CELO = 0.5;

function saveState(state: State): void {
  const tmp = `${STATE_PATH}.tmp`;
  writeFileSync(tmp, JSON.stringify(state, null, 2) + "\n");
  renameSync(tmp, STATE_PATH);
}

function registrationFile(agentId?: string): Record<string, unknown> {
  const file: Record<string, unknown> = {
    type: "https://eips.ethereum.org/EIPS/eip-8004#registration-v1",
    name: "Payguard",
    description:
      "Pre-payment policy guard for AI agents on Celo. Before Payguard signs any x402 payment it checks the asset and payee against an allowlist, enforces per-payment and daily caps, and writes the outcome to an append-only spend ledger. Demo job: buys a Celo market snapshot (X post search on Buy) for its owner under a $0.05 per-payment / $0.20 per-day cap.",
    services: [{ name: "web", endpoint: "https://github.com/ChangYingdi/payguard-celo" }],
    x402Support: true,
    active: true,
    supportedTrust: ["reputation"],
  };
  if (agentId !== undefined) {
    file.registrations = [{ agentId: Number(agentId), agentRegistry: `eip155:42220:${IDENTITY_REGISTRY}` }];
  }
  return file;
}

function toDataUri(file: Record<string, unknown>): string {
  return `data:application/json;base64,${Buffer.from(JSON.stringify(file)).toString("base64")}`;
}

loadEnv();
const code = attributionCode();
const suffix = toDataSuffix(code) as Hex;
const account = loadAccount();
const publicClient = createPublicClient({ chain: celo, transport: http(CELO_RPC_URL) });
const walletClient = createWalletClient({ account, chain: celo, transport: http(CELO_RPC_URL) });

mkdirSync(resolve(process.cwd(), "data"), { recursive: true });
const state: State = existsSync(STATE_PATH) ? JSON.parse(readFileSync(STATE_PATH, "utf8")) : {};

/** Sends a tagged call; records the hash via onSent BEFORE waiting for the receipt. */
async function sendTagged(data: Hex, label: string, onSent: (hash: Hex) => void): Promise<Hex> {
  const tagged = concat([data, suffix]);
  const estimate = await publicClient.estimateGas({ account: account.address, to: IDENTITY_REGISTRY, data: tagged });
  const gas = (estimate * 120n) / 100n + 1n; // 20% headroom so state drift does not burn the tx
  const gasPrice = await publicClient.getGasPrice();
  const maxFeePerGas = (BigInt(Math.floor(MAX_COST_CELO * 1e18)) / gas) as bigint;
  if (maxFeePerGas < gasPrice) {
    throw new Error(
      `${label}: cannot fit the ${MAX_COST_CELO} CELO cost bound (needs gas ${gas} at price ${gasPrice}); stopping before sending.`,
    );
  }
  console.log(`${label}: gas limit ${gas}, fee cap ${maxFeePerGas} wei (worst case ≤ ${MAX_COST_CELO} CELO)`);
  const hash = await walletClient.sendTransaction({ to: IDENTITY_REGISTRY, data: tagged, gas, maxFeePerGas });
  onSent(hash);
  const receipt = await publicClient.waitForTransactionReceipt({ hash });
  if (receipt.status !== "success") throw new Error(`${label}: transaction reverted: ${hash}`);
  const check = await verifyTx({ client: publicClient, hash });
  console.log(`${label}: tx ${hash}`);
  console.log(`${label}: celoscan https://celoscan.io/tx/${hash}`);
  if (!check || !check.codes.includes(code)) {
    throw new Error(
      `${label}: attribution code ${code} NOT verifiable onchain (verifyTx returned ${JSON.stringify(check)}). ` +
        "Stopping: hackathon rules only count tagged transactions.",
    );
  }
  console.log(`${label}: attribution verified onchain: ${JSON.stringify(check.codes)}`);
  return hash;
}

if (state.agentId === undefined) {
  if (!state.registerTx) {
    const uri = toDataUri(registrationFile());
    const data = encodeFunctionData({ abi: REGISTRY_ABI, functionName: "register", args: [uri] });
    await sendTagged(data, "register", (hash) => {
      state.registerTx = hash;
      saveState(state);
    });
  } else {
    console.log(`register: resuming from recorded tx ${state.registerTx}`);
    const receipt = await publicClient.waitForTransactionReceipt({ hash: state.registerTx as Hex });
    if (receipt.status !== "success") throw new Error(`recorded register tx reverted: ${state.registerTx}`);
  }
  const receipt = await publicClient.getTransactionReceipt({ hash: state.registerTx as Hex });
  const events = parseEventLogs({ abi: REGISTRY_ABI, logs: receipt.logs, eventName: "Registered" });
  if (events.length === 0) throw new Error("Registered event not found in receipt; cannot learn agentId safely.");
  state.agentId = events[0].args.agentId.toString();
  saveState(state);
  console.log(`agentId: ${state.agentId}`);
}

if (!state.setUriTx) {
  const uri = toDataUri(registrationFile(state.agentId));
  const data = encodeFunctionData({
    abi: REGISTRY_ABI,
    functionName: "setAgentURI",
    args: [BigInt(state.agentId), uri],
  });
  await sendTagged(data, "setAgentURI", (hash) => {
    state.setUriTx = hash;
    saveState(state);
  });
}

console.log(`done. agent page: https://8004scan.io/agents/celo/${state.agentId}`);
