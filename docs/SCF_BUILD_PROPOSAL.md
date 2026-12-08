# Stellar Community Fund (SCF) Build Award Proposal — Tella Stellar

> [!NOTE]
> **Pre-Screen Compliance Summary:** Open-source MIT contracts (`tella-cash/S_tella_R`), verifiable live **Stellar Mainnet** (`CBZAPW…GMFX5`) & **Testnet** (`CCLQQY…GW4L`) deployments, 4-month (16-week) engineering-only milestone budget (\$95,000 in XLM, \$0 marketing/airdrops/ops), full storage/TTL/auth architecture blueprint, and panel-ratifiable Tranche #3 on-chain KPIs.

---

## 1. Submission Header & Track Routing

| Field | Value |
|-------|-------|
| **Project Name** | **Tella Stellar** |
| **Recommended SCF Track** | **Open Track** *(Delegate Panel + NQG Community Vote)* — novel consumer-safety conversational wallet + open-source on-chain spend-policy primitive built natively on Stellar |
| **Total Requested Award** | **\$95,000** (disbursed in XLM across 3 milestone tranches over **4 months / 16 weeks**) |
| **Public Open-Source Repo** | https://github.com/tella-cash/S_tella_R *(MIT License — all smart contracts & app code public)* |
| **Live Stellar Mainnet App & Bot** | https://s-tella-r.vercel.app · [@TellaStellarBot](https://t.me/TellaStellarBot) ([Mainnet RPC & Contract Health](https://s-tella-r.vercel.app/api/health/stellar) · [Dynamic SEP-1 `stellar.toml`](https://s-tella-r.vercel.app/.well-known/stellar.toml)) |
| **Live Mainnet Contract (`tella-policy`)** | [`CBZAPWINBEP3OD5OJGF53R5FHTHDPRMU5ANA3YEKLIQBIPB42DEGMFX5`](https://stellar.expert/explorer/public/contract/CBZAPWINBEP3OD5OJGF53R5FHTHDPRMU5ANA3YEKLIQBIPB42DEGMFX5) ([deploy tx](https://stellar.expert/explorer/public/tx/b5dd323a0d571244af75053d64801638424522e3c610d60f76a835cc7742f2d2) · [`set_policy` tx](https://stellar.expert/explorer/public/tx/b174113532eae151f9172a42410a2061bf8211c96d25d8d16617021f601c3910) · [live Mainnet user `send_or_hold` tx](https://stellar.expert/explorer/public/tx/8a57b14619d28deb6e56fdf18815ed07deab990a7e8f67404379b5ab60676520)) |
| **Live Testnet Contract (`tella-policy`)** | [`CCLQQY5T4EL4X63EBIYVU72Q4XW2WDNZGCVIUQW6PKPSNHDMU6YLGW4L`](https://stellar.expert/explorer/testnet/contract/CCLQQY5T4EL4X63EBIYVU72Q4XW2WDNZGCVIUQW6PKPSNHDMU6YLGW4L) ([deploy tx](https://stellar.expert/explorer/testnet/tx/4557f92769c43ff174e2e070e78fb77bd74c0bf403046c59a5e43cca337a5756) · [live `set_policy` tx](https://stellar.expert/explorer/testnet/tx/05e2e53b46315bcbc38651ea03758bb6a3b5751933af38b6747f7abc136ef709)) |
| **Organization / Maintainer** | TELLA CORE LTD (`tella-cash` GitHub Org) — *[Add lead team bios & LinkedIn/GitHub handles before submitting]* |

---

## 2. Executive Summary & Ecosystem Value (40 pts)

### The Problem on Stellar Today
Stablecoin adoption in mobile-first markets (e.g., Nigeria and cross-border remittance corridors) stalls at two friction points:
1. **Onboarding drop-off:** New users must install a standalone wallet app, manage seed phrases, acquire XLM reserves, and add a USDC trustline before receiving their first dollar.
2. **Catastrophic mobile theft risk:** On a stolen unlocked phone, conventional hot wallets and chat bots can be drained in seconds with no on-chain cooling-off period or independent freeze switch.

### The Tella Stellar Solution
**Tella Stellar** embeds a **USDC wallet directly inside WhatsApp and Telegram** backed by **Protocol 27 Stellar Smart Contracts**:
- **Zero-app, zero-XLM onboarding:** Atomic Stellar sponsored reserves (`beginSponsoringFutureReserves`) and gasless OpenZeppelin Relayer Channels remove XLM and trustline friction for first-time users.
- **Out-of-band confirmation:** Nothing moves from a `"yes"` typed in chat — every send requires a single-use browser confirmation link verified by WebAuthn passkeys (Face ID / Touch ID) or a rate-limited PIN.
- **On-chain spend caps & 24-hour timelocked escrows (`tella-policy`):** Transfers above a user-configured threshold are escrowed on-chain in Circle's USDC Stellar Asset Contract (SAC) for 24 hours, giving owners a full day to cancel unauthorized activity.
- **Asymmetric panic freeze:** A zero-login panic code or registered guardian can freeze outbound transfers and block pending hold releases on-chain from any device — while **only the owner** can unfreeze or cancel holds.

### Why Stellar & How We Complement Existing SCF Projects
- **Stellar-native lock-in:** Built specifically around Circle USDC SAC (`SEP-41`), Protocol 27 Soroban smart contracts (`wasm32v1-none`), atomic sponsored reserves, Stellar RPC `getEvents`, CAP-51 `secp256r1` passkeys (`smart-account-kit`), OpenZeppelin Relayer, and `SEP-1/10/24` anchor rails.
- **Differentiation vs. ecosystem peers:**
  - *vs. Azza (SCF R44):* Fully **open-source (MIT)** with verifiable **on-chain timelocks & asymmetric guardian panic-freeze** rather than opaque custodial chat-bot execution, plus dual WhatsApp + Telegram support.
  - *vs. Veil / Standalone Passkey Wallets:* Meets non-crypto users directly inside WhatsApp/Telegram without app installs, while adopting the same CAP-51 passkey + OpenZeppelin Relayer security standard.
  - *vs. Stellar Alerts:* Goes beyond read-only notifications into full policy-enforced payment execution.
  - *Reusable Public Good:* `contracts/tella-policy` is modular and open-source so any Stellar wallet, disbursement tool, or remittance app can adopt on-chain 24h timelocks and asymmetric guardian freezes.

---

## 3. Technical Architecture Blueprint (Mandatory Pre-Screen)

```mermaid
flowchart LR
    U["WhatsApp / Telegram User"] --> W["Next.js 16 App Router\n/api/whatsapp · /api/telegram"]
    W --> A["Intent Router\nTier-0 fast-path + local fallback"]
    A --> DB[("Supabase Postgres\n29 Migrations + RLS")]
    A --> C["Single-Use Confirm Page\n/confirm/:token\nCAP-51 Passkey / PIN"]
    C --> REL["OpenZeppelin Relayer\n(Gasless Channels)"]
    REL --> RPC["Stellar RPC\nlib/wallet/rpc.ts"]
    RPC --> SC["tella-policy Contract\nProtocol 27 · wasm32v1-none"]
    SC --> SAC["Circle USDC SAC\n(CCW67...JMI75 Mainnet)"]
    SW["Always-On Worker (Fly.io)\nStellar RPC getEvents"] --> INT["/api/internal/stellar-payment"]
    INT --> U
    U -.->|"V2 Off-Ramp"| ANC["Licensed SEP-10 / SEP-24 Anchor"]
```

### Smart Contract Storage, TTL & Authorization Model (`contracts/tella-policy`)

| Storage Tier | Key | Data | Security & Scalability Rationale |
|--------------|-----|------|----------------------------------|
| `instance()` | `Admin`, `Token`, `NextHoldId`, `Paused` | Global config | Bounded (< 1 KB); `Admin` and USDC SAC `Token` pinned once in atomic `__constructor` (CAP-0058). Never holds per-user maps. |
| `persistent()` | `Policy(Address)` | `SpendPolicy` | Fine-grained per-owner key eliminates 64 KB limit & CAP-63 write contention. |
| `persistent()` | `DailySpend(Address)` | `DailySpendWindow` | Rolling 24h cumulative spend checked with checked `i128` arithmetic. |
| `persistent()` | `Frozen(Address)` | `bool` | Per-owner panic-freeze state. |
| `persistent()` | `Hold(u64)` | `HeldTransfer` | Escrowed timelock record using `env.ledger().timestamp()` (never TTL expiry). |

- **Proactive TTL Extension:** Every state write bumps TTL (`30d` threshold → `120d` extension at `17,280` ledgers/day).
- **Authorization Tree:**
  - `send_or_hold`: Calls outer-layer `owner.require_auth()` **before** invoking nested `token.transfer(&owner, ...)` (eliminates middleware auth-tree replay).
  - `freeze`: Calls `caller.require_auth()` and accepts `owner` OR registered `policy.guardian`.
  - `unfreeze` & `cancel_hold`: Strictly `owner.require_auth()`. `cancel_hold` remains callable while frozen or paused (safe-exit invariant).
  - `pause` / `unpause` / `upgrade`: Strictly storage-loaded `Admin` `require_auth()` (Mainnet admin will be a hardware/multisig account, never a hot key).
- **Events (CAP-0067):** All mutations emit typed `#[contractevent]` structs (`PolicyUpdated`, `SendExecuted`, `SendHeld`, `HoldReleased`, `HoldCancelled`, `AccountFrozenEvent`, `AccountUnfrozenEvent`, `ContractPausedEvent`, `ContractUnpausedEvent`, `ContractUpgradedEvent`).

---

## 4. Team Capability, Proven Code & Security Readiness (30 pts)

### Already Shipped & Verifiable Today (Prior to Grant Funding)
- **Live Protocol 27 Testnet Contract:** Deployed at `CCLQQY5T4EL4X63EBIYVU72Q4XW2WDNZGCVIUQW6PKPSNHDMU6YLGW4L` (`15,622` bytes / `15.26 KB` optimized `wasm32v1-none`, 17 exported functions, verified live on Stellar Testnet RPC via `scripts/verify-deployments.ts --live`).
- **Live Public Web App:** https://s-tella-r.vercel.app serving live RPC/contract health at `/api/health/stellar` and SEP-1 metadata at `/.well-known/stellar.toml`.
- **Automated Verification Suite (100% Green CI on `main`):**
  - `10/10` Rust contract tests (`7` deterministic unit tests with exact `env.auths()` tree assertions, `event.to_xdr()` checks, `get_ttl()` checks, and committed `test_snapshots/` + `3` `proptest!` suites verifying USDC conservation, 24h daily caps, and frozen-account zero-outflow across randomized inputs).
  - `24/24` TypeScript unit test suites (`628/628` assertions), strict `tsc --noEmit`, ESLint, and Next.js 16 production build.
- **Mainnet-Prep Modules Already Merged:** Atomic 4-op sponsored-reserves builder ([`lib/wallet/stellar.ts`](../lib/wallet/stellar.ts)), on-chain freeze/policy RPC clients ([`lib/wallet/policy-contract.ts`](../lib/wallet/policy-contract.ts)), Stellar RPC `getEvents` worker ([`workers/stellar-stream-worker.ts`](../workers/stellar-stream-worker.ts)), and OpenZeppelin Relayer adapter ([`lib/wallet/smart-account.ts`](../lib/wallet/smart-account.ts)).

### 11-Point Contract Security & Soroban Audit Bank Readiness
- [x] Storage-loaded admin `require_auth()` on all privileged operations
- [x] Outer-layer `owner.require_auth()` before every nested SAC `token.transfer`
- [x] Atomic `__constructor` (CAP-0058) — zero front-runnable `initialize()`
- [x] Token contract fixed in `__constructor` (no caller-supplied token addresses)
- [x] Checked `i128` math + strict `amount > 0` validation
- [x] Fine-grained `#[contracttype]` persistent keys (no unbounded maps in `instance()`)
- [x] Proactive `extend_ttl` on every write; timelocks use ledger timestamp, never TTL expiry
- [x] Bounded loops / O(1) ledger footprint per invocation
- [x] Structured `#[contractevent]` structs on all state mutations
- [x] Gated SEP-49 `upgrade()` + emergency `pause()` with safe-exit `cancel_hold`
- [x] `cargo clippy -D warnings`, RustSec advisory audit (`rustsec/audit-check@v2`), and Stellar Protocol 27 static security invariants enforced on every push in `.github/workflows/ci.yml`, plus CoinFabrik Scout (`coinfabrik/scout-actions@v3.2`) wired in `.github/workflows/scout.yml`
- [ ] **Tranche 2 Gate (Pre-Scale):** Soroban Audit Bank external firm review and OpenZeppelin Monitor runtime alerts on Mainnet

---

## 5. 4-Month Milestone Plan, Itemized Budget & On-Chain KPIs (30 pts)

> **Budget Policy:** 100% engineering, smart contract development, testing, and security infrastructure. **\$0** allocated to marketing, token airdrops, or unrelated legal/ops.

### Tranche 1 — Non-Custodial Passkey Smart Accounts & E2E Testnet Loop (Weeks 1–5 · \$30,000)
- **Concrete Technical Deliverables:**
  1. Integrate `@stellar/smart-account-kit` (CAP-51 `secp256r1` passkeys) into `/confirm/[token]` so browser WebAuthn signs Soroban auth payloads directly and submits via OpenZeppelin Relayer (`lib/wallet/smart-account.ts`), removing server-held private keys.
  2. Persist on-chain `hold_id` (migration `0029`) and wire `/api/cron/release-holds` to call `tella-policy.release_hold()` + `/panic` to call `tella-policy.freeze()` end-to-end on Testnet.
  3. Deploy `workers/stellar-stream-worker.ts` in `STELLAR_EVENT_SOURCE=rpc` mode against Testnet `tella-policy` events and publish verifiable Testnet end-to-end transaction receipts (onboarding, immediate send, 24h hold, guardian freeze, hold cancel).
- **Itemized Budget:**
  - Smart Account & Relayer Engineering (2 engineers × 5 wks): \$22,000
  - Backend / RPC Worker & E2E Test Suite: \$6,000
  - Testnet RPC / Relayer / Staging Infrastructure: \$2,000

### Tranche 2 — Security Hardening, Audit Bank Readiness & Stellar Mainnet Launch (Weeks 6–11 · \$35,000)
- **Concrete Technical Deliverables:**
  1. Add CoinFabrik `cargo scout-audit` + OpenZeppelin Security Detectors to `.github/workflows/ci.yml` with zero Critical/High findings; add mainnet-fork rehearsal tests (`stellar snapshot create` + `Env::from_ledger_snapshot_file`) and `cargo-mutants` mutation checks.
  2. Complete Soroban Audit Bank readiness package (threat model, fix-log, regression tests) and remediate all audit findings.
  3. Deploy `contracts/tella-policy` to **Stellar Mainnet** with a hardware/multisig `admin` and Circle Mainnet USDC SAC (`CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75`); commit `.deployments/mainnet.json`.
  4. Launch dedicated Mainnet production domain (`https://stellar.tella.cash`), Mainnet Supabase DB (`migrations/0001–0029`), Mainnet RPC `getEvents` worker, OpenZeppelin Monitor alerts, and Mainnet SEP-1 `stellar.toml`.
- **Itemized Budget:**
  - Smart Contract Security Engineering, Fork & Mutation Testing: \$18,000
  - Mainnet Cutover, Multisig Admin & OpenZeppelin Monitor Integration: \$12,000
  - Production Mainnet RPC, Sponsor XLM Reserves & Dedicated Infra: \$5,000

### Tranche 3 — SEP-10 / SEP-24 Anchor Off-Ramp & Mainnet Traction KPIs (Weeks 12–16 · \$30,000)
- **Concrete Technical Deliverables:**
  1. Implement standards-compliant **SEP-10** web authentication and **SEP-24** interactive withdrawal adapter (`lib/anchors/sep10.ts`, `lib/anchors/sep24.ts`) integrating a licensed Stellar anchor for live NGN/local-currency cashouts (zero hardcoded FX rates).
  2. Publish open-source developer SDK / integration guide for third-party wallets adopting `contracts/tella-policy` on Mainnet.
  3. Deliver verified Mainnet analytics report and meet all panel-ratified Tranche #3 on-chain KPIs below.
- **Itemized Budget:**
  - SEP-10 / SEP-24 Anchor Integration & Automated Tests: \$20,000
  - Open-Source Policy SDK Documentation & Mainnet Observability: \$7,000
  - Production Infra & Anchor Sandbox/Mainnet Testing: \$3,000

### Panel-Ratified Tranche #3 On-Chain KPI Commitments (Mainnet)

| On-Chain Metric | Target at Month 4 (Tranche #3 Release) | Verification Source |
|-----------------|----------------------------------------|---------------------|
| **Mainnet Smart Contract Uptime & Security** | `tella-policy` live on Mainnet, `0` critical security incidents, `cargo scout-audit` clean | `.deployments/mainnet.json` + StellarExpert + CI |
| **Active Mainnet Stellar Accounts Provisioned** | **≥ 500** unique funded Mainnet accounts interacting with `tella-policy` / USDC SAC | Stellar RPC / Hubble BigQuery |
| **Mainnet Policy-Protected Transactions** | **≥ 2,000** verified `SendExecuted` / `SendHeld` / `HoldReleased` contract invocations | StellarExpert contract event log |
| **Mainnet USDC Volume Settled** | **≥ \$50,000** cumulative USDC settled through Tella Stellar Mainnet | On-chain `tella-policy` + USDC SAC volume |

---

## 6. Risk Register & Mitigations

| Risk | Mitigation |
|------|------------|
| **Key compromise on legacy custodial wallets** | Eliminated in Tranche 1 via non-custodial CAP-51 `smart-account-kit` passkeys + OpenZeppelin Relayer; Testnet MVP explicitly labeled and never used for real mainnet funds. |
| **WhatsApp/Telegram webhook or API outages** | Dual-channel architecture (`lib/messaging/providers.ts`), atomic inbound message dedup, and browser-accessible `/panic` freeze independent of chat providers. |
| **Anchor liquidity / regulatory variance in NGN** | Tella never holds fiat or runs unlicensed bank custody; Tranche 3 delegates fiat rails strictly to licensed Stellar SEP-24 anchors. |
| **Contract bug or emergency exploit** | `pause()` circuit breaker gated by multisig `Admin` halts outbound flows while `cancel_hold()` guarantees users can always reclaim escrowed USDC; SEP-49 `upgrade()` enables audited remediation. |
