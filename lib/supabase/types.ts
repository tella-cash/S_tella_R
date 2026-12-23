import type { MessageProvider } from "@/lib/messaging/processed-messages";

export type OnboardingStep = "awaiting_name" | "completed";
export type WalletStatus = "none" | "pending" | "active" | "failed";
export type WhatsAppChannel = "twilio" | "meta";

export interface tellaUser {
  id: string;
  whatsapp_number: string;
  whatsapp_channel: WhatsAppChannel;
  profile_name: string | null;
  onboarding_step: OnboardingStep;
  /**
   * @deprecated Arc-era Circle wallet id. No longer written; left as a
   * historical marker of who was ever provisioned on Arc. See the Arc →
   * Stellar migration section of migrations/README.md.
   */
  circle_wallet_id: string | null;
  /** A Stellar "G..." StrKey public key since the Arc → Stellar migration. */
  wallet_address: string | null;
  wallet_status: WalletStatus;
  /** Envelope-encrypted Stellar secret key. See lib/wallet/secret-envelope.ts. */
  stellar_secret_ciphertext: string | null;
  pin_hash: string | null;
  pin_salt: string | null;
  /**
   * When the current PIN was set or last reset.
   *
   * Unfreezing requires a factor that predates the freeze, and without this
   * a PIN could not prove that. See migrations/0019_pin_set_at.sql.
   */
  pin_set_at: string | null;
  /**
   * Set when the account is frozen, cleared when it is lifted. Deliberately
   * NOT a wallet_status value — see migrations/0012_account_freeze.sql for
   * why, and lib/users/wallet-gate.ts for who is allowed to care.
   */
  frozen_at: string | null;
  frozen_reason: string | null;
  frozen_source: FreezeSource | null;
  /** scrypt hash of the freeze-only panic code. Never authorizes anything. */
  panic_code_hash: string | null;
  created_at: string;
  updated_at: string;
}

export type FreezeSource =
  | "whatsapp"
  | "telegram"
  | "panic_code"
  | "web"
  | "operator"
  | "auto";

export type PendingActionKind = "flow" | "confirm" | "send" | "save_beneficiary";

/**
 * Backend-initiated multi-turn conversation state — one active conversation
 * per user, upserted on user_id. Runs entirely through sendam-ai's stateless
 * POST /flow/start + POST /decode {token} mechanism (see
 * lib/sendam-ai/client.ts): this row just stores the opaque token between
 * messages and forwards it back, it never parses the token's contents.
 * Pending sends live in their own table (`PendingSend` below) so that
 * starting a new send never collides with this or with another still-
 * pending send.
 */
export interface PendingAction {
  id: string;
  user_id: string;
  kind: PendingActionKind;
  payload: PendingActionPayload;
  expires_at: string;
  created_at: string;
}

/**
 * A destructive action proposed in one message and carried out in the next.
 *
 * Shares the table with `flow` because it shares the property that matters:
 * one per user, upserted, short TTL. It does NOT share the mechanism —
 * nothing about resolving one of these touches sendam-ai, and that is the
 * entire point. The freeze confirmation has to work when the decoder is the
 * thing that is down. See lib/agent/confirm-action.ts.
 */
export interface ConfirmPendingPayload {
  action: "freeze";
  source: FreezeSource;
  reason: string;
}

/**
 * The guided send, held one question at a time.
 *
 * Shares the table with `flow` and `confirm` for the same reason they share it
 * with each other: one per user, upserted, short TTL. Like `confirm` and
 * unlike `flow`, it touches sendam-ai at NO point — the recipient and the
 * amount are parsed locally by lib/agent/send-flow.ts.
 *
 * That is not a performance choice. This is the composition half of a
 * transfer, and the file that decides how much money moves is the last one
 * that should ask a language model to interpret a number. The decoder still
 * handles free-form sends ("send 5 to chidi"), where a wrong reading produces
 * a confirm prompt the user can read and reject; here the user is answering a
 * question we asked, so the answer is parsed with an anchored pattern or not
 * accepted at all.
 *
 * `kind: "send"` was already permitted by the CHECK constraint that migration
 * 0021 rewrote, so this needs no migration.
 */
export interface SendFlowPendingPayload {
  action: "send";
  step: "recipient" | "amount";
  /**
   * Exactly what the user picked or typed at the recipient step, unresolved.
   *
   * Stored raw on purpose. Resolving it to an address here would freeze a
   * lookup for the length of the conversation, and startSendFlow already does
   * that resolution immediately before the limits check — so a beneficiary
   * deleted, or a recipient whose wallet finished provisioning, in the seconds
   * between the two questions is read correctly rather than from a snapshot.
   */
  recipient?: string;
  /**
   * Set when the amount arrived before the recipient — "send 5", or a bare
   * "5" answered to "who are you sending to?". Held so the next question is
   * "5 USDC to who?" rather than starting the pair over.
   */
  amount?: string;
}

/**
 * "Remove this saved contact?", held until the user says yes or no.
 *
 * Stored under `kind: "confirm"` like the freeze confirmation, so it needs no
 * migration: one per user, upserted, short TTL, resolved locally with no
 * decoder call. `beneficiaryId` is what gets deleted — the label is carried
 * only for the reply text and to refuse a stale "Yes, remove X" tap that was
 * drawn for a different contact.
 */
export interface DeleteBeneficiaryPendingPayload {
  action: "delete_beneficiary";
  beneficiaryId: string;
  label: string;
}

/** "What should this contact be called now?", waiting for the new name. */
export interface RenameBeneficiaryPendingPayload {
  action: "rename_beneficiary";
  beneficiaryId: string;
  label: string;
}

export type PendingActionPayload =
  | FlowPendingPayload
  | ConfirmPendingPayload
  | SendFlowPendingPayload
  | BeneficiaryPendingPayload
  | DeleteBeneficiaryPendingPayload
  | RenameBeneficiaryPendingPayload;

/**
 * "Want to save this recipient?", held between messages.
 *
 * Shares the table with `flow`, `confirm` and `send` for the reason they all
 * share it: one per user, upserted, short TTL. Like `confirm` and `send`, and
 * UNLIKE `flow`, it touches sendam-ai at no point — and that is the whole
 * reason this shape exists.
 *
 * It used to be a `flow` row: the recipient lived inside an opaque sendam-ai
 * token and the only way to read a reply was to send it back to /decode. That
 * made a courtesy question depend on a network call twice over. Minting the
 * token happened BEFORE the question was sent, inside one try/catch, so a
 * single /flow/start timeout — or, far more often, a circuit breaker that
 * /decode had already tripped — meant the user was simply never asked, with
 * nothing but a log line to say so and no second chance, because by then the
 * send was finished and its row was gone.
 *
 * So the recipient is stored here in the clear and the answer is read by
 * lib/agent/beneficiary-flow.ts, which is anchored patterns and nothing else.
 * The decoder was never doing the part that needed judgement: an unrecognised
 * reply is offered back as a proposed name ("Did you mean to save them as
 * X?"), which is self-correcting in a way a model's guess is not.
 */
export interface BeneficiaryPendingPayload {
  action: "save_beneficiary";
  /**
   * Which question is outstanding.
   *
   * `confirm` — "save them?", answered yes/no, or with a name the user
   * assumed we were asking for.
   * `name` — "what should we call them?", answered with the label itself.
   */
  step: "confirm" | "name";
  /**
   * The recipient, captured at send time rather than looked up later. The
   * send is already complete when this row is written, so there is nothing
   * left to re-resolve — and a name the user gives ten minutes from now must
   * attach to the address the money actually went to.
   */
  recipientAddress: string;
  recipientUserId: string | null;
  recipientWhatsappNumber: string | null;
  /** How the recipient was described in the receipt, for the question text. */
  suggestedLabel: string;
  /**
   * A name read out of an unrecognised reply at the `confirm` step, waiting
   * for a yes. Set only alongside `step: "confirm"`; a yes then saves under
   * it directly instead of asking for a name that was already given.
   */
  proposedLabel?: string;
}


/**
 * A pending send. No per-user uniqueness — a user can have several of
 * these at once, each with its own confirm link (the link token IS the
 * row id). Deleted on execution or cancellation, or left to expire (5 min
 * TTL) if the user never confirms.
 */
export interface PendingSend {
  id: string;
  user_id: string;
  payload: SendPayload;
  expires_at: string;
  created_at: string;
  /** Set when a confirm won the race and the transfer was handed to Circle. */
  claimed_at: string | null;
  /** How a claimed send resolved. 'unknown' means it may or may not have landed. */
  outcome: "sent" | "failed" | "unknown" | null;
}

export type HeldSendState =
  | "holding"
  | "executing"
  | "sent"
  | "failed"
  | "unknown"
  | "cancelled";

/**
 * A send that was authorized on a normal confirm link and then embargoed.
 *
 * Not an unconfirmed send: the user already proved their factor. Only
 * execution is delayed, which is what makes it safe for a cron job to carry
 * out later without a further gesture. See migrations/0015_held_sends.sql.
 */
export interface HeldSend {
  id: string;
  user_id: string;
  payload: SendPayload;
  authorized_at: string;
  release_at: string;
  state: HeldSendState;
  cancelled_at: string | null;
  cancelled_by: string | null;
  /** @deprecated Arc-era field, no longer written. Completion for a released
   *  hold is recorded on its tella_transactions row instead (see
   *  lib/transactions/repository.ts's completeStellarSend). */
  circle_transaction_id: string | null;
  /** tella-policy hold id when the funds sit in on-chain escrow
   *  (migrations/0029). Null or absent for an off-chain hold. */
  onchain_hold_id?: string | number | null;
  created_at: string;
}

export interface SendPayload {
  /** The USDC amount the user typed and what's transferred on-chain. */
  amount: string;
  /**
   * Naira equivalent at pending-creation time, computed for internal
   * record-keeping only — not shown in any user-facing message.
   */
  amountNgn: string;
  token: "USDC";
  recipientUserId: string | null;
  recipientName: string | null;
  recipientAddress: string;
  recipientWhatsappNumber: string | null;
  /**
   * Which channel this send was started from.
   *
   * Recorded so the confirm page can return the user to the chat they came
   * from. Without it the page falls back to `user.whatsapp_channel`, which
   * is where a Telegram sender used to be thrown — into an app that may hold
   * no tella conversation at all, with the receipt sitting somewhere else.
   *
   * Optional because rows created before this existed do not have it, and
   * a five-minute TTL means "before this existed" stops mattering quickly.
   */
  origin?: MessageProvider;
}

/** Payload for a pending flow conversation: the flow name (backend-defined,
 *  opaque to sendam-ai) and the signed continuation token to forward on the
 *  user's next reply. */
export interface FlowPendingPayload {
  flow: string;
  token: string;
  /**
   * Consecutive decodeFollowUp failures against this token.
   *
   * The row is deliberately kept when a decode fails, so the user's retry
   * hits the same token rather than the flow fabricating progress. But an
   * expired-server-side token throws forever, and while it does, EVERY
   * message the user sends is captured by the flow handler and answered with
   * the same error — for up to the full 15-minute TTL, whatever they
   * actually typed. Counting the failures is what lets the flow give up and
   * hand the conversation back.
   */
  failures?: number;
}

export interface Beneficiary {
  id: string;
  user_id: string;
  label: string;
  recipient_user_id: string | null;
  recipient_address: string;
  recipient_whatsapp_number: string | null;
  created_at: string;
}

export type TransactionDirection = "sent" | "received";
export type TransactionStatus = "submitted" | "complete";

export interface tellaTransaction {
  id: string;
  user_id: string;
  direction: TransactionDirection;
  amount_usdc: string;
  amount_ngn: string;
  token: string;
  counterparty_label: string | null;
  counterparty_address: string | null;
  tx_hash: string | null;
  /** @deprecated Arc-era field, no longer written. See stellar_operation_id. */
  circle_transaction_id: string | null;
  /** Horizon operation id (dedup key — see migrations/0028). */
  stellar_operation_id: string | null;
  /** Signed payment XDR, persisted before submission (see migrations/0027). */
  stellar_tx_xdr: string | null;
  status: TransactionStatus;
  created_at: string;
}
