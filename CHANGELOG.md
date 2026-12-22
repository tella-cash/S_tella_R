# Changelog

All notable changes to tella are documented here.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).
This project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

---

## [Unreleased]

### Added

- `/contacts` chat command: lists saved beneficiaries (scoped to the sender,
  four per page) with `Send to`, `Rename` and `Remove` actions. On Telegram
  these are inline buttons; on WhatsApp the same commands are typed. Removing a
  contact asks for an explicit yes first, and a stale button can never delete a
  different contact. Quick-send starts the normal guided send, so limits, holds
  and PIN/passkey confirmation are unchanged.
- `tella-deposit-router`: read-only `get_muxed_summary(muxed_id)` returning the
  route and virtual balance in one simulation (`MuxedSummary`), and
  `get_version()` matching `tella-policy`.
- Unit tests for `lib/auth/rate-limit.ts`: lockout after consecutive failed
  attempts, clean expiry after the cooldown, and fail-closed behaviour on every
  database failure mode.
- `LiveRegion` component and screen-reader announcements for wallet connection,
  RPC status, copy confirmations and transaction outcomes on `/demo` and
  `/confirm/[token]`.

- A refused send now says whether the wallet is still activating or not yet
  set up, and what to do about it.
- `/status` chat command: network, linked Telegram username, truncated
  address, USDC trustline, PIN/Passkey enrollment and freeze state.
- CAP-71 delegated-policy builder preview on `/demo`, showing the exact
  `authorize_delegate` arguments and XDR without signing or submitting.
- Self-custodial Stellar wallets: a Stellar keypair per user, generated
  server-side and envelope-encrypted at rest (`lib/wallet/secret-envelope.ts`,
  AES-256-GCM). Wallet provisioning funds the account via Friendbot and
  establishes the USDC trustline, resuming safely if interrupted mid-flight
  (`lib/wallet/provision.ts`).
- `workers/stellar-stream-worker.ts`: a standalone process holding one
  global Horizon payments stream, replacing the Circle webhook's role in
  detecting incoming transfers — Vercel Functions can't hold an indefinite
  SSE connection, so this runs outside them.
- `migrations/0024`–`0028`: schema for the encrypted wallet secret, the
  streaming worker's resume cursor, once-only Stellar-operation processing,
  and safe-retry transaction bookkeeping.
- `SECURITY.md`, `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md`, `LICENSE` — OSS
  hygiene docs.
- Local fallback decoder (used without `SENDAM_AI_BASE_URL`) understands
  hold / pending-send cancellation phrasings, spend-limit questions and more
  help and send-history variations, without loosening the strict `SEND` rules.
- `/admin` shows the active Stellar network as a `Testnet MVP` / `Mainnet`
  badge and a `tella-policy` card with the contract ID linked to
  StellarExpert, or `pending_deploy` when no contract ID is configured
  (`lib/admin/contract-status.ts`). `/api/admin/stats` returns the same as
  `network`.
- `/admin` contract cards now cover both Protocol 30 contracts,
  `tella-policy` and `tella-deposit-router`: a protocol badge from the
  deployment manifest, the SEP-55 WASM hash, and the live contract-instance
  TTL (plus the WASM hash it actually executes) read over Stellar RPC with a
  4s timeout. A failed RPC read degrades that card to "TTL unavailable" with
  a fixed reason and never fails the page.
- `/admin` growth charts with a 7d / 30d toggle (`?range=7d|30d`): daily send
  volume, new sponsored wallets and newly verified channels split Telegram /
  WhatsApp, bucketed in Postgres by `migrations/0031_admin_daily_series.sql`
  and drawn as plain SVG. `/api/admin/stats` accepts the same `range`.

### Changed

- `recordAuthAttempt` now refuses an attempt when the database reply carries no
  boolean verdict, instead of passing `allowed: undefined` to the caller.
- Keyboard focus rings on links and buttons, 44px minimum touch targets, labelled
  inputs on `/demo`, and Escape-to-close on the mobile navigation menu.
- **Migrated from Circle's "Arc" chain to Stellar.** The
  `@circle-fin/developer-controlled-wallets` SDK has no Stellar support at
  all (no entry in its blockchain enum, no Stellar account model), so this
  was a full custody-layer rewrite rather than a config change. See
  `migrations/README.md`'s "Arc → Stellar migration" section for the full
  rationale and the schema changes involved.
- Address recognition switched from a hand-rolled `0x` + 40-hex-char regex
  (`isEvmAddress`) to the Stellar SDK's own `StrKey.isValidEd25519PublicKey`
  (`isStellarAddress`), and address handling is no longer case-normalized —
  Stellar's base32 StrKey encoding is case-significant, unlike EVM hex.
- Send execution is now synchronous: Stellar's `submitTransaction` returns
  pass/fail immediately, replacing Circle's submit-now/confirm-later-via-webhook
  model. A signed payment's XDR is persisted before submission so a crash
  mid-send can retry with the identical envelope instead of risking a
  second payment.
- The testnet faucet flow now points users at `faucet.circle.com` directly
  instead of an in-app asset-selection flow — Circle's programmatic faucet
  API requires a mainnet-verified account this deployment doesn't have, the
  same gate that already existed as a fallback.
- User-facing copy (chat replies, legal pages, admin dashboard, landing
  page) updated from Arc/Circle-custody language to Stellar/self-custody
  language.

### Removed

- The Circle webhook route and its signature-verification and
  notification-dedup modules (`app/api/circle-webhook/`, `lib/circle/`).
- `@circle-fin/developer-controlled-wallets` dependency, replaced by
  `@stellar/stellar-sdk`.
- The in-chat testnet faucet asset-selection flow (`native`/`USDC`/`EURC`
  choice) — no longer needed once faucet requests point at the web faucet.

[Unreleased]: https://github.com/tella-cash/tella-cash/commits/main
