# Post-Merge Alignment Audit (`tella-cash/S_tella_R`)

**Audit Date:** 2026-12-24  
**Audited Commit:** `dd9be6e` (`main`)  
**Scope:** **108 merged PRs**, **130 closed issues**, **252 commits since Dec 1, 2026** (**0 open PRs**, **0 open issues**)

---

## 1. Purpose

During rapid Drips Wave contribution cycles, dozens of PRs landed in parallel. While all **4/4 CI jobs** pass (`Contract & Supply-Chain Security Gate`, `Dependency Lockfile & License Compliance`, `Stellar Protocol 30 Contracts`, and `TypeScript/Lint/79 JS Test Suites/Next.js Build`), parallel merges introduced minor drift relative to the original PRD, SCF Build Proposal, and Mainnet deployment manifest.

This audit documents:
1. What is **fully aligned and verified** on `main`.
2. Where **drift, duplication, or deployment lag** currently exists.
3. The **prioritized remediation checklist** so all future Drips Wave issues stay locked to the roadmap.

---

## 2. Aligned & Verified Components

| Roadmap Pillar | Current State on `main` | Verification |
| :--- | :--- | :--- |
| **Protocol 30 Soroban Contracts** | Both `tella-policy` (`40,967 bytes`, 46 exports) and `tella-deposit-router` (`12,169 bytes`, 20 exports) compile cleanly to `wasm32v1-none` ≤ 128 KB with `soroban-sdk 30.0.0`, SEP-46/SEP-55 metadata, zero `unsafe`, and outer-layer `require_auth()`. | `cargo clippy -D warnings` (0 warnings), `cargo test --workspace --lib` (**20/20** router, **45/45** policy + 1 ignored fork rehearsal), CI SEP-55 attestation. |
| **CAP-0084 Muxed Deposits (`W...`)** | Deterministic 64-bit `muxed_id` routing, StrKey encoder/decoder, RFC 4648 negative tests, network-aware router resolution, `/muxed` bot command, QR code component on `/demo`, and Fly.io poller integration. | `muxed-deposit.test.ts`, `deposit-router.test.ts` (29/29), `deposit-qr.test.ts` (5/5), live Testnet router `CCNCWOFBLTFJALKCOLFWH2QHHQL7XH7FOVXQ7HGDWCE4L7WKZRUN3ATO`. |
| **CAP-71 Delegated Spending & Safety** | `authorize_delegate`, `revoke_delegate`, `delegated_send`, `delegated_send_or_hold`, strict beneficiary allowlist enforcement (unified inside `check_and_record_delegated_spend`), multi-guardian 2-of-3 recovery with 48h timelock, `OwnerHolds` index, and `batch_cancel_expired_holds`. | Contract unit + proptest invariants passing; `delegate-policy.test.ts` (15/15), `delegate-command.test.ts`. |
| **Messaging UX (Telegram & WhatsApp)** | Live `@TellaStellarBot` plus handlers for `/muxed`, `/holds`, `/history`, `/contacts`, `/receive`, `/limits`, `/export-summary`, `/delegate`, `/revoke-delegate`, `link`, `/unlink`, and WhatsApp Flows send composer (`#257`). | `inbound.test.ts` (53/53), `webhook-routes.test.ts`, `render.test.ts` (24/24), `flows.test.ts` (10/10), `unlink.test.ts` (13/13), `history.test.ts` (23/23). |
| **Security & Auth** | WebAuthn Passkeys (CAP-0051), scrypt PIN, panic-freeze, versioned master key rotation (`#261`), security audit log, rate limiting, and fail-closed webhook HMAC checks. | `pin.test.ts` (21/21), `smart-account.test.ts` (11/11), `secret-envelope.test.ts`, `rate-limit.test.ts`, `audit-log.test.ts`. |
| **Admin Observability & Worker** | Read-only `/admin` dashboard with sponsor XLM low-balance warning, Fly.io worker heartbeat, 7d/30d growth series, and masked 24h held-sends table; RPC poll exponential backoff + jitter (`#255`). | `contract-status.test.ts` (9/9), `series.test.ts` (7/7), `admin-held-sends.test.ts` (21/21), `stellar-stream-worker.test.ts` (15/15). |
| **CLI Plugin & Supply Chain** | Executable `stellar-tella` (`bin/stellar-tella.mjs`) with `status`, `muxed`, `policy`, `delegate`, `decode`, `send`; upgraded to `typescript 6.0.3`, `@types/node 26.6.12`, `@stellar/stellar-sdk 17.5.0`, `twilio 6.4.1`, `tailwindcss 4.3.5`, and GitHub Actions v6/v7/v4. | `tella-cli*.test.ts` (7/7, 21/21, 10/10), CI run `51319716609` (4/4 green, zero deprecation warnings). |

---

## 3. Drift & Gaps Identified (To Reconcile)

### 3.1 Duplicate SQL Migration Prefix (`0030_`) — *Medium*
Three files share the `0030_` numeric prefix:
- `migrations/0030_performance_indexes.sql`
- `migrations/0030_security_audit_log.sql`
- `migrations/0030_wallet_key_management.sql`

Because filenames are distinct, Postgres accepts all three when applied individually, but automated prefix-based runners or human operators can miss ordering expectations. Total SQL files on `main` is now **35** (`0000`–`0032`), including `0031_admin_daily_series.sql` and `0032_unlink_channel_token.sql`.

### 3.2 Mainnet Contract Lag (P27 Deployed vs. P30 Source) — *High*
- `.deployments/mainnet.json` currently points to the **Protocol 27** `tella-policy` WASM (`dee05105…`, deployed `2026-12-04`) and does **not** yet have `tella-deposit-router` deployed on Mainnet.
- `main` now includes **Protocol 30** `tella-policy` (46 exported functions) and **Protocol 30** `tella-deposit-router` (20 exported functions, live on Testnet only).
- **Action needed:** Upgrade Mainnet `tella-policy` and deploy `tella-deposit-router` to Stellar Mainnet (requires Mainnet XLM sponsor/deployer funding — covered under the [$80/mo Sponsor Wallet allocation](FUNDING_AND_BUDGET.md)).

### 3.3 Documentation Inventory Lag — *Low*
- `docs/MAINNET_DEPLOYMENT_MANIFEST.md` still references `soroban-sdk v27`, `15.26 KB`, `29 SQL files (0001..0029)`, and `35 routes`.
- Actual verified `main` (`dd9be6e`) has **Protocol 30 (`30.0.0`)**, **40.97 KB + 12.17 KB** WASMs, **35 SQL migration files (`0000..0032`)**, **79 JS/TS test suites**, and **65 passing Rust unit/property tests** (+ 1 ignored fork rehearsal).

### 3.4 Duplicate PRs Resolved Without Regressions — *Resolved*
- `#25` (duplicate SEP-10/SEP-24 adapter) was merged via `-s ours` with a comment keeping `#198`'s active, tested adapter.
- `#208` (Nigerian local `080...` phone rule) was merged via `-s ours` with a comment preserving `#148`'s international E.164 test contract.

### 3.5 WhatsApp Live Production Activation — *High (Funding-Gated)*
- Both `/api/whatsapp/meta` and `/api/whatsapp` plus WhatsApp Flows (`#257`) are complete and tested in code.
- Live customer traffic awaits funded production Meta WhatsApp Business Cloud API credentials and number verification (covered under the [$70/mo WhatsApp API allocation](FUNDING_AND_BUDGET.md)).

---

## 4. Prioritized Remediation Backlog (Next Roadmap-Locked Issues)

1. **[P0 — Migrations]** Renumber `0030_security_audit_log.sql` and `0030_wallet_key_management.sql` into unique sequential prefixes (or document idempotent apply order in `migrations/README.md`) and add a CI check rejecting duplicate migration numeric prefixes.
2. **[P0 — Mainnet Cutover]** Deploy Protocol 30 `tella-deposit-router` and upgrade `tella-policy` on Stellar Mainnet, commit updated `.deployments/mainnet.json`, and verify via `scripts/verify-deployments.ts --live`.
3. **[P1 — WhatsApp Live]** Complete Meta Business App approval, add production `META_WHATSAPP_*` env vars to Vercel, run `docs/WHATSAPP_SETUP.md` curl verification, and smoke-test WhatsApp Flows send composer.
4. **[P1 — Docs Sync]** Update `docs/MAINNET_DEPLOYMENT_MANIFEST.md` and `migrations/README.md` to reflect Protocol 30 WASMs, 35 SQL migrations, and current route count.
5. **[P2 — Issue Hygiene]** Require every new Drips Wave issue to reference a specific section of `docs/SCF_BUILD_PROPOSAL.md` or this audit before assignment, preventing duplicate or off-roadmap PRs.
6. **[P2 — Single Source of Truth for Commands]** Consolidate Telegram/WhatsApp slash-command documentation and verify parity between `scripts/sync-telegram-commands.ts` and `lib/agent/handler.ts` in CI.
