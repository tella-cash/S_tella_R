import { NextResponse } from "next/server";
import { isAuthorizedCron } from "@/lib/cron/auth";
import {
  claimHeldSend,
  listDueHeldSends,
  markHeldSendOutcome,
  moveHoldOnchain,
} from "@/lib/held_sends/repository";
import {
  isAmbiguousFailure,
  performTransfer,
  recipientLabelFor,
} from "@/lib/sends/execute";
import {
  invokePolicyReleaseHold,
  isHoldNotActive,
} from "@/lib/wallet/policy-contract";
import { checkSendLimits, formatLimitFailure } from "@/lib/sends/limits";
import { gateSpend } from "@/lib/users/wallet-gate";
import { findUserById } from "@/lib/users/repository";
import { notifyUser } from "@/lib/messaging/notify";
import { offerBeneficiarySave } from "@/lib/beneficiaries/offer";
import {
  recordTransaction,
  reserveSend,
  releaseReservedSend,
} from "@/lib/transactions/repository";
import { DAILY_WINDOW_HOURS } from "@/lib/sends/limits";
import { raiseAlert } from "@/lib/observability/alerts";
import type { HeldSend } from "@/lib/supabase/types";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/** Bounded so one invocation cannot run away, and a backlog drains steadily. */
const BATCH_LIMIT = 25;

/**
 * GET /api/cron/release-holds
 *
 * Executes held sends whose 24 hours have elapsed.
 *
 * THIS IS A NEW KIND OF ACTOR AND IT IS WORTH SAYING SO.
 *
 * Until now, every transfer in this system traced back to a person tapping
 * something: `executePendingSend` was reachable only from a confirm route. A
 * cron job that moves money on its own is a different risk shape, and the
 * defence is that it re-derives permission from scratch instead of trusting
 * a decision made a day earlier:
 *
 *   - the FREEZE is re-checked. freezeAccount already cancels every hold, so
 *     this is belt and braces, but it is the check that must never be removed:
 *     a freeze that let queued transfers fire the next morning would not be a
 *     freeze at all.
 *   - LIMITS are re-run in full. Balance moves, the rolling daily window
 *     moves, and caps may have been tightened mid-incident. A day-old check
 *     is not a check.
 *   - the claim is ATOMIC, so two overlapping invocations cannot both send.
 *   - the held row's own id is the Circle idempotency key, so even a retry
 *     that gets past all of the above is deduped by Circle rather than
 *     becoming a second transfer.
 *
 * Sequential rather than parallel, matching retry-wallets: these are money
 * operations against a rate-limited API, and a burst is not worth the
 * milliseconds.
 */
export async function GET(request: Request) {
  if (!isAuthorizedCron(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  let due: HeldSend[];
  try {
    due = await listDueHeldSends(BATCH_LIMIT);
  } catch (err) {
    console.error("[cron:release-holds] listing failed", err);
    return NextResponse.json({ error: "lookup failed" }, { status: 500 });
  }

  const results = { due: due.length, sent: 0, cancelled: 0, failed: 0, unknown: 0, skipped: 0 };

  for (const hold of due) {
    try {
      const outcome = await releaseOne(hold);
      results[outcome]++;
    } catch (err) {
      results.failed++;
      console.error("[cron:release-holds] release threw", { heldSendId: hold.id, err });
    }
  }

  console.log("[cron:release-holds] done", results);
  return NextResponse.json(results);
}

type ReleaseOutcome = "sent" | "cancelled" | "failed" | "unknown" | "skipped";

async function releaseOne(hold: HeldSend): Promise<ReleaseOutcome> {
  const user = await findUserById(hold.user_id);
  if (!user) {
    // The row cascades on user delete, so this should be unreachable.
    await markHeldSendOutcome({ id: hold.id, state: "cancelled" });
    return "cancelled";
  }

  // Funds already in contract escrow take their own path. Sending again would
  // pay twice, and marking the row cancelled would not refund them.
  if (hold.onchain_hold_id != null) return releaseEscrowed(hold, user);

  // Re-derived, never inherited. See the note above.
  const gate = gateSpend(user);
  if (!gate.ok) {
    await markHeldSendOutcome({ id: hold.id, state: "cancelled" });
    await tell(user, [
      `I didn't send the ${hold.payload.amount} USDC that was queued for ${recipientLabelFor(hold.payload)}.`,
      "",
      gate.reason === "frozen"
        ? "Your account is frozen, so nothing left your wallet."
        : "Your wallet isn't ready to send right now, so nothing left it.",
    ]);
    return "cancelled";
  }
  const secretCiphertext = user.stellar_secret_ciphertext;
  if (!secretCiphertext) {
    await markHeldSendOutcome({ id: hold.id, state: "cancelled" });
    await tell(user, [
      `I didn't send the ${hold.payload.amount} USDC that was queued for ${recipientLabelFor(hold.payload)}.`,
      "",
      "Your wallet isn't ready to send right now, so nothing left it.",
    ]);
    return "cancelled";
  }

  // The hold's own id is excluded from the reserved total: it is about to be
  // executed, so counting it as still-reserved would make it compete with
  // itself for the balance and the daily allowance it was authorized against.
  // Every other hold this user has queued still counts. See sumHeldUsdc.
  const limits = await checkSendLimits({
    user,
    amount: hold.payload.amount,
    excludeHeldSendId: hold.id,
  });
  if (!limits.ok) {
    await markHeldSendOutcome({ id: hold.id, state: "cancelled" });
    await tell(user, [
      `I couldn't send the ${hold.payload.amount} USDC queued for ${recipientLabelFor(hold.payload)}.`,
      "",
      formatLimitFailure(limits.failure),
      "",
      "Nothing left your wallet.",
    ]);
    return "cancelled";
  }

  // Atomic: the winner of this update owns the transfer. A second invocation
  // overlapping this one finds the row no longer 'holding' and moves on.
  const claimed = await claimHeldSend(hold.id);
  if (!claimed) return "skipped";

  // The same authoritative daily gate the confirm path uses, and needed here
  // for a reason the confirm path does not have: this job drains a batch, so
  // several of a user's holds can come due in the same run and the limits
  // check above would read an identical total for each of them.
  //
  // The hold excludes itself — it is 'executing' by now and counting it would
  // make the transfer compete with itself, which is the bug fixed alongside
  // this one in sumHeldUsdc.
  const reservation = await reserveSend({
    userId: user.id,
    amountUsdc: claimed.payload.amount,
    amountNgn: claimed.payload.amountNgn,
    dailyCap: limits.limits.daily,
    windowHours: DAILY_WINDOW_HOURS,
    counterpartyLabel: recipientLabelFor(claimed.payload),
    counterpartyAddress: claimed.payload.recipientAddress,
    excludeHeldSendId: claimed.id,
  });

  if (!reservation.ok) {
    await markHeldSendOutcome({ id: claimed.id, state: "cancelled" });
    await tell(user, [
      `I couldn't send the ${claimed.payload.amount} USDC queued for ${recipientLabelFor(claimed.payload)}.`,
      "",
      formatLimitFailure(
        reservation.reason === "over_cap"
          ? {
              kind: "over_daily",
              cap: limits.limits.daily,
              alreadySent: reservation.already,
              requested: Number.parseFloat(claimed.payload.amount),
            }
          : { kind: "check_failed" },
      ),
      "",
      "Nothing left your wallet.",
    ]);
    return "cancelled";
  }

  const transfer = await performTransfer({
    userId: user.id,
    sendId: claimed.id,
    fromAddress: gate.address,
    secretCiphertext,
    transactionRowId: reservation.transactionId,
    payload: claimed.payload,
  });

  if (!transfer.ok && transfer.reason === "held_onchain") {
    // The owner's on-chain policy escrowed it. Track the new hold; if that
    // write fails the funds are in escrow with no record, so alert.
    try {
      await moveHoldOnchain(claimed.id, {
        holdId: transfer.holdId,
        releaseAt: transfer.releaseAt,
      });
      await releaseReservedSend(reservation.transactionId);
    } catch (err) {
      console.error("[cron:release-holds] recording on-chain hold failed", {
        heldSendId: claimed.id,
        holdId: transfer.holdId,
        err,
      });
      raiseAlert({
        kind: "transfer_unknown",
        message: `On-chain hold ${transfer.holdId} was created but could not be recorded. Held send ${claimed.id}.`,
        context: { sendId: claimed.id, holdId: transfer.holdId },
        force: true,
      });
      await markHeldSendOutcome({ id: claimed.id, state: "unknown" });
      return "unknown";
    }
    await tell(user, [
      `The ${claimed.payload.amount} USDC queued for ${recipientLabelFor(claimed.payload)} is now held by your on-chain spend policy until ${new Date(transfer.releaseAt).toUTCString()}.`,
      "",
      'Reply "cancel send" before then and it comes back to you.',
    ]);
    return "skipped";
  }

  if (!transfer.ok) {
    // 'unknown' rows stay for a person to reconcile against Horizon, exactly
    // like a pending send with outcome = 'unknown'. performTransfer has
    // already raised the alert.
    //
    // The reservation follows the same rule as the confirm path: released for
    // a definite rejection, kept for an ambiguous one, because money that may
    // have moved must keep consuming the allowance.
    if (transfer.reason === "failed") {
      await releaseReservedSend(reservation.transactionId);
    }
    await markHeldSendOutcome({ id: claimed.id, state: transfer.reason });
    if (transfer.reason === "failed") {
      await tell(user, [
        `The ${claimed.payload.amount} USDC queued for ${recipientLabelFor(claimed.payload)} didn't go through.`,
        "",
        "Your balance is unchanged. Try sending it again when you're ready.",
      ]);
    } else {
      await tell(user, [
        `Something went wrong sending the ${claimed.payload.amount} USDC that was queued, and I can't tell whether it went through.`,
        "",
        'Check with "balance" before trying again — I don\'t want you sending twice.',
      ]);
    }
    return transfer.reason;
  }

  // The history row already exists and performTransfer already completed it
  // (reserveSend created it before the transfer; Stellar's synchronous
  // submit means there's no later webhook step to wait for).
  await markHeldSendOutcome({ id: claimed.id, state: "sent" });

  await tell(user, [
    `✓ Sent ${claimed.payload.amount} USDC to ${recipientLabelFor(claimed.payload)}.`,
    "",
    "This was the transfer you queued yesterday.",
  ]);

  // A held send reaches here having never been offered the beneficiary save.
  // sendReceiptAndFollowUp returns early on `{ ok: false, reason: "held" }` —
  // correctly, since nothing had moved at that point — and nothing picked it
  // up afterwards, so every transfer over the hold threshold quietly lost the
  // question. It is asked now, when the money has actually gone.
  //
  // Never throws, and deliberately after the receipt: the offer is a courtesy
  // and must not come between the user and being told their money moved.
  const offer = await offerBeneficiarySave({
    user,
    recipient: {
      address: claimed.payload.recipientAddress,
      userId: claimed.payload.recipientUserId,
      whatsappNumber: claimed.payload.recipientWhatsappNumber,
      label: recipientLabelFor(claimed.payload),
    },
  });

  if (offer === "not_recorded" || offer === "not_delivered") {
    console.error("[cron:release-holds] beneficiary offer not made", {
      heldSendId: claimed.id,
      outcome: offer,
    });
  }

  return "sent";
}

/**
 * Release a hold that tella-policy has in escrow via `release_hold`.
 *
 * A definite refusal (still locked, frozen, paused) puts the row back to
 * 'holding' for a later run: the funds are still in escrow, and marking it
 * failed would strand them. A lost response, or a hold already settled on-chain,
 * is 'unknown', as elsewhere.
 */
async function releaseEscrowed(
  hold: HeldSend,
  user: NonNullable<Awaited<ReturnType<typeof findUserById>>>,
): Promise<ReleaseOutcome> {
  const gate = gateSpend(user);
  const secretCiphertext = user.stellar_secret_ciphertext;
  if (!gate.ok || !secretCiphertext) return "skipped";

  const claimed = await claimHeldSend(hold.id);
  if (!claimed) return "skipped";

  let txHash: string;
  try {
    ({ txHash } = await invokePolicyReleaseHold({
      callerAddress: gate.address,
      callerSecretCiphertext: secretCiphertext,
      holdId: BigInt(claimed.onchain_hold_id!),
    }));
  } catch (err) {
    console.error("[cron:release-holds] on-chain release failed", {
      heldSendId: claimed.id,
      err,
    });
    // A hold already settled on-chain must not be retried forever.
    if (!isAmbiguousFailure(err) && !isHoldNotActive(err)) {
      await markHeldSendOutcome({ id: claimed.id, state: "holding" });
      return "failed";
    }
    await markHeldSendOutcome({ id: claimed.id, state: "unknown" });
    raiseAlert({
      kind: "transfer_unknown",
      message: `On-chain hold ${claimed.onchain_hold_id} needs reconciling after a failed release. Held send ${claimed.id}.`,
      context: { sendId: claimed.id },
    });
    await tell(user, [
      `Something went wrong sending the ${claimed.payload.amount} USDC that was queued, and I can't tell whether it went through.`,
      "",
      'Check with "balance" before trying again — I don\'t want you sending twice.',
    ]);
    return "unknown";
  }

  await markHeldSendOutcome({ id: claimed.id, state: "sent" });
  try {
    await recordTransaction({
      userId: user.id,
      direction: "sent",
      amountUsdc: claimed.payload.amount,
      amountNgn: claimed.payload.amountNgn,
      counterpartyLabel: recipientLabelFor(claimed.payload),
      counterpartyAddress: claimed.payload.recipientAddress,
      txHash,
      stellarOperationId: txHash,
      status: "complete",
    });
  } catch (err) {
    // The money has moved; a missing history row must not report otherwise.
    console.error("[cron:release-holds] recording release failed", {
      heldSendId: claimed.id,
      err,
    });
  }
  await tell(user, [
    `✓ Sent ${claimed.payload.amount} USDC to ${recipientLabelFor(claimed.payload)}.`,
    "",
    "This was the transfer you had queued.",
  ]);
  return "sent";
}

/** Best-effort. A notification failing must not change what happened. */
async function tell(
  user: Parameters<typeof notifyUser>[0]["user"],
  lines: string[],
): Promise<void> {
  try {
    await notifyUser({ user, body: lines.join("\n") });
  } catch (err) {
    console.error("[cron:release-holds] notify failed", { userId: user.id, err });
    raiseAlert({
      kind: "hold_notification_failed",
      message: "A held send resolved but the user could not be told.",
      context: {},
    });
  }
}
