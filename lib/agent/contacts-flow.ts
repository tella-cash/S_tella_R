import type { HandlerResult } from "@/lib/agent/handler";
import type { MessageProvider } from "@/lib/messaging/processed-messages";
import type {
  Beneficiary,
  PendingAction,
  PendingActionPayload,
} from "@/lib/supabase/types";
import type { RenameBeneficiaryResult } from "@/lib/beneficiaries/repository";
import {
  CONTACTS_EMPTY_REPLY,
  RENAME_INVALID_REPLY,
  contactChoices,
  formatContactsList,
  isContactPayload,
  isValidBeneficiaryLabel,
  matchContact,
  pageOfContacts,
  parseContactsCommand,
  readRemoveReply,
  removeConfirmChoices,
  removePrompt,
  renamePrompt,
} from "@/lib/agent/beneficiary-flow";
import { isDeclination, isNegation } from "@/lib/agent/confirm-action";
import { isFreezeRequest } from "@/lib/agent/detect-freeze-request";
import { isUnfreezeRequest } from "@/lib/agent/detect-unfreeze-request";
import { isStatusRequest } from "@/lib/agent/detect-command-keyword";
import { fastPathDecode, stripCommandPrefix } from "@/lib/agent/fast-path";

/**
 * /contacts: list saved beneficiaries, and send to, rename or remove one.
 *
 * Lives beside beneficiary-flow.ts for the same reason that file exists: no
 * decoder, no model, no fetch. Every reply is read with anchored patterns, so
 * managing your address book works while sendam-ai is down.
 *
 * All reads and writes go through `ContactsDeps`, which is what lets
 * beneficiary-flow.test.ts run this against an in-memory book. handler.ts
 * supplies the real repositories.
 *
 * SCOPING. Every lookup is over `listBeneficiaries(userId)` — the caller's own
 * rows — and every write is by (id, user_id). A name typed or tapped can only
 * ever resolve to the sender's own contacts.
 *
 * NOTHING HERE MOVES MONEY. Quick-send hands the label to the guided send
 * flow, which asks for an amount and then goes through the same limits, hold
 * and PIN/passkey confirmation as any other send.
 */

export interface ContactsDeps {
  listBeneficiaries(userId: string): Promise<Beneficiary[]>;
  deleteBeneficiary(userId: string, beneficiaryId: string): Promise<boolean>;
  renameBeneficiary(
    userId: string,
    beneficiaryId: string,
    label: string,
  ): Promise<RenameBeneficiaryResult>;
  /** Writes the user's single pending row (upsert on user_id). */
  setConfirmPending(args: {
    userId: string;
    payload: PendingActionPayload;
    ttlMinutes: number;
  }): Promise<unknown>;
  deletePending(pendingId: string): Promise<void>;
  /** Start the guided send with this recipient label already chosen. */
  startSend(label: string): Promise<HandlerResult>;
}

/** Long enough to read the question, short enough that it cannot linger. */
export const CONTACT_CONFIRM_TTL_MINUTES = 5;

/**
 * Per-contact buttons are drawn on Telegram only.
 *
 * Meta slices a choice set to 3 buttons or 10 list rows without telling us,
 * and a button set that silently loses entries is worse than none: the user
 * would see Send and Rename for a contact and no Remove. Every other channel
 * gets the same commands as typed text, which works everywhere.
 */
export function supportsContactButtons(origin: MessageProvider): boolean {
  return origin === "telegram";
}

/**
 * Handle a message that might be a contacts command.
 *
 * Returns null when it is not one — or when it names nobody saved, in the one
 * case ("send to X") where that must fall through to the normal send flow.
 */
export async function handleContactsCommand(
  args: {
    userId: string;
    text: string;
    origin: MessageProvider;
    /** The user's active pending row, if any. */
    pending: PendingAction | null;
  },
  deps: ContactsDeps,
): Promise<HandlerResult | null> {
  const { userId, origin, pending } = args;
  const command = parseContactsCommand(stripCommandPrefix(args.text.trim()));
  if (!command) return null;

  const contacts = await deps.listBeneficiaries(userId);

  if (command.kind === "list") {
    // Listing is a request in its own right: an unanswered "save this
    // recipient?" or half-finished send is dropped, as it is for any other
    // command word. A confirm row never reaches here — it was resolved first.
    if (pending && pending.kind !== "confirm") await deps.deletePending(pending.id);

    if (contacts.length === 0) return { reply: CONTACTS_EMPTY_REPLY };

    const buttons = supportsContactButtons(origin);
    const { items, page, pages } = pageOfContacts(contacts, command.page);
    return {
      reply: formatContactsList(items, contacts.length, page, pages, buttons),
      ...(buttons ? { choices: contactChoices(items, page, pages) } : {}),
    };
  }

  const match = matchContact(contacts, command.label);

  if (command.kind === "send") {
    // Unknown name: not ours to answer. "send to +234…" and "send to @amara"
    // are ordinary sends and must reach the normal flow untouched.
    if (!match) return null;
    return deps.startSend(match.label);
  }

  if (!match) {
    return {
      reply:
        command.kind === "confirm_remove"
          ? `That confirmation has expired, and I don't have "${command.label}" saved any more. Send *contacts* to see who is saved.`
          : `I don't have anyone saved as "${command.label}". Send *contacts* to see who is saved.`,
    };
  }

  if (command.kind === "confirm_remove") {
    // A "Yes, remove X" button with no question waiting. Never a deletion:
    // only an answer to a live confirmation removes anything.
    return {
      reply: `That confirmation has expired. Send *remove ${match.label}* to start again.`,
    };
  }

  if (command.kind === "remove") {
    await deps.setConfirmPending({
      userId,
      payload: { action: "delete_beneficiary", beneficiaryId: match.id, label: match.label },
      ttlMinutes: CONTACT_CONFIRM_TTL_MINUTES,
    });
    return {
      reply: removePrompt(match.label),
      ...(supportsContactButtons(origin)
        ? { choices: removeConfirmChoices(match.label) }
        : {}),
    };
  }

  // rename
  await deps.setConfirmPending({
    userId,
    payload: { action: "rename_beneficiary", beneficiaryId: match.id, label: match.label },
    ttlMinutes: CONTACT_CONFIRM_TTL_MINUTES,
  });
  return { reply: renamePrompt(match.label) };
}

/** Is this message plainly something else — the kill switch, a command? */
function isNewRequest(text: string): boolean {
  const stripped = stripCommandPrefix(text.trim());
  return (
    isFreezeRequest(stripped) ||
    isUnfreezeRequest(stripped) ||
    isStatusRequest(text) ||
    parseContactsCommand(stripped) !== null ||
    fastPathDecode(text.trim()) !== null ||
    text.trim().startsWith("/")
  );
}

/**
 * Resolve the user's answer to a pending remove or rename.
 *
 * Returns null when the message was not an answer. The row is then gone and
 * the caller handles the message normally, so "freeze" typed under a removal
 * prompt freezes the account instead of being scolded — the same rule
 * resolvePendingConfirmation applies to its own question.
 */
export async function resolveContactPending(
  args: { userId: string; pending: PendingAction; text: string },
  deps: ContactsDeps,
): Promise<HandlerResult | null> {
  const { userId, pending, text } = args;
  const payload: PendingActionPayload = pending.payload;

  if (!isContactPayload(payload)) {
    await deps.deletePending(pending.id);
    return null;
  }

  if (payload.action === "delete_beneficiary") {
    const reading = readRemoveReply(text, payload);

    if (reading.kind === "unrelated") {
      await deps.deletePending(pending.id);
      return null;
    }

    if (reading.kind === "other_contact") {
      // Left in place: the question being asked has not changed.
      return {
        reply: `That button is for someone else. I'm asking about *${payload.label}* — reply *yes* to remove them or *no* to keep them.`,
      };
    }

    // Cleared before acting, so a failing delete cannot leave a row that
    // turns the next message into a second removal.
    await deps.deletePending(pending.id);

    if (reading.kind === "declined") {
      return { reply: `Kept *${payload.label}* in your contacts.` };
    }

    const removed = await deps.deleteBeneficiary(userId, payload.beneficiaryId);
    return {
      reply: removed
        ? `Removed *${payload.label}* from your contacts. Send *contacts* to see who is left.`
        : `*${payload.label}* was already removed.`,
    };
  }

  // rename_beneficiary
  const trimmed = text.trim();

  if (isDeclination(trimmed) || isNegation(trimmed)) {
    await deps.deletePending(pending.id);
    return { reply: `Okay, *${payload.label}* keeps their name.` };
  }

  if (isNewRequest(trimmed)) {
    await deps.deletePending(pending.id);
    return null;
  }

  if (!isValidBeneficiaryLabel(trimmed)) {
    // Row kept: they are still answering "what should I call them?".
    return { reply: RENAME_INVALID_REPLY };
  }

  if (trimmed === payload.label) {
    return { reply: `*${payload.label}* already has that name. Send another, or reply *cancel*.` };
  }

  await deps.deletePending(pending.id);
  const result = await deps.renameBeneficiary(userId, payload.beneficiaryId, trimmed);

  if (result === "label_taken") {
    // Re-armed so the next message tries another name rather than starting over.
    await deps.setConfirmPending({
      userId,
      payload,
      ttlMinutes: CONTACT_CONFIRM_TTL_MINUTES,
    });
    return {
      reply: `You already have someone saved as *${trimmed}*. Send a different name, or reply *cancel*.`,
    };
  }
  if (result === "not_found") {
    return { reply: `*${payload.label}* was already removed, so there is nothing to rename.` };
  }
  return { reply: `Renamed *${payload.label}* to *${trimmed}*.` };
}
