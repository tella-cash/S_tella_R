import type {
  Beneficiary,
  BeneficiaryPendingPayload,
  DeleteBeneficiaryPendingPayload,
  PendingActionPayload,
  RenameBeneficiaryPendingPayload,
} from "@/lib/supabase/types";
import type { Choice } from "@/lib/agent/menus";
import { isAffirmation, isDeclination, isNegation } from "@/lib/agent/confirm-action";

/**
 * "Want to save this recipient?", read locally.
 *
 * This file exists for the reason lib/agent/confirm-action.ts exists, and the
 * reason lib/agent/send-flow.ts parses amounts itself: a question tella asked
 * should not need a network call to hear the answer.
 *
 * The beneficiary offer used to run on sendam-ai's stateless token mechanism.
 * The recipient lived inside an opaque token minted by POST /flow/start, and
 * every reply went back to POST /decode to be told whether it meant yes. That
 * put a language model on both ends of "reply yes or no", and it put the mint
 * BEFORE the question — so when /flow/start was slow, or its circuit breaker
 * was already open because /decode had tripped it, the user was never asked at
 * all. Silently, once, with no retry, because the send was over by then.
 *
 * What the decoder was actually contributing was tolerance for replies that
 * are not yes or no. That is kept, and it is kept in a better form: an
 * unrecognised reply is read as the name the user thought we were asking for
 * and offered straight back — "Did you mean to save them as Chidi?" — which
 * the user can correct. A guess you show someone is worth more than a guess
 * you act on.
 */

/** Narrow a pending row's payload. The row's `kind` column is the authority. */
export function isBeneficiaryPayload(
  payload: PendingActionPayload,
): payload is BeneficiaryPendingPayload {
  return (payload as BeneficiaryPendingPayload).action === "save_beneficiary";
}

/**
 * Beneficiary labels are looser than user names — "Mum", "Landlord 2" etc.
 *
 * Thirty characters is not arbitrary: the guided send offers saved names as
 * tappable options, and lib/meta/client.ts matches a tapped title back
 * against them, so a label that cannot survive a button title cannot be
 * saved. See the note there.
 */
export function isValidBeneficiaryLabel(input: string): boolean {
  const trimmed = input.trim();
  if (trimmed.length < 2 || trimmed.length > 30) return false;
  return /^[\p{L}\p{N}][\p{L}\p{N}\s'-]*[\p{L}\p{N}]$/u.test(trimmed);
}

/**
 * How long a reply may be and still be read as a proposed name.
 *
 * Deliberately looser than isValidBeneficiaryLabel's 30, so a slightly
 * too-long name still gets offered back and earns the specific "that doesn't
 * look like a name I can save" answer rather than a blank re-ask. Someone
 * typing a paragraph is not proposing a name, and quoting it back in full
 * would be nonsense.
 */
export const MAX_PROPOSED_LABEL_LENGTH = 60;

/** What one reply at the `confirm` step means. */
export type ConfirmReading =
  /** A plain no. The offer is dropped. */
  | { kind: "declined" }
  /**
   * A plain yes. `label` is set when a name was already proposed and this
   * yes accepts it, and null when we still have to ask for one.
   */
  | { kind: "accepted"; label: string | null }
  /** Not yes or no, but it could be a name. Offer it back for confirmation. */
  | { kind: "proposed"; label: string }
  /** Nothing usable. Re-ask for a yes or a no. */
  | { kind: "unreadable" };

/**
 * Read a reply to "save this recipient?".
 *
 * Order matters and it is not the obvious one. A declination is checked
 * first, because isDeclination covers "cancel" and "stop" as well as "no" and
 * someone reaching for either of those wants out, not a name. Affirmation
 * comes next. Only what neither pattern claims is read as a name — which is
 * why both patterns are anchored: a loose one would eat "Yes-Man", a real
 * thing to call a beneficiary.
 */
export function readConfirmReply(
  text: string,
  payload: BeneficiaryPendingPayload,
): ConfirmReading {
  const trimmed = text.trim();

  if (isDeclination(trimmed) || isNegation(trimmed)) return { kind: "declined" };

  if (isAffirmation(trimmed)) {
    return { kind: "accepted", label: payload.proposedLabel ?? null };
  }

  // A name already proposed and not confirmed means the user answered
  // "did you mean X?" with something other than yes or no. Read that as a
  // correction — a second name — rather than as noise.
  if (!trimmed || trimmed.length > MAX_PROPOSED_LABEL_LENGTH) {
    return { kind: "unreadable" };
  }

  // A multi-line reply is a message, not a name.
  if (/[\r\n]/.test(trimmed)) return { kind: "unreadable" };

  return { kind: "proposed", label: trimmed };
}

/** The offer itself, worded once so the confirm path and the hold-release
 *  cron cannot drift apart. */
export function beneficiaryOfferPrompt(recipientLabel: string): string {
  return `Want to save ${recipientLabel} as a beneficiary? Reply *yes* or *no*.`;
}

export function beneficiaryNamePrompt(): string {
  return "Nice — what would you like to save them as?";
}

export function beneficiaryProposalPrompt(label: string): string {
  return [
    `Did you mean to save them as *${label}*?`,
    "",
    "Reply *yes* to save it, or *no* to skip.",
  ].join("\n");
}

export function beneficiaryReAskPrompt(): string {
  return "I need a *yes* or a *no* here — save this recipient as a beneficiary?";
}

export const BENEFICIARY_DECLINED_REPLY =
  "No problem, skipped. Let me know if you change your mind.";

// ---------------------------------------------------------------------------
// /contacts — list, quick-send, rename and remove saved beneficiaries.
//
// Everything here is pure: parsing what the user typed or tapped, matching it
// against the saved list, and wording the replies. The orchestration (reads,
// writes, pending rows) lives in lib/agent/contacts-flow.ts so this file keeps
// its "no network" property.
// ---------------------------------------------------------------------------

/** Contacts shown per page. Three buttons each, so 4 keeps a page at 12 + 1. */
export const CONTACTS_PAGE_SIZE = 4;

/** What a /contacts message or button tap means. */
export type ContactsCommand =
  | { kind: "list"; page: number }
  | { kind: "send"; label: string }
  | { kind: "rename"; label: string }
  | { kind: "remove"; label: string }
  /** The "Yes, remove X" button, drawn for contact X. */
  | { kind: "confirm_remove"; label: string };

const LIST_COMMAND =
  /^(?:contacts?|my contacts|saved contacts|beneficiaries|my beneficiaries)(?:\s+(?:page\s+)?(\d{1,3}))?[?.!]*$/i;

/**
 * Read a message as a contacts command, or null if it is not one.
 *
 * `text` is expected with the slash already stripped (stripCommandPrefix), so
 * "/contacts" and "contacts" arrive the same.
 *
 * This only decides what the words SAY. Whether "send to Chidi" means anything
 * depends on Chidi being saved, which the caller checks — an unknown name must
 * fall through to the normal send flow rather than be claimed here.
 */
export function parseContactsCommand(text: string): ContactsCommand | null {
  const t = text.trim();
  if (!t) return null;

  const list = LIST_COMMAND.exec(t);
  if (list) {
    const page = list[1] ? Number.parseInt(list[1], 10) : 1;
    return { kind: "list", page: page >= 1 ? page : 1 };
  }

  // Anchored on the verb and one trailing name. Names are 2-30 characters, so
  // anything longer is a sentence ("remove the duplicate entries please")
  // rather than a contact, and is left alone.
  const named = (re: RegExp): string | null => {
    const m = re.exec(t);
    const label = m?.[1]?.trim();
    return label && label.length <= 30 ? label : null;
  };

  const confirm = named(/^yes,?\s+remove\s+(.+)$/i);
  if (confirm) return { kind: "confirm_remove", label: confirm };

  const send = named(/^send\s+to\s+(.+)$/i);
  if (send) return { kind: "send", label: send };

  const rename = named(/^rename\s+(.+)$/i);
  if (rename) return { kind: "rename", label: rename };

  const remove = named(/^(?:remove|delete)\s+(.+)$/i);
  if (remove) return { kind: "remove", label: remove };

  return null;
}

/**
 * Find a saved contact by the label the user typed or tapped.
 *
 * Exact, case-insensitive, over the user's OWN list. Deliberately not
 * findBeneficiaryByLabel: that one is an SQL ILIKE, so "%" or "_" in what the
 * user typed act as wildcards — harmless for a lookup that only prefills a
 * send, not for one that can delete a row.
 */
export function matchContact(
  contacts: Beneficiary[],
  label: string,
): Beneficiary | null {
  const wanted = label.trim().toLowerCase();
  if (!wanted) return null;
  return contacts.find((c) => c.label.trim().toLowerCase() === wanted) ?? null;
}

/** Slice one page. Pages are 1-based and clamped into range. */
export function pageOfContacts(
  contacts: Beneficiary[],
  page: number,
): { items: Beneficiary[]; page: number; pages: number } {
  const pages = Math.max(1, Math.ceil(contacts.length / CONTACTS_PAGE_SIZE));
  const clamped = Math.min(Math.max(1, page), pages);
  const start = (clamped - 1) * CONTACTS_PAGE_SIZE;
  return { items: contacts.slice(start, start + CONTACTS_PAGE_SIZE), page: clamped, pages };
}

function shortAddress(address: string): string {
  return address.length > 12 ? `${address.slice(0, 6)}…${address.slice(-4)}` : address;
}

/** The list message. Addresses are shortened: this is a menu, not a receipt. */
export function formatContactsList(
  items: Beneficiary[],
  total: number,
  page: number,
  pages: number,
  withButtons: boolean,
): string {
  if (total === 0) return CONTACTS_EMPTY_REPLY;

  const lines = [`*Saved contacts (${total})*`, ""];
  items.forEach((b, i) => {
    lines.push(`${(page - 1) * CONTACTS_PAGE_SIZE + i + 1}. *${b.label}* — ${shortAddress(b.recipient_address)}`);
  });
  if (pages > 1) lines.push("", `Page ${page} of ${pages}.`);

  lines.push(
    "",
    withButtons
      ? "Tap *Send to*, *Rename* or *Remove* under a name."
      : "Reply `send to <name>`, `rename <name>` or `remove <name>`.",
  );
  if (pages > 1 && page < pages) lines.push(`Reply \`contacts ${page + 1}\` for the next page.`);
  return lines.join("\n");
}

export const CONTACTS_EMPTY_REPLY =
  "You haven't saved anyone yet. After you pay someone I'll offer to save them, so next time it's one tap.";

/**
 * The per-contact buttons for one page.
 *
 * Titles ARE the commands (menus.ts contract: a tap arrives as text equal to
 * its title), so tapping "Send to Chidi" is exactly typing it. Callers must
 * only offer these where a channel can draw them without clipping — see
 * contacts-flow.ts.
 */
export function contactChoices(items: Beneficiary[], page: number, pages: number): Choice[] {
  const choices: Choice[] = [];
  for (const b of items) {
    choices.push(
      { id: `contact:send:${b.id}`, title: `Send to ${b.label}` },
      { id: `contact:rename:${b.id}`, title: `Rename ${b.label}` },
      { id: `contact:remove:${b.id}`, title: `Remove ${b.label}` },
    );
  }
  if (page < pages) {
    choices.push({ id: `contact:page:${page + 1}`, title: `Contacts page ${page + 1}` });
  }
  return choices;
}

/** The confirmation choices for removing `label`. Both name the contact, so a
 *  tap on an old message cannot act on a different one. */
export function removeConfirmChoices(label: string): Choice[] {
  return [
    { id: "contact:confirm_remove", title: `Yes, remove ${label}` },
    { id: "contact:keep", title: "Keep contact" },
  ];
}

export function removePrompt(label: string): string {
  return [
    `Remove *${label}* from your saved contacts?`,
    "",
    "Past payments are not affected, and you can save them again after a future send.",
    "",
    "Reply *yes* to remove, or *no* to keep them.",
  ].join("\n");
}

export function renamePrompt(label: string): string {
  return `What should I call *${label}* now? Reply with the new name, or *cancel*.`;
}

export const RENAME_INVALID_REPLY =
  "That name won't work — use 2 to 30 letters or numbers (spaces, - and ' are fine). Try another, or reply *cancel*.";

// A removal is confirmed by saying so, or by tapping the button drawn for this
// contact. Narrower than isAffirmation on purpose: that one also accepts
// "freeze", "ok" and "do it", and a pending removal must not be confirmed by
// the word that is also the kill switch.
const REMOVE_YES = /^\s*(?:yes|y|yeah|yep|confirm|remove|remove it|delete|delete it)\s*[.!]?\s*$/i;
const KEEP = /^\s*(?:keep|keep contact|keep them|keep it)\s*[.!]?\s*$/i;

export type RemoveReading =
  | { kind: "confirmed" }
  | { kind: "declined" }
  /** A "Yes, remove X" button drawn for some other contact. */
  | { kind: "other_contact" }
  /** Not an answer at all. */
  | { kind: "unrelated" };

export function readRemoveReply(
  text: string,
  payload: DeleteBeneficiaryPendingPayload,
): RemoveReading {
  const t = text.trim();
  if (isDeclination(t) || isNegation(t) || KEEP.test(t)) return { kind: "declined" };
  if (REMOVE_YES.test(t)) return { kind: "confirmed" };

  const tapped = /^yes,?\s+remove\s+(.+)$/i.exec(t)?.[1];
  if (tapped) {
    return tapped.trim().toLowerCase() === payload.label.trim().toLowerCase()
      ? { kind: "confirmed" }
      : { kind: "other_contact" };
  }
  return { kind: "unrelated" };
}

export function isContactPayload(
  payload: PendingActionPayload,
): payload is DeleteBeneficiaryPendingPayload | RenameBeneficiaryPendingPayload {
  const action = (payload as { action?: string }).action;
  return action === "delete_beneficiary" || action === "rename_beneficiary";
}
