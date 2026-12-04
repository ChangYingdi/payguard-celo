import { existsSync, readFileSync } from "node:fs";
import type { LocalAccount } from "viem/accounts";
import { mnemonicToAccount, privateKeyToAccount } from "viem/accounts";

/**
 * Loads the agent's signing account from a wallet file OUTSIDE this repo.
 * The file is either {"privateKey": "0x..."} or {"mnemonic": "..."} (plus an
 * "address" field that is cross-checked when present). The key never enters
 * the repo, the ledger, or any log line.
 */
export function loadAccount(): LocalAccount {
  const path = process.env.WALLET_FILE;
  if (!path) throw new Error("WALLET_FILE is not set (see .env.example).");
  if (!existsSync(path)) throw new Error(`WALLET_FILE does not exist: ${path}`);
  const raw = JSON.parse(readFileSync(path, "utf8")) as {
    privateKey?: string;
    mnemonic?: string;
    address?: string;
  };
  let account: LocalAccount;
  if (raw.privateKey) {
    account = privateKeyToAccount(raw.privateKey as `0x${string}`);
  } else if (raw.mnemonic) {
    account = mnemonicToAccount(raw.mnemonic);
  } else {
    throw new Error("Wallet file has neither privateKey nor mnemonic.");
  }
  if (raw.address && raw.address.toLowerCase() !== account.address.toLowerCase()) {
    throw new Error("Wallet file address does not match the derived account address.");
  }
  return account;
}
