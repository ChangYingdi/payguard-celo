# Payguard

**A pre-payment policy guard for AI agents, on Celo.**

An agent that can pay can also be made to overpay, pay the wrong party, or pay
for the wrong thing. Payguard sits between the agent and its wallet and makes
every payment pass a policy check *before anything is signed*:

1. **Probe first.** The x402 price is read from the server's `402` response
   without signing anything.
2. **Policy check.** Asset and network allowlist, payee-host allowlist,
   per-payment cap, and a daily cap computed from the spend ledger.
3. **Sign only on approval.** Approved payments settle on Celo mainnet over
   x402 (EIP-3009, facilitator-paid gas). Refusals are recorded with the
   reason, so a blocked payment is auditable, not silent.
4. **Append-only ledger.** Every settled payment and every refusal lands in
   `data/ledger.jsonl` with amount, payee, endpoint, and settlement tx hash.

## The demo job

A real task for a named user: **Yingdi Chang**, an independent builder in
Jining, China, tracks the Celo ecosystem and wants a snapshot of what people
are posting about Celo today. Payguard buys that snapshot from
[Buy](https://usebuy.ai) (live Celo chain data from Chainstack,
$0.01 in USD₮ per call; the gateway's social-search endpoints were
retired or upstream-exhausted at run time) under a policy of
**$0.05 per payment / $0.20 per day, USD₮ on Celo mainnet, Buy gateway only** —
then writes the brief to `data/brief-<date>.md`.

The same guard design also drives the project's web sign-in: the agent signs
in to a regular website through [Agent Vault](https://agentvault.io), filling
the login form with a mock token so it never sees the real password. The
step-by-step runbook is in
[docs/agent-vault-runbook.md](docs/agent-vault-runbook.md); the sign-in runs
once the account holder has stored a credential and authorised the connection
in the Agent Vault dashboard. Card checkout is optional for the track and is
not used — no real card is involved.

## Identity

Payguard registers on **ERC-8004** (Celo mainnet Identity Registry
`0x8004A169FB4a3325136EB29fA0ceB6D2e539a432`), and every transaction the
project sends carries its **ERC-8021 attribution tag** (appended to the
calldata with `@celo/attribution-tags` and verified onchain after each send —
the registration script stops if the tag does not verify).

- Agent wallet: `0xbD84b3E6Db88E10FaC5240bB40AA9cb0Cf08f084`

**Run status (updated as steps complete):** code and policy tests are done;
the onchain steps — ERC-8004 registration, the guarded x402 purchase, and the
Agent Vault sign-in — run during the hackathon window, and their transaction
hashes and the 8004scan agent link replace this paragraph in the submitted
version of this README.

## Layout

| File | What it is |
|---|---|
| `src/guard.ts` | The policy engine: allowlists, caps, ledger, `checkPayment` |
| `src/pay.ts` | Probe → check → sign/settle x402 flow (`guardedPay`) |
| `src/agent.ts` | The demo job (buys the Celo X-search snapshot) |
| `src/register8004.ts` | Two-phase ERC-8004 registration with attribution tag |
| `src/balances.ts` | CELO / USD₮ balance check |
| `src/wallet.ts` | Loads the signing key from a file **outside** the repo |
| `test/guard.test.ts` | Policy unit tests (caps, daily limit, allowlists) |

## Run it

```bash
npm install
cp .env.example .env   # set WALLET_FILE and ATTRIBUTION_CODE
npm test               # policy unit tests
npm run balances       # check faucet funds landed
npm run register       # ERC-8004 registration (two tagged transactions)
npm run job            # the guarded x402 purchase + brief
```

The wallet key is never read from the repo: `WALLET_FILE` points at a JSON
file (`{"privateKey": …}` or `{"mnemonic": …}`) kept outside the tree, and
`.env` is git-ignored.

## Notes on cost

The demo runs on faucet funds (0.25 CELO + 0.10 USD₮ from the hackathon
FaucetDrops). Registration gas is estimated before sending and the script
stops if it ever exceeds a 0.05 CELO sanity bound. The x402 buyer pays no gas;
the facilitator covers settlement gas.

## Built for

Loops House **Agents Open for Business** (Celo), December 2026 — Agent Vault
track, with the ERC-8004 identity and attribution requirements shared by all
tracks.

The Altana track variant lives in `src/altana.ts`: the same policy, enforced
by the Altana account contract instead of the agent's own code. The wallet's
owner grants the agent a session key that may call only the USD₮ contract,
may spend at most $0.20 of USD₮ per day (fixed UTC windows), and expires in
14 days; the one-time Keystore registration fee is paid in CELO when the key
is granted. The agent process holds only the session key — the owner's admin
key never ships with it — and the grant is revocable in one admin action.
