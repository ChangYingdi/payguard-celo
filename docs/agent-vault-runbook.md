# Agent Vault sign-in runbook

Goal: demonstrate the Agent Vault track requirement — the agent signs in to a
regular website through Agent Vault and never sees the real credential
(loops.house FAQ: sign-in alone meets the track requirement; a card checkout
is optional and is **not** done here).

## One-time setup (account holder only)

1. Register a free account at https://app.agentvault.io (no card required;
   hackathon entrants get 3 months of Plus free).
2. In the dashboard, store the login for the demo target site (an existing
   account of the holder's; the agent never invents credentials).
3. Connect the agent and grant access:
   - Hosted MCP: add `https://mcp.agentvault.io/mcp` to the agent host and
     complete the one-time OAuth browser login; then in the dashboard
     **Connected apps**, choose which login this connection may use and
     **Save access**.
   - Or self-run: create an API key (`av_…`) in the dashboard, set
     `SELF_AGENT_PAY_API_KEY`, `SELF_AGENT_PAY_PROXY_URL=wss://proxy.agentvault.io/v1`,
     `SELF_AGENT_PAY_API_URL=https://api.agentvault.io`, and grant the same
     access under the key's settings.
   (The `@agentvault/mcp` / `@agentvault/playwright` packages are not on npm;
   the dashboard provides the install tarball.)

## Demo run (agent)

Tool sequence (MCP), all inside one proxy session:

1. `get_token_catalog` filtered to the target site → the login's mock token.
2. `open_page` on the site's login page.
3. `fill_login` with the mock token (identifier + password), submit once.
4. If a CAPTCHA / OTP / 3-D Secure challenge appears:
   `request_challenge_handoff` — the holder completes it; the agent never
   tries to solve one.
5. `get_run_report` — read the outcome from the report, not from impressions.
6. `close_session`.

Rules of engagement (from the Agent Vault skill): never ask for or type a
real card number, CVV, or password; never read back a filled value; one
submit only; report results only after reading the run report.

## Evidence to capture for the submission

- Run report summary (signed in as the holder's account, no credential seen).
- Screenshot policy note: after a fill, session screenshots go black by
  design — capture the run report instead.
