# Tella Stellar (`tella-cash/S_tella_R`)

[![License: MIT](https://img.shields.io/github/license/tella-cash/S_tella_R?style=flat-square)](LICENSE)
[![CI](https://img.shields.io/github/actions/workflow/status/tella-cash/S_tella_R/ci.yml?branch=main&style=flat-square&label=CI)](https://github.com/tella-cash/S_tella_R/actions/workflows/ci.yml)
[![Built on Stellar](https://img.shields.io/badge/Stellar-Protocol%2027%20%7C%20Mainnet%20Live-7D00FF?style=flat-square)](https://stellar.org)
[![Conventional Commits](https://img.shields.io/badge/commits-conventional-fe5196?style=flat-square&logo=conventionalcommits)](https://www.conventionalcommits.org)

**A conversational Stellar USDC wallet inside WhatsApp and Telegram — backed by PIN/WebAuthn confirmation, a Protocol 27 Stellar Smart Contract spend-policy & timelock escrow (`contracts/tella-policy`), and zero-login panic freeze.**

> **Deployment status (verified live):**
> - **Live Stellar Mainnet App & Telegram Bot:** https://s-tella-r.vercel.app · **[@TellaStellarBot](https://t.me/TellaStellarBot)** ([Live Mainnet RPC & contract health](https://s-tella-r.vercel.app/api/health/stellar) · [Dynamic SEP-1 `stellar.toml`](https://s-tella-r.vercel.app/.well-known/stellar.toml))
> - **Smart Contract (`tella-policy` — Stellar Mainnet):** **LIVE on Stellar Mainnet** at [`CBZAPWINBEP3OD5OJGF53R5FHTHDPRMU5ANA3YEKLIQBIPB42DEGMFX5`](https://stellar.expert/explorer/public/contract/CBZAPWINBEP3OD5OJGF53R5FHTHDPRMU5ANA3YEKLIQBIPB42DEGMFX5) ([deploy tx](https://stellar.expert/explorer/public/tx/b5dd323a0d571244af75053d64801638424522e3c610d60f76a835cc7742f2d2) · [live `set_policy` tx](https://stellar.expert/explorer/public/tx/b174113532eae151f9172a42410a2061bf8211c96d25d8d16617021f601c3910) · [live Mainnet user `send_or_hold` tx](https://stellar.expert/explorer/public/tx/8a57b14619d28deb6e56fdf18815ed07deab990a7e8f67404379b5ab60676520) on wallet [`GC3F…TLAQ`](https://stellar.expert/explorer/public/account/GC3FNZPBFMOPMQSVREPP7IDAUYTTRW2RZNWI7VZO7ANW33OG5P2STLAQ)), tracked in [`.deployments/mainnet.json`](.deployments/mainnet.json).
> - **Smart Contract (`tella-policy` — Stellar Testnet):** **LIVE on Stellar Testnet** at [`CCLQQY5T4EL4X63EBIYVU72Q4XW2WDNZGCVIUQW6PKPSNHDMU6YLGW4L`](https://stellar.expert/explorer/testnet/contract/CCLQQY5T4EL4X63EBIYVU72Q4XW2WDNZGCVIUQW6PKPSNHDMU6YLGW4L) ([deploy tx](https://stellar.expert/explorer/testnet/tx/4557f92769c43ff174e2e070e78fb77bd74c0bf403046c59a5e43cca337a5756) · [live `set_policy` tx](https://stellar.expert/explorer/testnet/tx/05e2e53b46315bcbc38651ea03758bb6a3b5751933af38b6747f7abc136ef709)), tracked in [`.deployments/testnet.json`](.deployments/testnet.json).
> - **Separation note:** Do **not** confuse this repo with `tella.cash`, which serves the separate Circle/Arc repository (`tella-cash/tella-cash`).

---

## Table of contents

- [Why this exists](#why-this-exists)
- [How Tella Stellar differs from ecosystem peers](#how-tella-stellar-differs-from-ecosystem-peers)
- [How it works](#how-it-works)
- [Architecture & smart contract](#architecture--smart-contract)
- [Tech stack](#tech-stack)
- [Getting started](#getting-started)
- [Environment variables](#environment-variables)
- [Documentation](#documentation)
- [Contributing & Drips Wave](#contributing--drips-wave)
- [Security](#security)
- [License](#license)

---

## Why this exists

Sending USDC still means downloading a wallet app, protecting a seed phrase, and copy-pasting addresses between apps — a real barrier for someone who just wants to send family support or pay a teammate. Everyone already has WhatsApp or Telegram open. Tella puts the Stellar wallet inside the chat they already use, wrapped in guardrails designed for lost or stolen phones:

- **Nothing moves from a "yes" typed in chat.** Every transfer requires a single-use browser confirmation link authorized by Face ID / Touch ID (WebAuthn) or a rate-limited PIN.
- **On-chain spend caps & 24-hour delayed holds.** Large transfers can be escrowed on Stellar for 24 hours via `contracts/tella-policy`, giving the owner a full day to notice and cancel before funds reach the recipient.
- **Asymmetric panic freeze.** A panic code or registered guardian can freeze outbound transfers and block pending hold releases from any device without logging in — and can never spend or unfreeze.

## How Tella Stellar differs from ecosystem peers

| Capability | Custodial WhatsApp Bots (e.g. Azza) | Standalone Passkey Wallets (e.g. Veil) | Read-Only Alert Bots (e.g. Stellar Alerts) | **Tella Stellar (`S_tella_R`)** |
|------------|--------------------------------------|----------------------------------------|--------------------------------------------|---------------------------------|
| **Dual-channel chat UX (WhatsApp + Telegram)** | WhatsApp only | Mobile/Web app | Notifications / mini-app | **Full conversational execution on WhatsApp + Telegram** |
| **On-chain 24h large-send timelock escrow** | Off-chain only | Not built-in | N/A | **Enforced on-chain in `contracts/tella-policy` (Protocol 27)** |
| **Asymmetric guardian panic freeze** | Support-ticket driven | Wallet-owner only | Alert only | **Owner OR guardian freezes on-chain; only owner unfreezes** |
| **Local open-source reproducibility** | Closed source | Open source | Open source | **Open source with deterministic local NLP fallback (zero private AI keys required)** |

## How it works

1. **Message the bot** on WhatsApp or Telegram; a Stellar wallet is provisioned and given its USDC trustline automatically on first contact.
2. **Send by phone number, saved contact name, or Stellar `G...` address** — e.g. `send 5 usdc to +234801…`, `send 10 to amara`, or `balance`.
3. **Confirm on a secure page** using WebAuthn (Face ID / fingerprint) or PIN.
4. **Large sends enter a 24-hour timelock** (`lib/sends/tiers.ts` and on-chain via `contracts/tella-policy`), where the owner can cancel at any time before release.
5. **Lost phone? Pull the panic switch** at `/panic` from any browser with your panic code to halt every outbound send and block pending hold releases immediately.

> **Custody transparency:** On the Testnet MVP web backend, user keypairs are server-generated and AES-256-GCM envelope-encrypted at rest (`lib/wallet/secret-envelope.ts`). This is **server-managed encrypted custody**, **not** non-custodial. Moving to KMS / non-custodial passkey smart accounts (`smart-account-kit` + OpenZeppelin Relayer) is a documented hard blocker before Stellar Mainnet launch — see [SECURITY.md](SECURITY.md) and [ARCHITECTURE.md](ARCHITECTURE.md).

---

## Architecture & smart contract

See [ARCHITECTURE.md](ARCHITECTURE.md) for the full system diagram, 3-tier storage/TTL layout, authorization tree, and Mainnet cutover plan.

- **Smart contract:** [`contracts/tella-policy/src/lib.rs`](contracts/tella-policy/src/lib.rs) (`soroban-sdk` v27, `wasm32v1-none` ≤ 128 KB, atomic `__constructor`, `#[contractevent]`, `#[contracterror]`, fine-grained `persistent()` storage + proactive `extend_ttl`, outer-layer `require_auth()`).
- **Contract deployment scripts:** [`scripts/deploy-policy-contract.sh`](scripts/deploy-policy-contract.sh) & [`scripts/deploy-policy-contract.ps1`](scripts/deploy-policy-contract.ps1) targeting `.deployments/testnet.json` and `.deployments/mainnet.json`.
- **Stellar RPC & contract client:** [`lib/wallet/rpc.ts`](lib/wallet/rpc.ts) and [`lib/wallet/policy-contract.ts`](lib/wallet/policy-contract.ts).
- **Dynamic SEP-1 metadata:** [`app/.well-known/stellar.toml/route.ts`](app/.well-known/stellar.toml/route.ts).

---

## Tech stack

| Layer | Technology |
|-------|------------|
| Smart Contract | Rust, `soroban-sdk` v27 (`wasm32v1-none`), Stellar Asset Contract (USDC SAC) |
| Framework | Next.js 16 (App Router), React 19, TypeScript (strict), Tailwind CSS v4 |
| Blockchain Client | `@stellar/stellar-sdk` v17 — Stellar RPC (`rpc.Server`) + Horizon streaming |
| Database | Supabase (Postgres) with 30 numbered migrations (`0000`–`0029`) & RLS |
| Messaging | Twilio + Meta Cloud API (WhatsApp), Telegram Bot API |
| Device Auth | WebAuthn (`@simplewebauthn`) + scrypt PIN with DB-enforced rate limiting |
| Intent Parsing | Local deterministic decoder by default (`lib/sendam-ai/local-fallback.ts`); optional external `sendam-ai` |
| Deployment | Dedicated Stellar Vercel deployment + standalone worker (`workers/stellar-stream-worker.ts`) |

---

## Getting started

**Prerequisites:** Node.js 22+, pnpm 10+, Rust (with `wasm32v1-none`), Stellar CLI v27+, and a Supabase project (for full bot flows).

```bash
# Clone this repository
git clone https://github.com/tella-cash/S_tella_R.git
cd S_tella_R

# Install dependencies
pnpm install

# Copy example env (SENDAM_AI_BASE_URL is optional — local fallback runs out of the box)
cp .env.example .env

# Run web verification checks
npx tsc --noEmit
pnpm lint
pnpm test
pnpm build

# Run Stellar smart contract tests & build wasm32v1-none artifact
rustup target add wasm32v1-none
cargo test --workspace
stellar contract build
```

Start the local web server and payment-detection worker:

```bash
pnpm dev
npx tsx workers/stellar-stream-worker.ts
```

---

## Environment variables

Copy `.env.example` to `.env`. Required Stellar variables:

| Variable | Required | Description |
|----------|----------|-------------|
| `STELLAR_NETWORK` | Yes (defaults to `TESTNET`) | `TESTNET` or `PUBLIC`. Any other value throws loudly. |
| `NEXT_PUBLIC_STELLAR_NETWORK` | Optional (defaults to `TESTNET`) | Controls the honest Testnet MVP / Mainnet banner in the UI. |
| `STELLAR_USDC_ISSUER` | Yes | Official Circle USDC issuer (`GBBD...FLA5` testnet, `GA5Z...KZVN` mainnet). |
| `STELLAR_RPC_URL` | Required on `PUBLIC` | Stellar RPC endpoint (defaults to `https://soroban-testnet.stellar.org` on testnet). |
| `STELLAR_POLICY_CONTRACT_ID` | Optional | Overrides the `C...` contract ID from `.deployments/<network>.json`. |
| `STELLAR_WALLET_MASTER_KEY_V1` | Yes | 32-byte base64 key (`openssl rand -base64 32`) for Testnet MVP envelope encryption. |
| `STELLAR_STREAM_WORKER_SECRET` | Yes (worker) | Bearer token shared between the app and `workers/stellar-stream-worker.ts`. |
| `SENDAM_AI_BASE_URL` | Optional | External NLP service. Leave blank to use the built-in local deterministic decoder. |

---

## Documentation

| Document | What it covers |
|----------|----------------|
| [ARCHITECTURE.md](ARCHITECTURE.md) | System diagram, `tella-policy` contract storage/TTL/auth model, RPC migration, and Mainnet path. |
| [SECURITY.md](SECURITY.md) | Custody model, WebAuthn/PIN, panic-freeze invariants, CI/supply chain, disclosure policy. |
| [CONTRIBUTING.md](CONTRIBUTING.md) | Setup, code standards, Conventional Commits, PR verification checklist. |
| [migrations/README.md](migrations/README.md) | All 28 Postgres schema migrations in order with safety rationale. |
| [docs/DRIPS_BACKLOG_SEED.md](docs/DRIPS_BACKLOG_SEED.md) | Scoped contributor backlog across Trivial (100), Medium (150), and High (200) tiers. |
| [docs/MAINNET_DEPLOYMENT_MANIFEST.md](docs/MAINNET_DEPLOYMENT_MANIFEST.md) | Complete Stellar Mainnet deployment checklist, preflight gates, and cutover manifest. |
| [docs/SCF_BUILD_PROPOSAL.md](docs/SCF_BUILD_PROPOSAL.md) | Stellar Community Fund (SCF) Build Award proposal, 4-month milestone budget, and on-chain KPIs. |

---

## Contributing & Drips Wave

Contributions are welcome! Pick an open issue tagged with complexity (`Trivial (100)`, `Medium (150)`, `High (200)`), follow [CONTRIBUTING.md](CONTRIBUTING.md), and link one issue per PR (`Closes #N`).

---

## Security

Found a vulnerability? Please **do not** open a public issue — report privately via [GitHub Security Advisories](https://github.com/tella-cash/S_tella_R/security/advisories/new). See [SECURITY.md](SECURITY.md).

---

## License

[MIT](LICENSE)
