# Funding & Operational Budget (`tella-cash/S_tella_R`)

**Tella Stellar** is an open-source WhatsApp & Telegram **Stellar Mainnet USDC** wallet with zero-XLM sponsored onboarding and Protocol 30 Soroban smart contracts (`tella-policy` and `tella-deposit-router`).

Following **108 merged PRs**, **130 closed issues**, and **252 commits since December 1, 2026**, the project is live on Stellar Mainnet (`https://s-tella-r.vercel.app`, `@TellaStellarBot`, `tella-policy` `CBZAPWINBEP3OD5OJGF53R5FHTHDPRMU5ANA3YEKLIQBIPB42DEGMFX5`) and accepted into **Drips Wave**.

## Monthly Operating Grant Request: $200 / month

To sustain live Mainnet infrastructure, keep the codebase tightly aligned with the roadmap, and move WhatsApp Cloud API into production, Tella Stellar requests **$200/month** allocated across three operational categories:

| Category | Monthly Allocation | Share | Purpose |
| :--- | :---: | :---: | :--- |
| **Stellar Mainnet Sponsor Wallet (XLM)** | **$80** | 40% | Zero-XLM user onboarding (`createAccount` + USDC trustline base reserves), fee-bump sponsorships, Protocol 30 contract upgrade/deploy rent, and TTL extensions. |
| **WhatsApp Business Cloud API** | **$70** | 35% | Meta WhatsApp Cloud API conversation charges, verified business sender upkeep, and Twilio sandbox/fallback testing for `/api/whatsapp/meta` and `/api/whatsapp`. |
| **Social Media & Community Growth** | **$50** | 25% | Demo videos, release announcements, Drips Wave contributor onboarding, and community outreach to drive real wallet usage and retention. |
| **Total** | **$200** | **100%** | |

## Verified Spend to Date (On-Chain Mainnet)

- **Mainnet contract & live flow fees already paid:** **17.8801106 XLM** across 6 verified transactions (WASM upload, `tella-policy` deploy, smoke test, sponsored account activation, USDC deposit, and policy send).
- **Remaining Mainnet admin wallet balance:** **1.5000000 XLM** (`GCO56Q2P…OZQQ`) — nearly depleted and needs replenishment before onboarding more users.
- **Off-chain infrastructure (Vercel, Supabase, Fly.io, Validation Cloud RPC, messaging setup):** self-funded to date (exact USD receipts maintained off-repo unless added to [`docs/FUNDING_AND_BUDGET.md`](docs/FUNDING_AND_BUDGET.md)).

## Next Phase: Onboarding Users at Scale

With the core engineering complete (**108 merged PRs**, **130 closed issues**, **4/4 CI green**), the next phase is **mass user onboarding** — bringing real users onto Stellar Mainnet USDC through Telegram (`@TellaStellarBot`) and WhatsApp Cloud API with zero-XLM sponsored accounts, supported by active social media demos and outreach.

## Full Details & Post-Merge Roadmap Alignment

- **Full Grant Proposal, KPIs & Verification:** [`docs/FUNDING_AND_BUDGET.md`](docs/FUNDING_AND_BUDGET.md)
- **Post-Merge Alignment Audit (108 PRs Reviewed):** [`docs/POST_MERGE_ALIGNMENT_AUDIT.md`](docs/POST_MERGE_ALIGNMENT_AUDIT.md)
- **SCF Build Proposal:** [`docs/SCF_BUILD_PROPOSAL.md`](docs/SCF_BUILD_PROPOSAL.md)
- **Live RPC & Contract Health:** `https://s-tella-r.vercel.app/api/health/stellar`
