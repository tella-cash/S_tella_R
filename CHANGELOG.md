# Changelog

All notable changes to tella are documented here.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).
This project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

---

## [Unreleased]

### Fixed

- With `STELLAR_USE_POLICY_CONTRACT=true`, a send that `tella-policy` escrows
  is now recorded as a held send (with its on-chain hold id) instead of being
  reported as sent. It is released with `release_hold`, and "cancel" and
  "freeze" refund it with `cancel_hold`. Needs `migrations/0029`.
- Contract calls that were refused, or never submitted, are reported as failed
  rather than "outcome unknown".

### Added

- `/.well-known/stellar.toml` now publishes a SEP-1 `[[CURRENCIES]]` entry for
  the configured USDC asset, and is covered by unit tests.
- `/api/cron/cleanup?dryRun=true` previews a purge, and every run reports exact
  per-table row counts, a total and any failed tables.
- Live Stellar ledger badge in the site footer
  (`Stellar Mainnet · Protocol 30 · Ledger #…`), read lazily from
  `/api/health/stellar` and linking to it, with a fixed size so a slow or
  offline RPC never shifts the layout.
- `tella-policy`: `get_owner_holds` lists an owner's active holds, and
  `batch_cancel_expired_holds` refunds up to 10 of them atomically, even while
  frozen or paused. Owners are now limited to 100 active holds at once.
  Requires a contract upgrade to take effect on deployed instances.
- `delegated_send_or_hold` on `contracts/tella-policy`: a delegated transfer at
  or above the owner's `hold_threshold` is escrowed through `transfer_from` as
  an owner-cancellable timelocked hold (`DelegatedSendHeld` event) instead of
  being sent, with the same delegate and owner checks as `delegated_send`.
- `scripts/deploy-deposit-router.ps1` deploys the deposit router to Mainnet or
  Testnet, and `/api/demo/testnet-sandbox` can verify either router read-only
  (`action: "verify_router"`). `STELLAR_DEPOSIT_ROUTER_CONTRACT_ID` now applies
  only to the active network.
- `/history` shows your last 5 USDC transactions (direction, amount,
  counterparty, time and a Stellar Expert link), with a "History page N"
  button to page back through older ones.
- `/unlink telegram` or `/unlink whatsapp` detaches a secondary messaging
  channel. It needs at least two active (verified) channels, so a user can
  never lock themselves out, and the removal only happens after a PIN or
  passkey on a single-use `/security/unlink/[token]` page. Removing the
  primary promotes the oldest remaining active channel, and both the remaining
  channels and the removed chat are told. Needs `migrations/0032_unlink_channel_token.sql`.
- WhatsApp Flows send composer: a submitted flow (`nfm_reply`) is read as
  recipient and amount fields, validated with the guided send's strict rules
  (`parseSendAmount`, `classifyRecipient`) and handed to the normal send path,
  which applies limits and issues the `/confirm/[token]` link. The Flow JSON is
  in `lib/meta/flows/send-composer.flow.json`; `sendSendComposerFlow` opens it
  when `META_WHATSAPP_SEND_FLOW_ID` is set. Malformed flow responses are dropped.
- `/demo` shows a scannable QR code next to the generated CAP-0084 `W...`
  deposit address. It is generated in the browser (`qrcode`), with no external
  requests, and carries the full address as its accessible label.
- `/demo` can set a real Testnet `tella-policy` spend policy from a connected
  Varial, MetaMask Stellar or LOBSTR wallet: the server prepares `set_policy`,
  the wallet signs it, and the page links the transaction on Stellar Expert.
- `signTransactionXdr(walletId, xdr, networkPassphrase)` in `lib/wallet/wallets-kit.ts`
  signs with Varial (Freighter), MetaMask Stellar Snap or LOBSTR, normalises
  their response shapes, and reports a declined signature as a friendly
  `WalletSignError` with code `rejected`.
- New passkeys are labelled by browser and platform ("Safari on iPhone"), and
  all passkey labels are stripped of markup and control characters and capped
  at 64 characters.
- The `/confirm` success card links to Stellar Expert and the public receipt
  page, with a share button. It no longer redirects to the chat on its own;
  the "Back to" button does that.
- `tella-policy` accepts up to 3 guardians (`set_guardians`). Any one can
  freeze; two can propose recovery to a new address, executable after 48 hours
  and cancellable by the owner until then. Recovery moves contract state and
  control of escrowed holds, not the Stellar account's signing keys.
- `tella-policy` beneficiary allowlist (max 25 per owner) with an optional
  `strict_allowlist` mode: sends to anyone else are timelocked, and batch and
  delegated sends to them are refused. While strict mode is on, adding a
  beneficiary or disabling the mode takes effect after at least 24 hours.
  Requires a contract upgrade to take effect on a deployed instance.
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

- The stream worker's RPC pollers back off after a failed poll (2s, 4s, 8s … up to 60s, plus
  random jitter) instead of retrying at the fixed poll interval, and drop back to the normal
  interval after the next healthy poll. Retry logs carry the attempt, the delay and the RPC host only.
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
