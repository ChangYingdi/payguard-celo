import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

/** Celo mainnet. */
export const CELO_CHAIN_ID = 42220;
export const CELO_NETWORK = "eip155:42220" as const;
// loadEnv() must run BEFORE CELO_RPC_URL is read: this const is evaluated
// once at module import, so without the call here a CELO_RPC_URL override
// in .env would never take effect (importers only call loadEnv() after
// config.js has already been evaluated). loadEnv is a hoisted function
// declaration and is idempotent, so the explicit calls in entry points
// remain harmless. Shell-set variables still win (loadEnv never overrides).
loadEnv();
export const CELO_RPC_URL = process.env.CELO_RPC_URL ?? "https://forno.celo.org";

/** ERC-8004 Identity Registry on Celo mainnet (docs.celo.org, verified 2026-12-05). */
export const IDENTITY_REGISTRY = "0x8004A169FB4a3325136EB29fA0ceB6D2e539a432" as const;

/**
 * USD₮ on Celo mainnet: 6 decimals, EIP-712 domain name "Tether USD" v1.
 * Beware the 18-decimal fee-currency adapter with the same name/symbol; only this address is used.
 */
export const USDT = "0x48065fbBE25f71C9282ddf5e1cD6D6A887483D5e" as const;
export const USDT_DECIMALS = 6;

/** Buy (usebuy.ai) gateway — the marketplace the demo job buys from. */
export const BUY_GATEWAY = "https://gateway.usebuy.ai";
export const X_SEARCH_PATH = "/v1/social/x/posts/search";

/** Minimal .env loader (KEY=VALUE lines), no dependency. */
export function loadEnv(): void {
  const path = resolve(process.cwd(), ".env");
  if (!existsSync(path)) return;
  for (const line of readFileSync(path, "utf8").split("\n")) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2];
  }
}

/**
 * ERC-8021 attribution code. Hackathons usually assign one at registration
 * (often derived from the GitHub repo). Until the assigned code is confirmed,
 * ATTRIBUTION_CODE must stay a local placeholder and no tagged tx is sent.
 */
export function attributionCode(): string {
  const code = process.env.ATTRIBUTION_CODE ?? "";
  if (!/^[a-z0-9_]{1,32}$/.test(code)) {
    throw new Error(
      "ATTRIBUTION_CODE missing or invalid (want 1-32 chars of [a-z0-9_]). " +
        "Set it in .env to the code assigned at hackathon registration before sending transactions.",
    );
  }
  return code;
}
