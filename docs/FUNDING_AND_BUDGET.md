# Drips Wave Monthly Operating Grant & Budget Proposal

**Repository:** `tella-cash/S_tella_R`  
**Maintainer:** `Mamavee001`  
**Live App:** `https://s-tella-r.vercel.app`  
**Live Bot:** `@TellaStellarBot` (`https://t.me/TellaStellarBot`)  
**Health Endpoint:** `https://s-tella-r.vercel.app/api/health/stellar`  
**Requested Monthly Grant:** **$200 USD / month**

---

## 1. Executive Summary

Tella Stellar is a production WhatsApp & Telegram **Stellar Mainnet USDC** wallet featuring zero-XLM sponsored onboarding, Protocol 30 Soroban smart contracts, CAP-0084 muxed-contract (`W...`) deposit routing, WebAuthn Passkey (CAP-0051) + PIN confirmation, and asymmetric guardian panic-freeze protection.

During our recent Drips Wave sprint, contributor velocity outpaced initial coordination:

- **108 pull requests merged** (including full Protocol 30 contract upgrades, CLI plugin, admin analytics, security audit logging, WhatsApp Flows composer, and dependency upgrades through TypeScript 6 / `@stellar/stellar-sdk` 17.5 / GitHub Actions v7).
- **130 issues closed** (**0 open issues**, **0 open PRs**).
- **252 commits landed since December 1, 2026**.
- **4/4 GitHub Actions CI checks passing** (Security Gate, Dependency & License Compliance, Soroban Protocol 30 Build + SEP-55 Attestation, and TypeScript/Lint/79 JS Test Suites/Next.js Build).

Rapid parallel issue resolution also introduced predictable integration drift — such as duplicate migration prefixes (`0030_`), Mainnet contracts lagging behind the newer Protocol 30 source on `main`, and documentation drift. We have completed a full audit in [`docs/POST_MERGE_ALIGNMENT_AUDIT.md`](POST_MERGE_ALIGNMENT_AUDIT.md) and are requesting **$200/month** in recurring Drips Wave funding to cover direct operational costs while executing a disciplined, roadmap-aligned rollout.

---

## 2. Spend So Far (Self-Funded to Date)

Every on-chain Mainnet transaction below was verified directly via Stellar Mainnet Horizon (`https://horizon.stellar.org`):

| Expense Item | Verified Amount | Reference / Status |
| :--- | :---: | :--- |
| **Mainnet `tella-policy` WASM upload** | **17.7270527 XLM** | Tx `34ebe108…0feea` |
| **Mainnet `tella-policy` deploy** | **0.0551928 XLM** | Tx `b5dd323a…2f2d2` |
| **Mainnet smoke test** | **0.0612798 XLM** | Tx `b1741135…c3910` |
| **Live sponsored user account** | **0.0000400 XLM** | Tx `8a6435ed…c2fd7` (+ base reserves locked) |
| **Live USDC deposit** | **0.0000100 XLM** | Tx `4df895f2…f442f` |
| **Live policy send** | **0.0365353 XLM** | Tx `8a57b146…6520` |
| **Subtotal — Verified Mainnet Tx Fees** | **17.8801106 XLM** | `178,801,106 stroops` total fee charged |
| **Off-chain infrastructure (Vercel, Supabase, Fly.io, Validation Cloud RPC, bot/WhatsApp setup)** | Self-funded | Exact USD totals to be filled in from maintainer billing receipts |

**Current Mainnet Wallet Balances (verified on Horizon):**
- **Admin wallet** (`GCO56Q2P4BQVOKG7K2FNDQBSEQBMWVP4652SDBQHBEYACHTHPYBHOZQQ`): **1.5000000 XLM** remaining (`0` USDC) — too low to fund Protocol 30 contract upgrades and new user onboarding reserves without replenishment.
- **Verified live user wallet** (`GC3FNZPBFMOPMQSVREPP7IDAUYTTRW2RZNWI7VZO7ANW33OG5P2STLAQ`): **0.9634647 XLM**.

---

## 3. Next Phase: Scaling User Onboarding

With the platform's core engineering shipped and verified (**108 merged PRs**, **130 closed issues**, **4/4 CI checks green**), **the next phase of our plan is onboarding many real users onto Stellar Mainnet USDC**:

- **Zero-XLM Frictionless Onboarding:** Every new user gets a sponsored Stellar Mainnet account with an automatic USDC trustline via chat, removing the #1 barrier for non-crypto users.
- **Dual-Channel Distribution:** Pairing live Telegram (`@TellaStellarBot`) with production Meta WhatsApp Business Cloud API (including the merged WhatsApp Flows send composer `#257`) to reach mainstream mobile users.
- **Growth & Retention Loop:** Using social media demos, community campaigns, and guided onboarding to convert viewers into repeat USDC senders — tracked transparently through `/admin` analytics (`tella_admin_daily_series`).

---

## 4. Monthly $200 Budget Breakdown

| Line Item | Monthly USD | % | What It Directly Pays For | Public Verification |
| :--- | :---: | :---: | :--- | :--- |
| **1. Stellar Mainnet Sponsor Wallet (XLM)** | **$80** | 40% | • Zero-XLM sponsored onboarding (`createAccount` + USDC trustline reserves)<br>• Fee-bump transaction sponsorship for chat users<br>• Protocol 30 `tella-policy` upgrade & `tella-deposit-router` Mainnet deployment + Soroban TTL rent extensions | On-chain Horizon / Stellar Expert transaction history + live sponsor balance monitor in `/admin` (`lib/wallet/sponsor-status.ts`) |
| **2. WhatsApp Business Cloud API** | **$70** | 35% | • Meta WhatsApp Cloud API utility & authentication conversation fees<br>• Dedicated sender number verification & webhook reliability<br>• Twilio WhatsApp staging/fallback testing for `/api/whatsapp` and `/api/whatsapp/meta` | Monthly Meta Business / Twilio billing summaries + verified live webhook checks (`GET`/`POST /api/whatsapp/meta`) |
| **3. Social Media & Community Growth** | **$50** | 25% | • Short demo clips and feature walk-through posts (Telegram, WhatsApp Flows, CAP-0084 `W...` deposits)<br>• Contributor onboarding & Drips Wave issue announcements<br>• Community feedback & user adoption campaigns | Public release posts, changelog entries, contributor retention metrics, and GitHub issue/PR activity |
| **Total Monthly Request** | **$200** | **100%** | | |

---

## 5. Why This Allocation Unblocks the Roadmap

1. **Sponsor Wallet ($80/mo) → Removes Mainnet Onboarding Bottlenecks**  
   Every new Telegram or WhatsApp user receives a real Stellar Mainnet account with an active USDC trustline without buying XLM first. Without ongoing sponsor funding, onboarding stalls and Protocol 30 Mainnet deployments/TTL renewals cannot run continuously.
2. **WhatsApp API ($70/mo) → Completes the Primary Consumer Channel**  
   The full WhatsApp webhook stack (`/api/whatsapp/meta`, `/api/whatsapp`, signature verification, async processing, and the WhatsApp Flows send composer merged in `#257`) is already implemented and tested in code. Funding live API messaging converts that completed engineering into active end-user payments.
3. **Social Media & Outreach ($50/mo) → Drives Real Usage & Focused Contributions**  
   Showcasing working Mainnet receipts, `/demo` sandboxes, and tightly scoped Drips Wave issues keeps contributors aligned with the roadmap instead of spawning duplicate or conflicting PRs.

---

## 6. Roadmap Milestones Funded by This Grant

### Month 1 — Stabilization & Protocol 30 Mainnet Cutover
- Resolve the audit items in [`docs/POST_MERGE_ALIGNMENT_AUDIT.md`](POST_MERGE_ALIGNMENT_AUDIT.md):
  - Renumber duplicate `0030_` SQL migration prefixes cleanly for fresh Mainnet/staging runs.
  - Refresh `docs/MAINNET_DEPLOYMENT_MANIFEST.md` and `migrations/README.md` to match current `main` (35 SQL files, Protocol 30 WASMs, 79 JS test suites, 65 Rust tests).
- Upgrade Mainnet `tella-policy` from Protocol 27 (`dee05105…`) to the audited Protocol 30 build (46 exported functions, `40,967 bytes`) and deploy `tella-deposit-router` (20 exported functions, `12,169 bytes`) to Stellar Mainnet.
- Maintain funded sponsor XLM buffer monitored by `/admin` low-balance alerts.

### Month 2 — Live WhatsApp Production Launch
- Activate Meta WhatsApp Business Cloud API on `/api/whatsapp/meta` using the newly merged Flows send composer (`#257`) and cross-channel `link`/`unlink` flows (`#191`, `#256`).
- Run end-to-end sponsored Mainnet onboarding + USDC send/hold/cancel tests across both Telegram and WhatsApp.
- Publish video demos and user onboarding threads.

### Month 3 — Growth, Passkey Smart Accounts & Ecosystem Readiness
- Measure real Mainnet user retention, repeat sends, and sponsor cost per onboarded wallet from `/admin` analytics (`tella_admin_daily_series`).
- Scope future Drips Wave issues strictly from the roadmap & audit backlog to prevent code drift.
- Publish a transparent monthly spending & usage report alongside updated SCF Build metrics.

---

## 7. Monthly Success Metrics & Reporting

| Metric | Target (per 30 days) | Source of Truth |
| :--- | :---: | :--- |
| Mainnet Sponsor Uptime | ≥ 99% (buffer above threshold) | `/admin` Sponsor XLM Banner |
| CI Health on `main` | 4/4 jobs green on every merge | `.github/workflows/ci.yml` |
| Duplicate / Unaligned PR Rate | < 5% (roadmap-gated issue templates) | GitHub PR triage |
| Live Messaging Channels | Telegram + WhatsApp Cloud API live | `/api/telegram`, `/api/whatsapp/meta` |
| Contract Parity | Mainnet matches `main` Protocol 30 source | `.deployments/mainnet.json`, `/api/health/stellar` |

---

## 8. Related Repository Documents

- [`FUNDING.md`](../FUNDING.md) — Root funding summary
- [`docs/POST_MERGE_ALIGNMENT_AUDIT.md`](POST_MERGE_ALIGNMENT_AUDIT.md) — Full audit of all 108 merged PRs vs. roadmap
- [`docs/SCF_BUILD_PROPOSAL.md`](SCF_BUILD_PROPOSAL.md) — Broader technical & product proposal
- [`docs/WHATSAPP_SETUP.md`](WHATSAPP_SETUP.md) — Meta Cloud API & Twilio production setup runbook
- [`docs/MAINNET_DEPLOYMENT_MANIFEST.md`](MAINNET_DEPLOYMENT_MANIFEST.md) — Mainnet deployment inventory & cutover checklist
