import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { checkPayment, demoPolicy, Ledger, type PaymentRequest } from "../src/guard.js";

const USDT = "0x48065fbBE25f71C9282ddf5e1cD6D6A887483D5e";
const URL_OK = "https://gateway.usebuy.ai/chainstack/celo";

function tempLedger(): { ledger: Ledger; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), "payguard-test-"));
  return { ledger: new Ledger(join(dir, "ledger.jsonl")), cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

function req(overrides: Partial<PaymentRequest> = {}): PaymentRequest {
  return {
    network: "eip155:42220",
    asset: USDT,
    amountAtomic: 4_000n, // $0.004 — a small in-policy amount (live search costs $0.005)
    payTo: "0x0000000000000000000000000000000000000001",
    endpoint: URL_OK,
    ...overrides,
  };
}

test("a normal in-policy payment passes", () => {
  const { ledger, cleanup } = tempLedger();
  try {
    assert.equal(checkPayment(demoPolicy(USDT), ledger, req()).ok, true);
  } finally {
    cleanup();
  }
});

test("per-payment cap refuses an oversized payment", () => {
  const { ledger, cleanup } = tempLedger();
  try {
    const d = checkPayment(demoPolicy(USDT), ledger, req({ amountAtomic: 60_000n }));
    assert.equal(d.ok, false);
    if (!d.ok) assert.match(d.reason, /per-payment cap/);
  } finally {
    cleanup();
  }
});

test("daily cap counts settled payments from the ledger, not refusals", () => {
  const { ledger, cleanup } = tempLedger();
  try {
    const today = new Date().toISOString().slice(0, 10);
    for (let i = 0; i < 4; i++) {
      ledger.append({
        ts: `${today}T0${i}:00:00.000Z`,
        kind: "payment",
        network: "eip155:42220",
        asset: USDT,
        amountAtomic: "45000",
        payTo: "0x0000000000000000000000000000000000000001",
        endpoint: URL_OK,
      });
    }
    ledger.append({
      ts: `${today}T05:00:00.000Z`,
      kind: "refusal",
      network: "eip155:42220",
      asset: USDT,
      amountAtomic: "999999",
      payTo: "0x0000000000000000000000000000000000000001",
      endpoint: URL_OK,
      reason: "test",
    });
    // 4 x $0.045 = $0.18 settled; one more $0.004 fits, $0.03 does not.
    assert.equal(checkPayment(demoPolicy(USDT), ledger, req()).ok, true);
    const d = checkPayment(demoPolicy(USDT), ledger, req({ amountAtomic: 30_000n }));
    assert.equal(d.ok, false);
    if (!d.ok) assert.match(d.reason, /daily cap/);
  } finally {
    cleanup();
  }
});

test("allowlist refusals: network, asset, host", () => {
  const { ledger, cleanup } = tempLedger();
  try {
    const policy = demoPolicy(USDT);
    assert.equal(checkPayment(policy, ledger, req({ network: "eip155:1" })).ok, false);
    assert.equal(
      checkPayment(policy, ledger, req({ asset: "0xcebA9300f2b948710d2653dD7B07f33A8B32118C" })).ok,
      false,
    );
    assert.equal(checkPayment(policy, ledger, req({ endpoint: "https://evil.example/pay" })).ok, false);
  } finally {
    cleanup();
  }
});

test("zero and negative amounts are refused", () => {
  const { ledger, cleanup } = tempLedger();
  try {
    assert.equal(checkPayment(demoPolicy(USDT), ledger, req({ amountAtomic: 0n })).ok, false);
    assert.equal(checkPayment(demoPolicy(USDT), ledger, req({ amountAtomic: -1n })).ok, false);
  } finally {
    cleanup();
  }
});

test("payTo pin refuses a payee outside the pin, accepts the pinned one", () => {
  const { ledger, cleanup } = tempLedger();
  try {
    const policy = demoPolicy(USDT);
    policy.allowedPayTo = ["0x00000000000000000000000000000000000000AA"];
    const bad = checkPayment(policy, ledger, req({ payTo: "0x0000000000000000000000000000000000000001" }));
    assert.equal(bad.ok, false);
    if (!bad.ok) assert.match(bad.reason, /payTo not allowlisted/);
    // Case-insensitive: the same address in lower case must pass.
    assert.equal(
      checkPayment(policy, ledger, req({ payTo: "0x00000000000000000000000000000000000000aa" })).ok,
      true,
    );
  } finally {
    cleanup();
  }
});
