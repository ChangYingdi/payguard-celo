import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  CELO,
  createClient,
  deserializeSession,
  serializeSession,
  signerFromPrivateKey,
  type Session,
  type Wallet,
} from "@altananetwork/sdk";
import { encodeFunctionData, erc20Abi, type Hex } from "viem";
import { loadEnv, USDT } from "./config.js";
import { loadAccount } from "./wallet.js";

/**
 * Altana track: Payguard's policy, enforced onchain by somebody else.
 *
 * The owner (admin key, held outside this repo) owns an Altana smart agentic
 * wallet and grants the agent a session key whose permissions mirror the
 * Payguard policy: it may call only the USD₮ contract, it may spend at most
 * $0.20 of USD₮ per day, and it expires. The account contract's validator
 * enforces those limits on every action — the agent's own guard is no longer
 * the only line of defence. The admin key never ships with the agent; the
 * session key is all the agent process ever holds.
 *
 * Subcommands:
 *   address  print the smart wallet address (counterfactual; fund it first)
 *   quote    price the grant without signing or sending anything
 *   grant    grant the session (first grant also activates the wallet and
 *            pays the one-time Keystore registration fee, twice on a fresh
 *            wallet: admin key + session key)
 *   demo     the session key moves 0.05 USD₮ from the smart wallet to the
 *            operator address — inside its caps, enforced onchain
 *   revoke   admin revokes the session key everywhere
 *
 * The project's ERC-8004 identity is registered separately (register8004.ts),
 * so the client's automatic agent identity is disabled here.
 */

const SESSION_PATH = resolve(process.cwd(), "data/altana-session.json");
const DAILY_CAP_ATOMIC = 200_000n; // $0.20 of USD₮ (6 decimals) — mirrors demoPolicy
const EXPIRY_SECONDS = 14 * 24 * 60 * 60; // covers the judging window

function keyFilePrivateKey(envName: string): Hex {
  const path = process.env[envName];
  if (!path) throw new Error(`${envName} is not set (see .env.example).`);
  if (!existsSync(path)) throw new Error(`${envName} does not exist: ${path}`);
  const raw = JSON.parse(readFileSync(path, "utf8")) as { privateKey?: string };
  if (!raw.privateKey) throw new Error(`${envName} has no privateKey field.`);
  return raw.privateKey as Hex;
}

loadEnv();
const admin = signerFromPrivateKey(keyFilePrivateKey("ALTANA_ADMIN_FILE"));
const sessionSigner = signerFromPrivateKey(keyFilePrivateKey("ALTANA_SESSION_KEY_FILE"));
const client = createClient({ chains: [CELO], agentIdentity: false });

const wallet: Wallet = await client.createWallet({ signer: admin });

const permissions = {
  calls: [{ to: USDT as `0x${string}` }],
  spend: [{ limit: DAILY_CAP_ATOMIC, period: "day" as const, token: USDT as `0x${string}` }],
};

function grantArgs() {
  return {
    wallet,
    signer: admin,
    permissions,
    expiry: Math.floor(Date.now() / 1000) + EXPIRY_SECONDS,
    sessionSigner,
    x402Tokens: [USDT as `0x${string}`],
  };
}

function loadSession(): Session {
  if (!existsSync(SESSION_PATH)) throw new Error("no saved session; run `npm run altana grant` first");
  return deserializeSession(JSON.parse(readFileSync(SESSION_PATH, "utf8")), sessionSigner);
}

/** JSON.stringify that survives BigInt fields (SDK quotes carry them). */
function stringifySafe(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) => (typeof v === "bigint" ? v.toString() : v), 2);
}

const cmd = process.argv[2] ?? "address";

if (cmd === "address") {
  console.log(`admin (owner) address:  ${admin.address}`);
  console.log(`smart wallet address:   ${wallet.address}`);
  console.log("fund the SMART WALLET address with CELO before `grant` (first grant pays");
  console.log("the Keystore registration fee twice, plus relay fees), and with USD₮ before `demo`.");
} else if (cmd === "quote") {
  const quote = await client.quoteGrantSession(grantArgs());
  console.log(stringifySafe(quote));
} else if (cmd === "grant") {
  const result = await client.grantSession(grantArgs());
  console.log(`grant status: ${result.status}`);
  if (result.transactionHash) console.log(`grant tx: ${result.transactionHash}`);
  console.log(`celoscan: https://celoscan.io/tx/${result.transactionHash}`);
  if (result.status !== "granted") {
    console.error(`grant did not complete: ${stringifySafe(result.legs ?? result)}`);
    process.exit(1);
  }
  mkdirSync(resolve(process.cwd(), "data"), { recursive: true });
  // serializeSession is JSON-safe and carries no secret; the session private
  // key stays in ALTANA_SESSION_KEY_FILE outside the repo.
  writeFileSync(SESSION_PATH, JSON.stringify(serializeSession(result), null, 2) + "\n");
  console.log(`session saved to ${SESSION_PATH} (public part only)`);
  console.log(`session key valid until ${new Date(result.expiry * 1000).toISOString()}`);
} else if (cmd === "demo") {
  const session = loadSession();
  const operator = loadAccount(); // the operator EOA receives the demo transfer
  const data = encodeFunctionData({
    abi: erc20Abi,
    functionName: "transfer",
    args: [operator.address, 50_000n], // 0.05 USD₮, inside the $0.20/day cap
  });
  const result = await client.execute({
    session,
    calls: [{ to: USDT as `0x${string}`, data, value: 0n }],
  });
  console.log(`execute status: ${result.status}`);
  if (result.transactionHash) {
    console.log(`tx: ${result.transactionHash}`);
    console.log(`celoscan: https://celoscan.io/tx/${result.transactionHash}`);
  }
  if (result.status !== "CONFIRMED") process.exit(1);
} else if (cmd === "revoke") {
  const session = loadSession();
  const result = await client.revokeSession({ wallet, signer: admin, session });
  console.log(`revoke status: ${result.status}`);
  if (result.transactionHash) console.log(`tx: ${result.transactionHash}`);
} else {
  console.error(`unknown subcommand: ${cmd} (want address|quote|grant|demo|revoke)`);
  process.exit(1);
}
