import type { tellaUser, PendingSend, SendPayload } from "@/lib/supabase/types";
import {
  claimPendingSend,
  deletePendingSend,
  markPendingSendOutcome,
} from "@/lib/pending_sends/repository";
import { buildSignedPayment, submitSignedPayment } from "@/lib/wallet/stellar";
import {
  getPolicyContractId,
  invokePolicySendOrHold,
  parseSendOrHoldOutcome,
  PolicyContractRejectedError,
  readOnChainHoldReleaseAt,
} from "@/lib/wallet/policy-contract";
import { TransactionFailedError } from "@stellar/stellar-sdk";
import { gateSpend } from "@/lib/users/wallet-gate";
import { checkSendLimits, formatLimitFailure, type LimitFailure } from "./limits";
import { HOLD_HOURS, tierFor } from "./tiers";
import { createHeldSend } from "@/lib/held_sends/repository";
import { raiseAlert } from "@/lib/observability/alerts";
import {
  reserveSend,
  releaseReservedSend,
  attachStellarTxXdr,
  completeStellarSend,
} from "@/lib/transactions/repository";
import { DAILY_WINDOW_HOURS } from "./limits";

export type ExecuteSendResult =
  | {
      ok: true;
      transactionId: string;
      amount: string;
      amountNgn: string;
      token: "USDC";
      recipientLabel: string;
      recipientAddress: string;
      recipientUserId: string | null;
      recipientWhatsappNumber: string | null;
    }
  | { ok: false; reason: "wallet_inactive" | "already_used" | "transfer_failed" }
  // The account is frozen. Distinct from wallet_inactive: nothing is wrong
  // with the wallet, the owner turned outbound off on purpose.
  | { ok: false; reason: "frozen" }
  // Distinct from transfer_failed: the transaction may have reached Stellar.
  // We must not tell the user their balance is unchanged.
  | { ok: false; reason: "transfer_unknown" }
  | { ok: false; reason: "limit"; failure: LimitFailure }
  /**
   * Authorized, but above the hold threshold, so it executes later.
   *
   * Not a failure. The user proved their factor and the transfer is queued;
   * what has changed is when it happens, and that they now have a day in
   * which to stop it.
   */
  | {
      ok: false;
      reason: "held";
      heldSendId: string;
      releaseAt: string;
      amount: string;
      recipientLabel: string;
      /** Set when tella-policy escrowed the funds: the timelock is on-chain. */
      onchain?: boolean;
    };

/**
 * Run a confirmed send. The caller owns whatever auth gate authorized it
 * (chat reply, biometric assertion, PIN). This module owns the side effects:
 * claim the pending row, check the money is there and within limits, submit
 * to Stellar, record how it went.
 *
 * The row is CLAIMED rather than deleted before the transfer. Claiming keeps
 * the same single-use guarantee — the conditional update is atomic, so a
 * duplicate confirm loses the race and bails — but leaves the row in place
 * across the Stellar submission. That matters because the previous delete-first
 * version threw away the only record of the attempt right before the part
 * that can time out, and then told the user "your balance is unchanged",
 * which it had no way to know. See migrations/0008_pending_send_claim.sql.
 */
export async function executePendingSend({
  user,
  pending,
}: {
  user: tellaUser;
  pending: PendingSend;
}): Promise<ExecuteSendResult> {
  // The authoritative spend gate. Everything earlier is advisory: the agent
  // checks at compose time so the user gets a useful message, but the row
  // can sit for five minutes and an account can be frozen inside that window
  // — which is precisely the window a freeze exists to act on.
  const gate = gateSpend(user);
  if (!gate.ok) {
    if (gate.reason === "frozen") {
      // Deliberately NOT deleted here. freezeAccount already removes every
      // unclaimed row for the user, so reaching this branch means the row
      // was created after the freeze, and deleting it silently would hide
      // that from anyone reading the table afterwards.
      return { ok: false, reason: "frozen" };
    }
    await deletePendingSend(pending.id);
    return { ok: false, reason: "wallet_inactive" };
  }
  // Belt and braces: gateSpend only checks wallet_status and wallet_address.
  // An 'active' wallet missing its signing key would be a data-integrity bug
  // elsewhere, not a real scenario setWalletActive can produce, but a send
  // must never proceed without something to sign it with.
  const secretCiphertext = user.stellar_secret_ciphertext;
  if (!secretCiphertext) {
    await deletePendingSend(pending.id);
    return { ok: false, reason: "wallet_inactive" };
  }

  const claimed = await claimPendingSend(pending.id);
  if (!claimed) {
    // Someone else already confirmed this one.
    return { ok: false, reason: "already_used" };
  }

  const p = claimed.payload;

  // Re-checked here even though the agent already checked when the link was
  // minted: the pending row can sit for five minutes, during which the
  // balance can drop and other sends can eat the daily allowance.
  const limits = await checkSendLimits({ user, amount: p.amount });
  if (!limits.ok) {
    // Nothing was sent, so the link is safely retired rather than left
    // claimed-but-unresolved.
    await deletePendingSend(claimed.id);
    return { ok: false, reason: "limit", failure: limits.failure };
  }

  // Above the threshold, authorization and execution come apart. The factor
  // has been proven; only the transfer waits. See lib/sends/tiers.ts.
  if (tierFor(Number.parseFloat(p.amount), limits.limits) === "hold") {
    const held = await createHeldSend({ userId: user.id, payload: p });

    // The confirm link is retired now rather than left to expire: it has done
    // its job, and a live link for a send that is already queued would let a
    // second tap queue it twice.
    //
    // Deliberately NOT marked "sent" first, unlike the branch below. Nothing
    // has been sent — the transfer is embargoed for twenty-four hours and the
    // tella_held_send row is its record. Writing "sent" here was a lie that
    // only ever surfaced if the delete then failed, and it surfaced in the
    // worst place: migration 0008's unresolved index exists so a person can
    // find transfers whose fate is unknown, and a row labelled "sent" is one
    // they would skip. Leaving the outcome null instead means a failed delete
    // shows up as "worth looking at", and the held-send row explains it.
    // ("held" is not an option: the CHECK constraint in 0008 admits only
    // sent/failed/unknown, and a migration to add a value that persists solely
    // when a DELETE fails is not worth the deploy-ordering hazard.)
    await deletePendingSend(claimed.id);

    return {
      ok: false,
      reason: "held",
      heldSendId: held.id,
      releaseAt: held.release_at,
      amount: p.amount,
      recipientLabel: recipientLabelFor(p),
    };
  }

  // THE AUTHORITATIVE DAILY GATE, and the last thing before the money moves.
  //
  // checkSendLimits above already did this arithmetic and produced a good
  // message — but it READ a total, and two confirms tapped at the same moment
  // read the same one and both passed. The row that would have made the first
  // visible to the second is written by sendReceiptAndFollowUp, after this
  // function has already returned. So the cap bounded a sequence of sends and
  // did nothing about a burst.
  //
  // This reserves and checks in a single statement, so exactly one of a burst
  // wins. It also writes the tella_transactions row the send was always going
  // to produce, just earlier — the ledger IS the reservation, which is why
  // there is no second table to keep in step with it.
  const reservation = await reserveSend({
    userId: user.id,
    amountUsdc: p.amount,
    amountNgn: p.amountNgn,
    dailyCap: limits.limits.daily,
    windowHours: DAILY_WINDOW_HOURS,
    counterpartyLabel: recipientLabelFor(p),
    counterpartyAddress: p.recipientAddress,
  });

  if (!reservation.ok) {
    // Nothing was sent and nothing was reserved, so the link is retired rather
    // than left claimed-but-unresolved — the same handling as a failed
    // checkSendLimits above.
    await deletePendingSend(claimed.id);
    return {
      ok: false,
      reason: "limit",
      // Over the cap and "could not establish that you are under it" are
      // different things to be told. The second is check_failed, the same
      // wording checkSendLimits uses when it cannot reach the balance API.
      failure:
        reservation.reason === "over_cap"
          ? {
              kind: "over_daily",
              cap: limits.limits.daily,
              alreadySent: reservation.already,
              requested: Number.parseFloat(p.amount),
            }
          : { kind: "check_failed" },
    };
  }

  const transfer = await performTransfer({
    userId: user.id,
    sendId: claimed.id,
    fromAddress: gate.address,
    secretCiphertext,
    transactionRowId: reservation.transactionId,
    payload: p,
  });

  if (transfer.ok) {
    // Marked, then deleted. That reads like a wasted write and is not: the
    // delete can fail, and the ordering decides what a surviving row says.
    // Marked-then-orphaned reads "this went through"; deleted-without-marking
    // would leave a claimed row with a null outcome, which migration 0008's
    // index reports as a transfer needing reconciliation against Stellar. One
    // extra round trip buys the difference between an accurate record and a
    // false alarm about someone's money.
    await markPendingSendOutcome(claimed.id, "sent");
    await deletePendingSend(claimed.id);

    return {
      ok: true,
      transactionId: transfer.transactionId,
      amount: p.amount,
      amountNgn: p.amountNgn,
      token: p.token,
      recipientLabel: recipientLabelFor(p),
      recipientAddress: p.recipientAddress,
      recipientUserId: p.recipientUserId,
      recipientWhatsappNumber: p.recipientWhatsappNumber,
    };
  }

  if (transfer.reason === "held_onchain") {
    // The funds left the wallet into the contract's escrow. Recorded as a held
    // send, so it is listed, cancellable and released like any other hold. The
    // reservation goes, because the held row now counts against the limits.
    try {
      const held = await createHeldSend({
        userId: user.id,
        payload: p,
        onchain: { holdId: transfer.holdId, releaseAt: transfer.releaseAt },
      });
      await releaseReservedSend(reservation.transactionId);
      await deletePendingSend(claimed.id);
      return {
        ok: false,
        reason: "held",
        heldSendId: held.id,
        releaseAt: held.release_at,
        amount: p.amount,
        recipientLabel: recipientLabelFor(p),
        onchain: true,
      };
    } catch (err) {
      // Money is in escrow and we failed to write it down. Keep the pending
      // row and the reservation as evidence, and get a person involved.
      console.error("[send] recording on-chain hold failed", {
        userId: user.id,
        sendId: claimed.id,
        holdId: transfer.holdId,
        txHash: transfer.txHash,
        err,
      });
      raiseAlert({
        kind: "transfer_unknown",
        message: `On-chain hold ${transfer.holdId} was created but could not be recorded. Send ${claimed.id}.`,
        context: { sendId: claimed.id, holdId: transfer.holdId, txHash: transfer.txHash },
        force: true,
      });
      await markPendingSendOutcome(claimed.id, "unknown");
      return { ok: false, reason: "transfer_unknown" };
    }
  }

  if (transfer.reason === "unknown") {
    // Row is deliberately NOT deleted — it's the record of a transfer
    // whose fate we don't know, and the index in migration 0008 exists
    // to find exactly these.
    //
    // The RESERVATION is kept too, and that is new. Previously an ambiguous
    // transfer produced no tella_transactions row at all, so money that may
    // well have left the wallet consumed no daily allowance and never appeared
    // in history. Keeping it is the conservative reading and the one that
    // matches what the user is told: that we cannot tell whether it went
    // through.
    await markPendingSendOutcome(claimed.id, "unknown");
    return { ok: false, reason: "transfer_unknown" };
  }

  // A definite rejection: isAmbiguousFailure established Horizon told us so,
  // so nothing moved and the reservation must not stand.
  await releaseReservedSend(reservation.transactionId);
  await markPendingSendOutcome(claimed.id, "failed");
  await deletePendingSend(claimed.id);
  return { ok: false, reason: "transfer_failed" };
}

export function recipientLabelFor(p: SendPayload): string {
  return (
    p.recipientName ??
    `${p.recipientAddress.slice(0, 6)}…${p.recipientAddress.slice(-4)}`
  );
}

export type TransferOutcome =
  | { ok: true; transactionId: string }
  | { ok: false; reason: "failed" | "unknown" }
  /** tella-policy escrowed the amount; nothing has reached the recipient. */
  | {
      ok: false;
      reason: "held_onchain";
      /** u64 as a decimal string, so it survives JSON and Postgres bigint. */
      holdId: string;
      releaseAt: string;
      txHash: string;
    };

/**
 * True when sends go through the on-chain tella-policy contract: the operator
 * opted in AND a contract ID exists for this network. Otherwise the classic
 * payment path is used.
 */
function usePolicyContract(): boolean {
  if (process.env.STELLAR_USE_POLICY_CONTRACT !== "true") return false;
  try {
    return getPolicyContractId() !== null;
  } catch (err) {
    // A malformed contract ID is found before anything is submitted.
    throw new PolicyContractRejectedError("Invalid tella-policy contract ID", {
      cause: err,
    });
  }
}

/** The side effects of performTransfer, replaceable in tests. */
const transferDeps = {
  usePolicyContract,
  invokePolicySendOrHold,
  readOnChainHoldReleaseAt,
  buildSignedPayment,
  submitSignedPayment,
  attachStellarTxXdr,
  completeStellarSend,
  raiseAlert,
};

export type TransferDeps = typeof transferDeps;

/**
 * Hand one transfer to Stellar and classify what came back.
 *
 * Extracted so the hold-release job can reuse it rather than grow a second
 * copy. That matters more than the usual do-not-repeat-yourself argument:
 * isAmbiguousFailure below is the most safety-critical function in this
 * repository, and a second, subtly divergent version of the handling around
 * it is how a transfer whose fate is unknown gets reported to a user as
 * definitely failed.
 *
 * Deliberately owns NO row lifecycle beyond attaching the built XDR and
 * completing the row on success — pending sends and held sends record their
 * OUTCOME in different tables with different rules, so each caller keeps
 * that bookkeeping and shares only the part that must not diverge.
 */
export async function performTransfer({
  userId,
  sendId,
  fromAddress,
  secretCiphertext,
  transactionRowId,
  payload,
}: {
  userId: string;
  sendId: string;
  fromAddress: string;
  secretCiphertext: string;
  /** The tella_transactions row reserveSend already created for this send. */
  transactionRowId: string;
  payload: SendPayload;
}, deps: TransferDeps = transferDeps): Promise<TransferOutcome> {
  try {
    if (deps.usePolicyContract()) {
      const result = await deps.invokePolicySendOrHold({
        ownerAddress: fromAddress,
        secretCiphertext,
        toAddress: payload.recipientAddress,
        amountUsdc: payload.amount,
      });
      const sendResult = parseSendOrHoldOutcome(result.outcome);

      if (sendResult.kind === "held") {
        // The hold exists whether or not this read succeeds, so a failed read
        // falls back to the default delay. An early release attempt is simply
        // refused by the contract and retried.
        const releaseAt = await deps
          .readOnChainHoldReleaseAt(fromAddress, sendResult.holdId)
          .catch(() => null);
        return {
          ok: false,
          reason: "held_onchain",
          holdId: sendResult.holdId.toString(),
          releaseAt:
            releaseAt ??
            new Date(Date.now() + HOLD_HOURS * 60 * 60 * 1000).toISOString(),
          txHash: result.txHash,
        };
      }

      await deps.completeStellarSend(transactionRowId, {
        txHash: result.txHash,
        operationId: result.txHash,
      });
      return { ok: true, transactionId: result.txHash };
    }

    const xdr = await deps.buildSignedPayment({
      fromAddress,
      secretCiphertext,
      toAddress: payload.recipientAddress,
      amount: payload.amount,
    });

    // Persisted BEFORE submitting. See attachStellarTxXdr's own comment:
    // this is what lets a crash between building and submitting retry with
    // the identical signed envelope instead of rebuilding one against a
    // sequence number that may have already advanced.
    await deps.attachStellarTxXdr(transactionRowId, xdr);

    const result = await deps.submitSignedPayment(xdr);
    await deps.completeStellarSend(transactionRowId, {
      txHash: result.txHash,
      operationId: result.operationId,
    });
    return { ok: true, transactionId: result.txHash };
  } catch (err) {
    const ambiguous = isAmbiguousFailure(err);
    console.error("[send] transfer failed", { userId, sendId, ambiguous, err });

    if (ambiguous) {
      // Needs a person: only Horizon/stellar.expert can say whether this landed.
      deps.raiseAlert({
        kind: "transfer_unknown",
        message: `A transfer's outcome is unknown and needs reconciling against Horizon. Send ${sendId}.`,
        context: { sendId, amount: payload.amount },
      });
      return { ok: false, reason: "unknown" };
    }

    return { ok: false, reason: "failed" };
  }
}

/**
 * Did Horizon give a definitive verdict on this transaction, or did we never
 * hear back one way or the other?
 *
 * `TransactionFailedError` (HTTP 400, carrying `extras.result_codes`) is
 * Horizon relaying a real answer from stellar-core: the transaction was
 * evaluated and rejected, for a reason core can name (`op_underfunded`,
 * `tx_bad_seq`, ...). That's a definite rejection — nothing is left in doubt.
 *
 * A `PolicyContractRejectedError` is the Soroban equivalent: the contract call
 * was never submitted, was refused, or was applied and failed.
 *
 * Everything else — Horizon's own 5xx, a 429, a timeout, a dropped
 * connection — means no verdict ever arrived. The transaction may still have
 * reached stellar-core and applied to a ledger; the caller just never heard
 * back, so it must not be reported as a failure.
 */
export function isAmbiguousFailure(err: unknown): boolean {
  return !(
    err instanceof TransactionFailedError ||
    err instanceof PolicyContractRejectedError
  );
}

/**
 * HTTP status for a failed send on the confirm page. Everything used to be
 * 502, which is wrong for the cases the user caused (over a cap, not enough
 * balance, link already used) and made the page show a bare "HTTP 502"
 * instead of the reason.
 */
export function sendFailureStatus(
  reason: Extract<ExecuteSendResult, { ok: false }>["reason"],
): number {
  switch (reason) {
    case "limit":
      return 422;
    case "already_used":
      return 409;
    case "wallet_inactive":
      return 409;
    case "frozen":
      // Not 403: the request is well-formed and the caller is authorized.
      // The account's own state forbids it, which is what 409 is for.
      return 409;
    case "held":
      // 202: accepted, and it will happen. The confirm page reads this as a
      // success with a different message, not as a rejection.
      return 202;
    case "transfer_unknown":
    case "transfer_failed":
      return 502;
  }
}

export function formatSendResultForChat(result: ExecuteSendResult): string {
  if (!result.ok) {
    switch (result.reason) {
      case "wallet_inactive":
        return "Your wallet isn't ready to send right now. Try again in a moment.";
      case "already_used":
        return "That send was already confirmed — I didn't send it twice.";
      case "held":
        return [
          `⏳ Queued ${result.amount} USDC to ${result.recipientLabel}.`,
          "",
          result.onchain
            ? `Your on-chain spend policy holds this one until ${new Date(result.releaseAt).toUTCString()}, so you've got time to stop it if this wasn't you.`
            : `Sends this size wait 24 hours before they go out, so you've got time to stop it if this wasn't you.`,
          "",
          'Reply *cancel send* any time before then and nothing moves.',
        ].join("\n");
      case "frozen":
        return [
          "Your account is frozen, so I didn't send that.",
          "",
          "Nothing has left your wallet. You can still check your balance and receive money.",
        ].join("\n");
      case "limit":
        return formatLimitFailure(result.failure);
      case "transfer_unknown":
        // Deliberately does not claim the balance is unchanged.
        return [
          "Something went wrong partway through that transfer and I can't tell whether it went through.",
          "",
          'Check with "balance" before trying again — I don\'t want you sending twice.',
        ].join("\n");
      case "transfer_failed":
        return "I couldn't complete that transfer. Your balance is unchanged. Want to try again?";
    }
  }
  return `✓ Sent ${result.amount} USDC to ${result.recipientLabel}.`;
}
