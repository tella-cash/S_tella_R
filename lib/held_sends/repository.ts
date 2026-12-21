import { getSupabaseAdmin } from "@/lib/supabase/admin";
import type { HeldSend, HeldSendState, SendPayload } from "@/lib/supabase/types";
import { HOLD_HOURS } from "@/lib/sends/tiers";
import { findUserById } from "@/lib/users/repository";
import { raiseAlert } from "@/lib/observability/alerts";
import {
  invokePolicyCancelHold,
  isHoldNotActive,
  PolicyContractRejectedError,
} from "@/lib/wallet/policy-contract";

/**
 * Held sends: authorized, embargoed, executed later.
 *
 * Separate from tella_pending_send on purpose — see
 * migrations/0015_held_sends.sql for why extending that table's 5-minute TTL
 * would have been a mistake.
 */

export async function createHeldSend({
  userId,
  payload,
  onchain,
}: {
  userId: string;
  payload: SendPayload;
  /** Present when tella-policy already holds the funds in escrow. */
  onchain?: { holdId: string; releaseAt: string };
}): Promise<HeldSend> {
  const supabase = getSupabaseAdmin();
  const releaseAt =
    onchain?.releaseAt ??
    new Date(Date.now() + HOLD_HOURS * 60 * 60 * 1000).toISOString();

  const { data, error } = await supabase
    .from("tella_held_send")
    .insert({
      user_id: userId,
      payload,
      release_at: releaseAt,
      // Omitted for off-chain holds, which therefore do not need 0029.
      ...(onchain ? { onchain_hold_id: onchain.holdId } : {}),
    })
    .select()
    .single();

  if (error) throw new Error(`createHeldSend failed: ${error.message}`);
  return data as HeldSend;
}

/**
 * Take ownership of one due hold, atomically.
 *
 * Same conditional-update shape as claimPendingSend, and load-bearing for the
 * same reason: two overlapping cron invocations must not both execute the
 * same transfer. Postgres serialises the competing updates, so exactly one
 * sees state = 'holding' and wins.
 */
export async function claimHeldSend(id: string): Promise<HeldSend | null> {
  const supabase = getSupabaseAdmin();

  const { data, error } = await supabase
    .from("tella_held_send")
    .update({ state: "executing" })
    .eq("id", id)
    .eq("state", "holding")
    .select()
    .maybeSingle();

  if (error) throw new Error(`claimHeldSend failed: ${error.message}`);
  return (data as HeldSend | null) ?? null;
}

/** Holds whose time has come. Ordered oldest first so a backlog drains fairly. */
export async function listDueHeldSends(limit: number): Promise<HeldSend[]> {
  const supabase = getSupabaseAdmin();

  const { data, error } = await supabase
    .from("tella_held_send")
    .select("*")
    .eq("state", "holding")
    .lte("release_at", new Date().toISOString())
    .order("release_at", { ascending: true })
    .limit(limit);

  if (error) throw new Error(`listDueHeldSends failed: ${error.message}`);
  return (data as HeldSend[]) ?? [];
}

/** Everything a user has queued, for "what's waiting" and for cancellation. */
export async function listHoldingForUser(userId: string): Promise<HeldSend[]> {
  const supabase = getSupabaseAdmin();

  const { data, error } = await supabase
    .from("tella_held_send")
    .select("*")
    .eq("user_id", userId)
    .eq("state", "holding")
    .order("release_at", { ascending: true });

  if (error) throw new Error(`listHoldingForUser failed: ${error.message}`);
  return (data ?? []) as HeldSend[];
}

/**
 * Formats the remaining time until a 24h timelocked hold unlocks.
 */
export function formatHoldCountdown(
  releaseAtIso: string,
  nowMs: number = Date.now(),
): string {
  const remainingMs = new Date(releaseAtIso).getTime() - nowMs;
  if (!Number.isFinite(remainingMs) || remainingMs <= 0) {
    return "releasing soon";
  }
  const totalMins = Math.ceil(remainingMs / 60_000);
  const hours = Math.floor(totalMins / 60);
  const mins = totalMins % 60;
  if (hours > 0 && mins > 0) return `${hours}h ${mins}m`;
  if (hours > 0) return `${hours}h`;
  return `${mins}m`;
}

export async function markHeldSendOutcome({
  id,
  state,
}: {
  id: string;
  state: HeldSendState;
}): Promise<void> {
  const supabase = getSupabaseAdmin();

  const { error } = await supabase
    .from("tella_held_send")
    .update({ state })
    .eq("id", id);

  // Logged, not thrown: this runs after money has already moved, and failing
  // the caller here would turn a bookkeeping problem into a reported failure
  // for a transfer that succeeded. Same policy as markPendingSendOutcome.
  if (error) {
    console.error("[held-send] outcome update failed", { id, state, error: error.message });
  }
}

/**
 * Turn a claimed off-chain hold into an on-chain one: the release job sent it
 * and tella-policy escrowed it again under the owner's on-chain policy.
 */
export async function moveHoldOnchain(
  id: string,
  { holdId, releaseAt }: { holdId: string; releaseAt: string },
): Promise<void> {
  const supabase = getSupabaseAdmin();
  const { error } = await supabase
    .from("tella_held_send")
    .update({ state: "holding", onchain_hold_id: holdId, release_at: releaseAt })
    .eq("id", id);

  if (error) throw new Error(`moveHoldOnchain failed: ${error.message}`);
}

/**
 * Cancel a hold whose funds are in contract escrow: the database row is only
 * marked cancelled once `cancel_hold` has actually refunded the owner.
 *
 * The row is claimed first so the release job cannot work on it meanwhile.
 * A definite rejection puts it back to 'holding'; a lost response, or a hold
 * already settled on-chain, leaves it 'unknown' for a person to reconcile. Both throw, because telling the user it
 * was cancelled would be untrue.
 */
async function cancelEscrowedHold(
  id: string,
  cancelledBy: string,
): Promise<boolean> {
  const claimed = await claimHeldSend(id);
  if (!claimed) return false;

  try {
    const user = await findUserById(claimed.user_id);
    if (!user?.wallet_address || !user.stellar_secret_ciphertext) {
      throw new PolicyContractRejectedError("Owner wallet is unavailable");
    }
    await invokePolicyCancelHold({
      ownerAddress: user.wallet_address,
      secretCiphertext: user.stellar_secret_ciphertext,
      holdId: BigInt(claimed.onchain_hold_id!),
    });
  } catch (err) {
    // Still in escrow only if refused for a reason other than "already settled".
    const definite =
      err instanceof PolicyContractRejectedError && !isHoldNotActive(err);
    await markHeldSendOutcome({ id, state: definite ? "holding" : "unknown" });
    if (!definite) {
      raiseAlert({
        kind: "transfer_unknown",
        message: `On-chain hold ${claimed.onchain_hold_id} needs reconciling after a failed cancel. Held send ${id}.`,
        context: { heldSendId: id },
      });
    }
    throw err;
  }

  const supabase = getSupabaseAdmin();
  const { error } = await supabase
    .from("tella_held_send")
    .update({
      state: "cancelled",
      cancelled_at: new Date().toISOString(),
      cancelled_by: cancelledBy,
    })
    .eq("id", id);
  if (error) {
    // Already refunded on-chain: report success, keep the trace.
    console.error("[held-send] marking refunded hold failed", { id, error: error.message });
  }
  return true;
}

/**
 * Cancel one hold, atomically and only while it is still holding.
 *
 * Conditional on state so a cancellation racing the release job cannot undo a
 * transfer already in flight. If the job claimed it first, this returns false
 * and the caller tells the user it is already on its way, which is the truth.
 */
export async function cancelHeldSend({
  id,
  cancelledBy,
}: {
  id: string;
  cancelledBy: string;
}): Promise<boolean> {
  const supabase = getSupabaseAdmin();

  const { data: row, error: readError } = await supabase
    .from("tella_held_send")
    .select("*")
    .eq("id", id)
    .maybeSingle();
  if (readError) throw new Error(`cancelHeldSend failed: ${readError.message}`);
  if ((row as HeldSend | null)?.onchain_hold_id != null) {
    return cancelEscrowedHold(id, cancelledBy);
  }

  const { data, error } = await supabase
    .from("tella_held_send")
    .update({
      state: "cancelled",
      cancelled_at: new Date().toISOString(),
      cancelled_by: cancelledBy,
    })
    .eq("id", id)
    .eq("state", "holding")
    .select("id");

  if (error) throw new Error(`cancelHeldSend failed: ${error.message}`);
  return (data ?? []).length > 0;
}

/**
 * Cancel every hold a user has queued. Returns how many were stopped.
 *
 * Called by freezeAccount. A freeze that left queued transfers to fire the
 * next day would not be a freeze, and this is the least obvious place that
 * has to be remembered — the holds are invisible in the chat thread by then.
 */
export async function cancelAllHeldSends({
  userId,
  cancelledBy,
}: {
  userId: string;
  cancelledBy: string;
}): Promise<number> {
  const supabase = getSupabaseAdmin();

  const holding = await listHoldingForUser(userId);
  const offchain = holding.filter((h) => h.onchain_hold_id == null);
  const escrowed = holding.filter((h) => h.onchain_hold_id != null);
  let cancelled = 0;

  // Off-chain holds first, in one statement: they are the common case and must
  // not wait on, or be skipped by, a slow or failing RPC.
  if (offchain.length > 0) {
    const { data, error } = await supabase
      .from("tella_held_send")
      .update({
        state: "cancelled",
        cancelled_at: new Date().toISOString(),
        cancelled_by: cancelledBy,
      })
      .in("id", offchain.map((h) => h.id))
      .eq("state", "holding")
      .select("id");

    if (error) throw new Error(`cancelAllHeldSends failed: ${error.message}`);
    cancelled += (data ?? []).length;
  }

  // Sequential: they share one signing account and therefore its sequence.
  let failed = 0;
  for (const hold of escrowed) {
    try {
      if (await cancelEscrowedHold(hold.id, cancelledBy)) cancelled++;
    } catch (err) {
      failed++;
      console.error("[held-send] on-chain cancel failed", { heldSendId: hold.id, err });
    }
  }
  if (failed > 0) {
    throw new Error(`cancelAllHeldSends: ${failed} on-chain hold(s) not cancelled`);
  }

  return cancelled;
}

/**
 * USDC this user has queued but not yet sent.
 *
 * The reserved-amount problem. sumSentUsdcSince counts tella_transactions
 * rows, and a held send has none until it executes, so without this a hold
 * consumes no daily allowance and no balance. Two large holds could each pass
 * their own check at authorization time and then both fail a day later with
 * "insufficient balance" — fail-closed, but a baffling outcome to receive
 * twenty-four hours after the fact.
 *
 * Counts 'executing' as well as 'holding': a row mid-flight has not produced
 * a transaction row yet either, and treating it as free money for the seconds
 * it is in flight is exactly the gap a burst would find.
 *
 * `excludeId` IS THE RELEASE JOB'S FIX AND IT IS NOT AN OPTIMISATION.
 *
 * When a hold comes due, releaseOne re-runs the full limits check before
 * sending — correctly, since a day-old check is not a check. But that check
 * summed the holds, and the hold being released is one of them, so its own
 * amount was counted against itself twice over: `spendable = available - held`
 * demanded a balance of 2x the transfer, and `committed + requested > daily`
 * demanded a daily cap of 2x. A user with exactly enough money had their
 * queued transfer cancelled a day later and was told they could not afford it.
 *
 * Passing the row's own id here removes it from its own reservation. Every
 * OTHER hold still counts, which is the part that must not be lost — that is
 * what stops two queued transfers from each spending the same balance.
 */
export async function sumHeldUsdc(
  userId: string,
  excludeId?: string,
): Promise<number> {
  return (await summarizeHeldUsdc(userId, excludeId)).total;
}

/**
 * sumHeldUsdc plus the part of it already escrowed on-chain. Escrowed money
 * counts against the daily cap but has left the wallet, so it must not be
 * subtracted from the balance a second time.
 */
export async function summarizeHeldUsdc(
  userId: string,
  excludeId?: string,
): Promise<{ total: number; escrowed: number }> {
  const supabase = getSupabaseAdmin();

  let query = supabase
    .from("tella_held_send")
    .select("*")
    .eq("user_id", userId)
    .in("state", ["holding", "executing"]);

  if (excludeId) query = query.neq("id", excludeId);

  const { data, error } = await query;

  if (error) throw new Error(`sumHeldUsdc failed: ${error.message}`);

  return tallyHeld((data ?? []) as HeldAmountRow[]);
}

type HeldAmountRow = Pick<HeldSend, "payload" | "onchain_hold_id">;

export function tallyHeld(rows: HeldAmountRow[]): {
  total: number;
  escrowed: number;
} {
  let total = 0;
  let escrowed = 0;
  for (const row of rows) {
    const n = Number.parseFloat(row.payload?.amount ?? "0");
    if (!Number.isFinite(n)) continue;
    total += n;
    if (row.onchain_hold_id != null) escrowed += n;
  }
  return { total, escrowed };
}
