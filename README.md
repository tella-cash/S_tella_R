<div align="center">

# Tella Stellar (`tella-cash/S_tella_R`)

**A conversational Stellar Mainnet USDC wallet inside Telegram & WhatsApp — powered by Protocol 27 Stellar Smart Contracts, gasless sponsored reserves, WebAuthn biometrics & PIN confirmation, 24-hour timelocked escrows, and zero-login panic freeze.**

[![License: MIT](https://img.shields.io/github/license/tella-cash/S_tella_R?style=flat-square)](LICENSE)
[![CI](https://img.shields.io/github/actions/workflow/status/tella-cash/S_tella_R/ci.yml?branch=main&style=flat-square&label=CI)](https://github.com/tella-cash/S_tella_R/actions/workflows/ci.yml)
[![Stellar Mainnet](https://img.shields.io/badge/Stellar-Protocol%2027%20%7C%20Mainnet%20Live-7D00FF?style=flat-square)](https://stellar.expert/explorer/public/contract/CBZAPWINBEP3OD5OJGF53R5FHTHDPRMU5ANA3YEKLIQBIPB42DEGMFX5)
[![Telegram Bot](https://img.shields.io/badge/Telegram-@TellaStellarBot-26A5E4?style=flat-square&logo=telegram&logoColor=white)](https://t.me/TellaStellarBot)
[![Live App](https://img.shields.io/badge/Vercel-s--tella--r.vercel.app-000000?style=flat-square&logo=vercel)](https://s-tella-r.vercel.app)
[![Conventional Commits](https://img.shields.io/badge/commits-conventional-fe5196?style=flat-square&logo=conventionalcommits)](https://www.conventionalcommits.org)

[**Try @TellaStellarBot**](https://t.me/TellaStellarBot) · [**Live App**](https://s-tella-r.vercel.app) · [**Mainnet RPC Health**](https://s-tella-r.vercel.app/api/health/stellar) · [**SEP-1 `stellar.toml`**](https://s-tella-r.vercel.app/.well-known/stellar.toml) · [**Mainnet Contract**](https://stellar.expert/explorer/public/contract/CBZAPWINBEP3OD5OJGF53R5FHTHDPRMU5ANA3YEKLIQBIPB42DEGMFX5)

</div>

---

> [!IMPORTANT]
> **Separation note:** `tella-cash/S_tella_R` (hosted at `https://s-tella-r.vercel.app` and `@TellaStellarBot`) is the dedicated **Stellar Mainnet** product & Protocol 27 smart-contract repository. Do not confuse it with `tella.cash`, which serves the separate Circle/Arc repository (`tella-cash/tella-cash`).

---

## Table of Contents

- [Live Stellar Mainnet Deployment & Verified Transactions](#live-stellar-mainnet-deployment--verified-transactions)
- [System Architecture](#system-architecture)
- [End-to-End Lifecycle: Receive, Confirm, Send, Hold & Save](#end-to-end-lifecycle-receive-confirm-send-hold--save)
- [Protocol 27 Smart Contract (`contracts/tella-policy`)](#protocol-27-smart-contract-contractstella-policy)
- [How Tella Stellar Differs from Ecosystem Peers](#how-tella-stellar-differs-from-ecosystem-peers)
- [Tech Stack](#tech-stack)
- [Local Setup & Verification](#local-setup--verification)
- [Environment Variables](#environment-variables)
- [Documentation & Grant Materials](#documentation--grant-materials)
- [Security & Custody Transparency](#security--custody-transparency)
- [License](#license)

---

## Live Stellar Mainnet Deployment & Verified Transactions

Every core component of Tella Stellar is **live and verifiable on Stellar Mainnet (`PUBLIC`)** today:

| Component | Live Mainnet Proof / Endpoint |
|-----------|-------------------------------|
| **Smart Contract (`tella-policy`)** | [`CBZAPWINBEP3OD5OJGF53R5FHTHDPRMU5ANA3YEKLIQBIPB42DEGMFX5`](https://stellar.expert/explorer/public/contract/CBZAPWINBEP3OD5OJGF53R5FHTHDPRMU5ANA3YEKLIQBIPB42DEGMFX5) ([Stellar Lab](https://lab.stellar.org/r/mainnet/contract/CBZAPWINBEP3OD5OJGF53R5FHTHDPRMU5ANA3YEKLIQBIPB42DEGMFX5) · [`.deployments/mainnet.json`](.deployments/mainnet.json)) |
| **Pinned Circle USDC SAC** | [`CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75`](https://stellar.expert/explorer/public/contract/CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75) (Classic Issuer: `GA5Z…KZVN`) |
| **Web App, Confirm UI & Webhooks** | https://s-tella-r.vercel.app ([`/api/health/stellar`](https://s-tella-r.vercel.app/api/health/stellar) · [`/.well-known/stellar.toml`](https://s-tella-r.vercel.app/.well-known/stellar.toml)) |
| **Live Conversational Bot** | [@TellaStellarBot](https://t.me/TellaStellarBot) (Telegram Mainnet live · WhatsApp Meta Cloud API / Twilio ready) |
| **Always-On Payment Worker** | Fly.io (`s-tella-r`) running dual Stellar Mainnet RPC `getEvents` + Horizon USDC stream |
| **Testnet Mirror (`tella-policy`)** | [`CCLQQY5T4EL4X63EBIYVU72Q4XW2WDNZGCVIUQW6PKPSNHDMU6YLGW4L`](https://stellar.expert/explorer/testnet/contract/CCLQQY5T4EL4X63EBIYVU72Q4XW2WDNZGCVIUQW6PKPSNHDMU6YLGW4L) ([`.deployments/testnet.json`](.deployments/testnet.json)) |

### Verified End-to-End Mainnet Transaction Trail (Live User Wallet `GC3F…TLAQ`)

<p align="center">
  <img src="docs/assets/mainnet-flow.jpg" alt="Verified Stellar Mainnet Transaction Flow — Create Wallet, Receive USDC, Biometrics/PIN Confirmation, Settle On-Chain via tella-policy" width="100%" />
</p>

All four stages below executed live on **Stellar Mainnet** on user wallet [`GC3FNZPBFMOPMQSVREPP7IDAUYTTRW2RZNWI7VZO7ANW33OG5P2STLAQ`](https://stellar.expert/explorer/public/account/GC3FNZPBFMOPMQSVREPP7IDAUYTTRW2RZNWI7VZO7ANW33OG5P2STLAQ):

| Stage | What Happened | On-Chain Mainnet Proof |
|-------|---------------|------------------------|
| **1. Contract Deploy & Policy Config** | Compiled `15.26 KB` `wasm32v1-none` binary uploaded, instantiated via atomic `__constructor` (separate Admin `GCO56…OZQQ` + Circle USDC SAC), and verified with a live `set_policy` event (`PolicyUpdated`). | [WASM Upload](https://stellar.expert/explorer/public/tx/34ebe1088c9b990d74d54817e94ea2247f97f374218c2bf9c15209cf03a0feea) · [Deploy Tx](https://stellar.expert/explorer/public/tx/b5dd323a0d571244af75053d64801638424522e3c610d60f76a835cc7742f2d2) · [`set_policy` Tx](https://stellar.expert/explorer/public/tx/b174113532eae151f9172a42410a2061bf8211c96d25d8d16617021f601c3910) |
| **2. Zero-XLM Sponsored Wallet Creation** | User messaged `@TellaStellarBot` (`/start` → name). Backend generated an Ed25519 keypair, envelope-encrypted the secret (`AES-256-GCM`), and ran an atomic 4-op sponsored-reserves tx (`beginSponsoringFutureReserves` → `createAccount(0)` → `changeTrust(USDC)` → `endSponsoringFutureReserves`) activating both XLM & Circle USDC in one ledger. | [`8a6435ed…fd7`](https://stellar.expert/explorer/public/tx/8a6435ed2bf5f838c2dd1a8f736aa5a9a8468ae65fb54175a983b234847c2fd7) |
| **3. Receiving USDC from External Wallet** | An external Stellar Mainnet wallet (`GAGV…KN5L`) sent `0.50 USDC` directly to `GC3F…TLAQ`. The always-on Fly.io worker (`workers/stellar-stream-worker.ts`) streams USDC deposits, forwards them to `/api/internal/stellar-payment` (idempotently deduplicated by operation ID), persists the credit in `tella_transactions`, and sends an instant `💰 Received` alert in chat. | [`4df895f2…42f`](https://stellar.expert/explorer/public/tx/4df895f24ab37ca297d3c958b0c3f71877c08ee4b3fb1b94f6556eaf409f442f) |
| **4. Confirming & Sending USDC via `tella-policy`** | User initiated a send in `@TellaStellarBot` (`By @username` or `By wallet address`), opened the single-use `/confirm/[token]` page, verified out-of-band with **WebAuthn biometrics (Face ID / Touch ID)** or **PIN confirmation**, and executed a live `invoke_host_function` transfer through `tella-policy` (`CBZAPW…GMFX5`) with instant chat receipt and 1-tap contact saving. | [`8a57b146…520`](https://stellar.expert/explorer/public/tx/8a57b14619d28deb6e56fdf18815ed07deab990a7e8f67404379b5ab60676520) |

---

## System Architecture

<p align="center">
  <img src="docs/assets/architecture.jpg" alt="Tella Stellar Mainnet System Architecture — Telegram/WhatsApp, Vercel Next.js 16, Supabase Postgres, Stellar Mainnet tella-policy & Circle USDC SAC, Fly.io Dual Worker & GitHub Actions Cron" width="100%" />
</p>

<details>
<summary>View interactive Mermaid architecture source</summary>

```mermaid
flowchart LR
    subgraph Channels["Messaging Channels (Strict Per-Account Isolation)"]
        TG["Telegram (@TellaStellarBot)\nKeyed by immutable chat_id"]
        WA["WhatsApp (Meta / Twilio)\nKeyed by E.164 phone"]
    end

    subgraph Vercel["Next.js 16 App Router (Vercel Production)"]
        WH["Webhook Routes\n/api/telegram · /api/whatsapp/*"]
        AG["Agent & Intent Router\nTier-0 Fast-Path + Local Decoder"]
        CONF["Out-of-Band Security Pages\n/confirm/:token (Face ID / PIN)\n/security/:token (PIN Setup)\n/panic (Zero-Login Freeze)"]
        INT["Internal & Cron APIs\n/api/internal/stellar-payment\n/api/cron/release-holds\n/api/cron/retry-wallets"]
    end

    subgraph Data["Supabase Postgres (30 Migrations + RLS)"]
        DB[("tella_users · tella_user_channel\ntella_transactions · tella_beneficiaries\ntella_pending_send · tella_held_send\ntella_webauthn_credentials · tella_auth_attempts")]
    end

    subgraph Stellar["Stellar Mainnet (Protocol 27 · Validation Cloud Archival RPC)"]
        SC["tella-policy Contract\nCBZAPW...GMFX5\nSpend Caps · 24h Timelocks · Freeze"]
        SAC["Circle USDC SAC\nCCW67...JMI75"]
        SP["Sponsor Account\nSponsored Reserves & Fee-Bump"]
    end

    subgraph Workers["Background Infrastructure"]
        FLY["Fly.io Always-On Worker (s-tella-r)\nDual RPC getEvents + Horizon USDC Stream"]
        CRON["GitHub Actions Cron\nHold Release · Wallet Retry · Cleanup"]
    end

    TG --> WH
    WA --> WH
    WH --> AG
    AG <--> DB
    AG -->|"Single-use link"| CONF
    CONF <--> DB
    CONF -->|"After Passkey / PIN"| SC
    CONF -->|"Sponsored / Fee-Bump"| SP
    SP --> SAC
    SC --> SAC
    SC -.->|"SendExecuted / SendHeld / HoldReleased"| FLY
    SAC -.->|"External USDC Deposits"| FLY
    FLY -->|"Bearer Secret + Dedup"| INT
    CRON -->|"CRON_SECRET"| INT
    INT <--> DB
    INT -->|"Instant Receipts & Alerts"| TG
    INT -->|"Instant Receipts & Alerts"| WA
```

</details>

---

## End-to-End Lifecycle: Receive, Confirm, Send, Hold & Save

```mermaid
sequenceDiagram
    actor User as Telegram / WhatsApp User
    participant Bot as Next.js Agent & Webhooks
    participant Page as Secure Web Page (/confirm & /security)
    participant DB as Supabase Postgres (RLS)
    participant Chain as Stellar Mainnet (tella-policy + USDC SAC)
    participant Worker as Fly.io Worker & Cron

    Note over User,Chain: 1. Receiving USDC from any Stellar wallet or exchange
    Chain-->>Worker: External USDC payment or tella-policy event
    Worker->>Bot: POST /api/internal/stellar-payment (Bearer secret)
    Bot->>DB: Claim operationId (dedup) & save credit in tella_transactions
    Bot->>User: "Received X USDC!" + updated balance

    Note over User,Chain: 2. Composing & Confirming a Send (Out-of-Band)
    User->>Bot: Tap Send -> "By @username" / "By phone number" / "By wallet address"
    Bot->>DB: Resolve linked account / verify limits & spend reservation
    Bot->>DB: Create single-use tella_pending_send (5-min TTL)
    Bot->>User: Send single-use /confirm/:token link (typing "yes" never moves funds)
    User->>Page: Open link -> Approve with Face ID / Touch ID or PIN confirmation
    Page->>DB: Verify WebAuthn / scrypt PIN (rate-limited) & claim send atomically

    alt Amount < hold_threshold (Immediate Transfer)
        Page->>Chain: Invoke tella-policy.send_or_hold() (Fee-bumped on Mainnet)
        Chain-->>Page: SendExecuted event + Mainnet tx hash
        Page->>DB: Record confirmed tx in tella_transactions
        Page->>User: "Sent X USDC!" receipt + offer 1-tap save to tella_beneficiaries
    else Amount >= hold_threshold (24-Hour Timelocked Hold)
        Page->>Chain: Invoke tella-policy.send_or_hold() -> Escrows USDC in contract
        Chain-->>Page: SendHeld(hold_id, release_at = now + 24h)
        Page->>DB: Save row in tella_held_send (cancellable anytime)
        Page->>User: "Held for 24h for safety. Reply cancel or visit /panic to abort."
        alt Owner or Guardian Freezes / Cancels within 24h
            User->>Chain: freeze() or cancel_hold(hold_id) -> Full USDC refund to owner
        else 24h Elapses Without Freeze/Cancel
            Worker->>Chain: release_hold(hold_id) -> Settles USDC to recipient
        end
    end
```

### How Each Mechanism Works in Code

1. **Receiving Money (`workers/stellar-stream-worker.ts` → `lib/wallet/stellar-stream.ts`):**
   - The always-on Fly.io worker runs **both** the Stellar Mainnet RPC `getEvents` poller (watching `SendExecuted` & `HoldReleased` on `tella-policy`) **and** a Horizon USDC-filtered `/payments` stream (catching deposits from exchanges, Freighter, and Lobstr).
   - Every event is delivered to `/api/internal/stellar-payment` authenticated with `STELLAR_STREAM_WORKER_SECRET`, deduplicated atomically via `tella_processed_stellar_operation`, saved into `tella_transactions`, and fanned out to every verified channel (`notifyUser`).

2. **Confirming Transactions (`app/confirm/[token]` + `app/security/[token]`):**
   - **Nothing moves from chat text.** Every outbound transfer creates a single-use, 5-minute `tella_pending_send` row and returns an out-of-band link.
   - Users approve with **WebAuthn Passkeys** (Face ID / Touch ID / fingerprint via `@simplewebauthn`, sending an immediate `"🔐 Face ID / biometrics saved"` notice on enrollment) or **PIN confirmation** (scrypt-hashed, prompted right at wallet creation and reachable anytime via `/pin`).
   - Failed attempts are tracked in `tella_auth_attempts` with DB-enforced lockout (fails closed).

3. **Sending Money (`lib/agent/handler.ts` + `lib/sends/execute.ts` + `lib/wallet/stellar.ts`):**
   - Guided `/send` offers separated buttons (**`By @username`** / **`By wallet address`** on Telegram; **`By phone number`** / **`By wallet address`** on WhatsApp) plus saved contacts.
   - Typing `@username` immediately verifies whether a Tella wallet is linked to that handle; pasting a Stellar `G...` address is recognized automatically.
   - Before signing, `checkSendLimits` checks single-tx and rolling 24-hour daily caps; on Mainnet, 0-XLM sponsored accounts are automatically wrapped in a `FeeBumpTransaction` paid by the sponsor so users never need XLM for gas.

4. **24-Hour Timelocked Holds & Asymmetric Panic Freeze (`contracts/tella-policy` + `lib/sends/tiers.ts` + `/panic`):**
   - Transfers at or above `hold_threshold` are escrowed inside `tella-policy` for 24 hours (`release_at = env.ledger().timestamp() + hold_duration_secs`) and mirrored in `tella_held_send`.
   - If a phone is lost or stolen, the owner (via zero-login `/panic` with their freeze-only panic code) or a registered **guardian** can freeze outbound sends and block pending hold releases immediately — while **only the owner** can unfreeze (requiring an auth factor created *before* the freeze via `pin_set_at`) or call `cancel_hold` to reclaim escrowed USDC (even while frozen or paused).

5. **Saving Accounts, Transactions & Contacts (`migrations/0000` → `0029`):**
   - **Per-account isolation:** Every Telegram account is uniquely keyed on its immutable numeric `chat_id` (`UNIQUE (provider, external_id)` in `tella_user_channel`, with `@username` synced in `display_name`), and every WhatsApp account is uniquely keyed on its E.164 phone number. Group chats are ignored, and all 30 Supabase tables enforce **Row Level Security (RLS)**.
   - **Transaction & Contact Persistence:** Confirmed sends and received deposits are saved in `tella_transactions` (with idempotent XDR persistence before submission), and after paying a new recipient, Tella offers a 1-tap prompt to save them into `tella_beneficiaries` for future sends.

---

## Protocol 27 Smart Contract (`contracts/tella-policy`)

Compiled to **`15,622` bytes (`15.26 KB` / `128 KB` limit)** targeting `wasm32v1-none` with `soroban-sdk` v27 (`17` exported functions):

| Storage Tier | Key | Stored Data | Design & Security Invariant |
|--------------|-----|-------------|-----------------------------|
| `instance()` | `Admin`, `Token`, `NextHoldId`, `Paused` | Global config (< 1 KB) | `Admin` & Circle USDC SAC `Token` pinned once in atomic `__constructor` (CAP-0058). Never holds per-user maps. |
| `persistent()` | `Policy(Address)` | `SpendPolicy` | Fine-grained per-owner key prevents 64 KB entry limits & CAP-63 write contention. |
| `persistent()` | `DailySpend(Address)` | `DailySpendWindow` | Rolling 24h cumulative spend enforced with checked `i128` arithmetic. |
| `persistent()` | `Frozen(Address)` | `bool` | Per-owner asymmetric panic-freeze state. |
| `persistent()` | `Hold(u64)` | `HeldTransfer` | Escrowed timelock using `env.ledger().timestamp()` (never TTL expiry). |

- **Outer-layer `require_auth()`:** `send_or_hold` verifies `owner.require_auth()` before invoking nested SAC `token.transfer(&owner, ...)` (eliminates middleware auth-tree replay).
- **Proactive TTL Extension:** Every state write bumps TTL (`30d` threshold → `120d` extension).
- **Typed Events (CAP-0067) & Errors:** Emits `#[contractevent]` structs (`PolicyUpdated`, `SendExecuted`, `SendHeld`, `HoldReleased`, `HoldCancelled`, `AccountFrozenEvent`, `AccountUnfrozenEvent`, `ContractPausedEvent`, `ContractUnpausedEvent`, `ContractUpgradedEvent`) and `#[contracterror]` codes.
- **Automated Verification:** `10/10` Rust tests (`7` deterministic unit tests checking exact `env.auths()` trees, `event.to_xdr()`, `get_ttl()`, and committed `test_snapshots/` + `3` `proptest!` invariant suites) + `24/24` TypeScript test suites (`630/630` assertions).

---

## How Tella Stellar Differs from Ecosystem Peers

| Capability | Custodial WhatsApp Bots | Standalone Passkey Wallets | Read-Only Alert Bots | **Tella Stellar (`S_tella_R`)** |
|------------|-------------------------|----------------------------|----------------------|---------------------------------|
| **Dual-channel chat UX (Telegram + WhatsApp)** | WhatsApp only | Standalone mobile/web app | Alerts only | **Full execution inside Telegram & WhatsApp (`@username`, phone, or `G...`)** |
| **On-chain 24h large-send timelock escrow** | Off-chain only | Not built-in | N/A | **Live on Stellar Mainnet in `tella-policy` (`CBZAPW…GMFX5`)** |
| **Asymmetric guardian panic freeze** | Support-ticket driven | Owner-only | Alert only | **Owner OR guardian freezes on-chain; only owner unfreezes & cancels holds** |
| **Zero-XLM gasless onboarding & sends** | Custodial ledger | Relayer required | N/A | **Atomic 4-op sponsored reserves + Mainnet `FeeBumpTransaction`** |
| **Open-source reproducibility** | Closed source | Open source | Open source | **MIT open source + deterministic local NLP fallback (zero private AI keys required)** |

---

## Tech Stack

| Layer | Technology |
|-------|------------|
| **Smart Contract** | Rust, `soroban-sdk` v27 (`wasm32v1-none`), Circle USDC SAC (`SEP-41`), `proptest` |
| **Web & APIs** | Next.js 16 (App Router), React 19, TypeScript (strict), Tailwind CSS v4 |
| **Stellar Client** | `@stellar/stellar-sdk` v17 — Validation Cloud Archival Mainnet RPC + Horizon |
| **Database** | Supabase Postgres — 30 numbered migrations (`0000`–`0029`) + Row Level Security |
| **Device Auth** | WebAuthn Passkeys (`@simplewebauthn` v13) + scrypt PIN confirmation + DB rate-limiting |
| **Messaging** | Telegram Bot API (`@TellaStellarBot`) + Meta WhatsApp Cloud API / Twilio |
| **Background Infra** | Fly.io always-on worker (`Dockerfile.worker` + `fly.toml`) + GitHub Actions Cron |

---

## Local Setup & Verification

**Prerequisites:** Node.js 22+, pnpm 12+, Rust (`wasm32v1-none`), Stellar CLI v27+, and a Supabase project.

```bash
# Clone & install
git clone https://github.com/tella-cash/S_tella_R.git
cd S_tella_R
pnpm install
cp .env.example .env

# Verify TypeScript, lint, 630 unit assertions, deployment manifests & Next.js build
npx tsc --noEmit
pnpm lint
pnpm test
npx tsx scripts/verify-deployments.ts --json
npx tsx scripts/verify-deployments.ts --live
pnpm build

# Verify Protocol 27 Rust smart contract & build wasm32v1-none binary
rustup target add wasm32v1-none
cargo test --workspace --lib
stellar contract build
```

Run locally:

```bash
pnpm dev
npx tsx workers/stellar-stream-worker.ts
```

---

## Environment Variables

Copy `.env.example` to `.env`. Core Stellar Mainnet production variables:

| Variable | Required | Description |
|----------|----------|-------------|
| `STELLAR_NETWORK` / `NEXT_PUBLIC_STELLAR_NETWORK` | Yes | `PUBLIC` (Mainnet) or `TESTNET`. Invalid values fail closed. |
| `STELLAR_RPC_URL` | Yes (`PUBLIC`) | Dedicated Stellar Mainnet Soroban RPC URL (e.g., Validation Cloud, QuickNode). |
| `STELLAR_USDC_ISSUER` / `STELLAR_USDC_SAC_ADDRESS` | Yes | Circle Mainnet USDC (`GA5Z…KZVN` / `CCW67…JMI75`). |
| `STELLAR_POLICY_CONTRACT_ID` / `STELLAR_USE_POLICY_CONTRACT` | Yes | `CBZAPWINBEP3OD5OJGF53R5FHTHDPRMU5ANA3YEKLIQBIPB42DEGMFX5` / `true`. |
| `STELLAR_SPONSOR_SECRET_KEY` | Yes (`PUBLIC`) | Funded Mainnet XLM sponsor for atomic 0-XLM account + USDC trustline creation & fee-bumps. |
| `STELLAR_WALLET_MASTER_KEY_V1` | Yes | 32-byte base64 key for AES-256-GCM envelope encryption. |
| `NEXT_PUBLIC_SUPABASE_URL` / `SUPABASE_SERVICE_ROLE_KEY` | Yes | Mainnet Supabase Postgres credentials (apply `migrations/0000`..`0029`). |
| `TELEGRAM_BOT_TOKEN` / `TELEGRAM_WEBHOOK_SECRET` / `TELEGRAM_BOT_USERNAME` | Telegram | Bot API credentials for `/api/telegram`. |
| `META_WHATSAPP_*` or `TWILIO_*` | WhatsApp | WhatsApp webhook credentials for `/api/whatsapp/meta` or `/api/whatsapp`. |
| `STELLAR_STREAM_WORKER_SECRET` / `CRON_SECRET` | Yes (workers) | Shared bearer secrets for the Fly.io payment worker & GitHub Actions crons. |

---

## Documentation & Grant Materials

| Document | What It Covers |
|----------|----------------|
| [ARCHITECTURE.md](ARCHITECTURE.md) | Deep-dive system architecture, 3-tier contract storage/TTL layout, auth trees, and RPC design. |
| [SECURITY.md](SECURITY.md) | Custody transparency, WebAuthn/PIN rate limiting, panic-freeze invariants, and disclosure policy. |
| [docs/MAINNET_DEPLOYMENT_MANIFEST.md](docs/MAINNET_DEPLOYMENT_MANIFEST.md) | Complete 7-component Mainnet deployment inventory, env matrix, and cutover runbook. |
| [docs/SCF_BUILD_PROPOSAL.md](docs/SCF_BUILD_PROPOSAL.md) | Stellar Community Fund (SCF) Build Award proposal, 4-month budget, and Mainnet KPIs. |
| [docs/DRIPS_BACKLOG_SEED.md](docs/DRIPS_BACKLOG_SEED.md) | Scoped contributor backlog across `Trivial (100)`, `Medium (150)`, and `High (200)` tiers. |
| [migrations/README.md](migrations/README.md) | All 30 Postgres schema migrations (`0000`–`0029`) with RLS & safety rationale. |
| [CONTRIBUTING.md](CONTRIBUTING.md) | Contributor setup, Conventional Commits, and PR verification checklist. |

---

## Security & Custody Transparency

> **Custody model (stated clearly):** Today's web backend generates user keypairs and encrypts secrets at rest with AES-256-GCM (`lib/wallet/secret-envelope.ts`), signing **only** after out-of-band WebAuthn Passkey or PIN confirmation. This is **server-managed encrypted custody** guarded by on-chain `tella-policy` spend caps, 24h timelocks, and guardian freeze — **not** yet browser-signed non-custodial passkey smart accounts. Migrating `/confirm/[token]` to non-custodial CAP-51 passkey smart accounts (`@stellar/smart-account-kit` + OpenZeppelin Relayer, already scaffolded in [`lib/wallet/smart-account.ts`](lib/wallet/smart-account.ts)) is our Tranche 1 milestone in [`docs/SCF_BUILD_PROPOSAL.md`](docs/SCF_BUILD_PROPOSAL.md).

Found a security issue? Please **do not** open a public issue — report privately via [GitHub Security Advisories](https://github.com/tella-cash/S_tella_R/security/advisories/new).

---

## License

[MIT](LICENSE)
