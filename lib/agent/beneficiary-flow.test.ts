/**
 * beneficiary-flow tests. Runner-free — run with `npm test`.
 *
 * This file is the reason the beneficiary offer no longer needs sendam-ai, so
 * it carries the cases the decoder used to absorb. The one that matters most
 * is the third group: replies that are neither yes nor no. Those are read as
 * a proposed NAME and offered back, so a wrong answer here does not merely
 * misfire — it either saves a recipient under "what time does it arrive" or
 * throws away a name the user actually typed.
 */
import {
  CONTACTS_PAGE_SIZE,
  MAX_PROPOSED_LABEL_LENGTH,
  contactChoices,
  isBeneficiaryPayload,
  isContactPayload,
  isValidBeneficiaryLabel,
  matchContact,
  pageOfContacts,
  parseContactsCommand,
  readConfirmReply,
  readRemoveReply,
} from "./beneficiary-flow";
import {
  handleContactsCommand,
  resolveContactPending,
  type ContactsDeps,
} from "./contacts-flow";
import type {
  Beneficiary,
  BeneficiaryPendingPayload,
  DeleteBeneficiaryPendingPayload,
  PendingAction,
  PendingActionPayload,
} from "@/lib/supabase/types";
import type { HandlerResult } from "./handler";

const failures: string[] = [];
let passed = 0;
let total = 0;

function check(label: string, condition: boolean): void {
  total++;
  if (condition) passed++;
  else failures.push(`  ✗ ${label}`);
}

const PAYLOAD: BeneficiaryPendingPayload = {
  action: "save_beneficiary",
  step: "confirm",
  recipientAddress: "GDJBUPILZLX6VWTSG7SCUT4EDUW4OYQ54W2PRWSL2HJKRAKDIQ3LIXAS",
  recipientUserId: null,
  recipientWhatsappNumber: null,
  suggestedLabel: "GDJBUP…IXAS",
};

const PROPOSED: BeneficiaryPendingPayload = { ...PAYLOAD, proposedLabel: "Chidi" };

// ---------------------------------------------------------------------------
// The payload guard.
// ---------------------------------------------------------------------------

check("guard accepts a beneficiary payload", isBeneficiaryPayload(PAYLOAD));
check(
  "guard rejects a freeze confirmation",
  !isBeneficiaryPayload({ action: "freeze", source: "whatsapp", reason: "x" }),
);
check(
  "guard rejects a guided-send payload",
  // `action: "send"` is the near miss the guard exists for: both payloads
  // carry an `action`, so anything looser than a literal match would narrow
  // a send row to this shape and read an address off something with none.
  !isBeneficiaryPayload({ action: "send", step: "recipient" }),
);
check(
  "guard rejects a sendam-ai flow payload",
  !isBeneficiaryPayload({ flow: "faucet_asset", token: "opaque" }),
);

// ---------------------------------------------------------------------------
// Yes.
// ---------------------------------------------------------------------------

for (const t of ["yes", "Yes", "  yes  ", "yeah", "yep", "y", "ok", "okay", "confirm", "confirmed", "do it", "go ahead", "yes!"]) {
  const reading = readConfirmReply(t, PAYLOAD);
  check(
    `yes: ${JSON.stringify(t)} accepted with no name yet`,
    reading.kind === "accepted" && reading.label === null,
  );
}

// A yes that lands on an already-proposed name saves under it directly,
// rather than asking for a name the user has already given.
{
  const reading = readConfirmReply("yes", PROPOSED);
  check(
    "yes on a proposal carries the proposed name",
    reading.kind === "accepted" && reading.label === "Chidi",
  );
}

// ---------------------------------------------------------------------------
// No. Checked before yes and before the name reading, so a user reaching for
// "cancel" gets out instead of being saved as a beneficiary called "cancel".
// ---------------------------------------------------------------------------

for (const t of ["no", "No", "nope", "nah", "n", "cancel", "stop", "not now", "nevermind", "never mind", "no thanks", "don't", "no."]) {
  check(`no: ${JSON.stringify(t)} declines`, readConfirmReply(t, PAYLOAD).kind === "declined");
}

// And a no on a proposal declines, rather than being read as a second name.
check("no on a proposal declines", readConfirmReply("no", PROPOSED).kind === "declined");

// ---------------------------------------------------------------------------
// Neither — read as a proposed name and offered back.
// ---------------------------------------------------------------------------

const PROPOSALS: Array<[string, string]> = [
  ["Chidi", "Chidi"],
  ["  Mum  ", "Mum"],
  ["Landlord 2", "Landlord 2"],
  ["my landlord", "my landlord"],
  ["Yes-Man", "Yes-Man"],
  // Anchoring is what protects this one: "yes" as a substring must not be
  // read as consent when the whole message is a name.
  ["Yesenia", "Yesenia"],
  ["No'ah", "No'ah"],
];

for (const [input, expected] of PROPOSALS) {
  const reading = readConfirmReply(input, PAYLOAD);
  check(
    `proposal: ${JSON.stringify(input)} -> ${JSON.stringify(expected)}`,
    reading.kind === "proposed" && reading.label === expected,
  );
}

// A second name at the proposal step is a correction, not noise.
{
  const reading = readConfirmReply("Adaeze", PROPOSED);
  check(
    "a new name replaces an unconfirmed proposal",
    reading.kind === "proposed" && reading.label === "Adaeze",
  );
}

// ---------------------------------------------------------------------------
// Unreadable. Nothing here may become a name.
// ---------------------------------------------------------------------------

const UNREADABLE = [
  "",
  "   ",
  // Someone typing a paragraph is not proposing a name, and quoting it back
  // in full would be nonsense.
  "a".repeat(MAX_PROPOSED_LABEL_LENGTH + 1),
  // A multi-line reply is a message, not a name.
  "Chidi\nactually wait",
  "line one\r\nline two",
];

for (const t of UNREADABLE) {
  check(
    `unreadable: ${JSON.stringify(t.slice(0, 24))}`,
    readConfirmReply(t, PAYLOAD).kind === "unreadable",
  );
}

// A reply of exactly the limit is still a proposal — the boundary is
// inclusive, and an off-by-one here silently drops a real name.
check(
  "a name of exactly the maximum length is still proposed",
  readConfirmReply("a".repeat(MAX_PROPOSED_LABEL_LENGTH), PAYLOAD).kind === "proposed",
);

// ---------------------------------------------------------------------------
// Label validation. Looser than a user's own name, and capped at 30 because
// lib/meta/client.ts matches a tapped button title back against saved labels.
// ---------------------------------------------------------------------------

for (const t of ["Mum", "Chidi", "Landlord 2", "Ade-Bola", "O'Brien", "  Mum  ", "Zainab Musa"]) {
  check(`valid label: ${JSON.stringify(t)}`, isValidBeneficiaryLabel(t));
}

for (const t of [
  "",
  " ",
  "M",
  "a".repeat(31),
  // Trailing/leading punctuation the pattern refuses, so a label always
  // starts and ends on a letter or a digit.
  "-Mum",
  "Mum-",
  "Mum!",
  "@chidi",
  "GDJBUPILZLX6VWTSG7SCUT4EDUW4OYQ54W2PRWSL2HJKRAKDIQ3LIXAS",
]) {
  check(`invalid label: ${JSON.stringify(t.slice(0, 24))}`, !isValidBeneficiaryLabel(t));
}

// ---------------------------------------------------------------------------
// /contacts — parsing.
// ---------------------------------------------------------------------------

const LISTS: Array<[string, number]> = [
  ["contacts", 1],
  ["Contacts", 1],
  ["contact", 1],
  ["my contacts", 1],
  ["saved contacts", 1],
  ["beneficiaries", 1],
  ["contacts 2", 2],
  ["Contacts page 3", 3],
  ["contacts?", 1],
  // Page 0 is not a page.
  ["contacts 0", 1],
];
for (const [input, page] of LISTS) {
  const c = parseContactsCommand(input);
  check(`list: ${JSON.stringify(input)} -> page ${page}`, c?.kind === "list" && c.page === page);
}

const NAMED: Array<[string, string, string]> = [
  ["Send to Chidi", "send", "Chidi"],
  ["send to  landlord 2 ", "send", "landlord 2"],
  ["Rename Mum", "rename", "Mum"],
  ["Remove Mum", "remove", "Mum"],
  ["delete Mum", "remove", "Mum"],
  ["Yes, remove Mum", "confirm_remove", "Mum"],
  ["yes remove Mum", "confirm_remove", "Mum"],
];
for (const [input, kind, label] of NAMED) {
  const c = parseContactsCommand(input);
  check(
    `named: ${JSON.stringify(input)} -> ${kind} ${label}`,
    c !== null && c.kind === kind && "label" in c && c.label === label,
  );
}

for (const t of [
  "",
  "balance",
  "send 5 to chidi",
  "send 5 usdc to GDJBUPILZLX6VWTSG7SCUT4EDUW4OYQ54W2PRWSL2HJKRAKDIQ3LIXAS",
  "contacts please show me everything",
  "remove",
  "rename",
  "send to",
  // A sentence is not a name; over 30 characters is never a saved label.
  `remove ${"a".repeat(31)}`,
  "who are my contacts",
]) {
  check(`not a contacts command: ${JSON.stringify(t.slice(0, 30))}`, parseContactsCommand(t) === null);
}

// ---------------------------------------------------------------------------
// /contacts — matching is exact, case-insensitive and wildcard-proof.
// ---------------------------------------------------------------------------

function bene(id: string, label: string, userId = "u1"): Beneficiary {
  return {
    id,
    user_id: userId,
    label,
    recipient_user_id: null,
    recipient_address: `G${id.toUpperCase().padEnd(55, "A")}`,
    recipient_whatsapp_number: null,
    created_at: "2026-12-01T00:00:00Z",
  };
}
const BOOK = [bene("a1", "Chidi"), bene("b2", "Mum"), bene("c3", "Landlord 2")];

check("match is case-insensitive", matchContact(BOOK, "chidi")?.id === "a1");
check("match trims", matchContact(BOOK, "  Mum ")?.id === "b2");
check("match is exact, not a prefix", matchContact(BOOK, "Chi") === null);
check("SQL wildcard % matches nothing", matchContact(BOOK, "%") === null);
check("SQL wildcard _ matches nothing", matchContact(BOOK, "M_m") === null);
check("empty matches nothing", matchContact(BOOK, "  ") === null);

// ---------------------------------------------------------------------------
// /contacts — paging and buttons.
// ---------------------------------------------------------------------------

const MANY = Array.from({ length: 9 }, (_, i) => bene(`id${i}`, `Person ${i}`));
{
  const p1 = pageOfContacts(MANY, 1);
  check("page 1 holds a full page", p1.items.length === CONTACTS_PAGE_SIZE && p1.pages === 3);
  check("last page holds the remainder", pageOfContacts(MANY, 3).items.length === 1);
  check("a page past the end clamps to the last", pageOfContacts(MANY, 99).page === 3);
  check("an empty book still has one page", pageOfContacts([], 1).pages === 1);

  const choices = contactChoices(p1.items, 1, 3);
  check("three buttons per contact plus a next-page button", choices.length === CONTACTS_PAGE_SIZE * 3 + 1);
  check("the last page has no next-page button", !contactChoices(pageOfContacts(MANY, 3).items, 3, 3).some((c) => c.title.startsWith("Contacts page")));
  check("button ids are unique", new Set(choices.map((c) => c.id)).size === choices.length);
  check(
    "every button title round-trips through the parser",
    choices.every((c) => parseContactsCommand(c.title) !== null),
  );
}

// ---------------------------------------------------------------------------
// /contacts — the remove answer.
// ---------------------------------------------------------------------------

const DEL: DeleteBeneficiaryPendingPayload = {
  action: "delete_beneficiary",
  beneficiaryId: "b2",
  label: "Mum",
};
for (const t of ["yes", "Yes", "y", "yeah", "confirm", "remove", "delete it", "Yes, remove Mum", "yes, remove mum"]) {
  check(`remove confirmed by ${JSON.stringify(t)}`, readRemoveReply(t, DEL).kind === "confirmed");
}
for (const t of ["no", "No", "n", "cancel", "stop", "Keep contact", "keep", "nevermind"]) {
  check(`remove declined by ${JSON.stringify(t)}`, readRemoveReply(t, DEL).kind === "declined");
}
// The freeze word, and the loose affirmations, must NOT confirm a deletion.
for (const t of ["freeze", "freeze it", "ok", "okay", "do it", "go ahead", "balance", "Mum"]) {
  check(`remove not confirmed by ${JSON.stringify(t)}`, readRemoveReply(t, DEL).kind === "unrelated");
}
check("a stale button for another contact is refused", readRemoveReply("Yes, remove Chidi", DEL).kind === "other_contact");

check("contact payload guard accepts delete", isContactPayload(DEL));
check("contact payload guard accepts rename", isContactPayload({ ...DEL, action: "rename_beneficiary" }));
check("contact payload guard rejects freeze", !isContactPayload({ action: "freeze", source: "whatsapp", reason: "x" }));
check("contact payload guard rejects a send flow", !isContactPayload({ action: "send", step: "recipient" }));
check("beneficiary guard rejects a contact payload", !isBeneficiaryPayload(DEL));

// ---------------------------------------------------------------------------
// /contacts — the whole flow, against an in-memory address book.
// ---------------------------------------------------------------------------

interface Harness {
  deps: ContactsDeps;
  book: Beneficiary[];
  pending: PendingAction | null;
  sends: string[];
  calls: string[];
}

function harness(initial: Beneficiary[], pendingKind: PendingAction["kind"] | null = null): Harness {
  const h: Harness = {
    book: initial.map((b) => ({ ...b })),
    pending: pendingKind
      ? {
          id: "p1",
          user_id: "u1",
          kind: pendingKind,
          payload: { action: "send", step: "recipient" },
          expires_at: "2099-01-01T00:00:00Z",
          created_at: "2026-12-01T00:00:00Z",
        }
      : null,
    sends: [],
    calls: [],
    deps: null as unknown as ContactsDeps,
  };
  h.deps = {
    // Scoped exactly like the real repository: only the caller's rows.
    listBeneficiaries: async (userId) => h.book.filter((b) => b.user_id === userId),
    deleteBeneficiary: async (userId, id) => {
      h.calls.push(`delete:${id}`);
      const before = h.book.length;
      h.book = h.book.filter((b) => !(b.id === id && b.user_id === userId));
      return h.book.length < before;
    },
    renameBeneficiary: async (userId, id, label) => {
      h.calls.push(`rename:${id}:${label}`);
      const row = h.book.find((b) => b.id === id && b.user_id === userId);
      if (!row) return "not_found";
      if (h.book.some((b) => b.user_id === userId && b.id !== id && b.label.toLowerCase() === label.toLowerCase())) {
        return "label_taken";
      }
      row.label = label;
      return "ok";
    },
    setConfirmPending: async ({ userId, payload }) => {
      h.pending = {
        id: "p2",
        user_id: userId,
        kind: "confirm",
        payload,
        expires_at: "2099-01-01T00:00:00Z",
        created_at: "2026-12-01T00:00:00Z",
      };
    },
    deletePending: async (id) => {
      h.calls.push(`deletePending:${id}`);
      if (h.pending?.id === id) h.pending = null;
    },
    startSend: async (label) => {
      h.sends.push(label);
      return { reply: `How much to ${label}?` };
    },
  };
  return h;
}

const say = (h: Harness, text: string, origin: "telegram" | "meta" = "telegram") =>
  handleContactsCommand({ userId: "u1", text, origin, pending: h.pending }, h.deps);
const answer = (h: Harness, text: string) =>
  resolveContactPending({ userId: "u1", pending: h.pending as PendingAction, text }, h.deps);
const choiceTitles = (r: HandlerResult | null) => (r?.choices ?? []).map((c) => c.title);

async function contactsFlowTests() {
  // --- list ---------------------------------------------------------------
  {
    const h = harness([...BOOK, bene("z9", "Someone Else", "u2")]);
    const r = await say(h, "/contacts");
    check("list: shows the caller's contacts", !!r && r.reply.includes("Chidi") && r.reply.includes("Mum"));
    check("list: never shows another user's contact", !!r && !r.reply.includes("Someone Else"));
    check("list: Telegram gets Send/Rename/Remove buttons per contact",
      choiceTitles(r).includes("Send to Chidi") && choiceTitles(r).includes("Rename Mum") && choiceTitles(r).includes("Remove Landlord 2"));
    check("list: no buttons for another user's contact", !choiceTitles(r).some((t) => t.includes("Someone Else")));
  }
  {
    const h = harness(BOOK);
    const r = await say(h, "/contacts", "meta");
    check("list: WhatsApp gets text commands, not silently-sliced buttons",
      !!r && !r.choices && r.reply.includes("send to <name>"));
  }
  {
    const h = harness([]);
    const r = await say(h, "contacts");
    check("list: empty book says so and offers no buttons", !!r && r.reply.includes("haven't saved") && !r.choices);
  }
  {
    const h = harness(MANY);
    const r1 = await say(h, "contacts");
    check("list: page 1 offers the next page", choiceTitles(r1).includes("Contacts page 2"));
    const r3 = await say(h, "Contacts page 3");
    check("list: page 3 shows the remainder", !!r3 && r3.reply.includes("Person 8") && !r3.reply.includes("Person 0"));
  }
  {
    const h = harness(BOOK, "send");
    await say(h, "/contacts");
    check("list: drops a half-finished send", h.pending === null);
  }
  {
    const h = harness(BOOK, "confirm");
    h.pending = { ...(h.pending as PendingAction), payload: DEL };
    await say(h, "/contacts");
    check("list: never deletes a confirm row it does not own", h.pending !== null);
  }

  // --- quick send ----------------------------------------------------------
  {
    const h = harness(BOOK);
    const r = await say(h, "Send to chidi");
    check("send: hands the SAVED label to the send flow", h.sends.length === 1 && h.sends[0] === "Chidi");
    check("send: reply comes from the send flow", r?.reply === "How much to Chidi?");
  }
  {
    const h = harness(BOOK);
    check("send: an unsaved name falls through", (await say(h, "send to Bola")) === null && h.sends.length === 0);
    check("send: a phone number falls through", (await say(h, "send to +2348012345678")) === null);
    check("send: a wildcard cannot select someone", (await say(h, "send to %")) === null && h.sends.length === 0);
  }
  {
    const h = harness([bene("z9", "Chidi", "u2")]);
    check("send: another user's contact is not reachable", (await say(h, "Send to Chidi")) === null && h.sends.length === 0);
  }

  // --- remove: needs an explicit yes ---------------------------------------
  {
    const h = harness(BOOK);
    const r = await say(h, "Remove Mum");
    check("remove: asks first, deletes nothing", h.book.length === 3 && !h.calls.some((c) => c.startsWith("delete:")));
    check("remove: a confirm row is stored for this contact",
      h.pending?.kind === "confirm" && (h.pending.payload as DeleteBeneficiaryPendingPayload).beneficiaryId === "b2");
    check("remove: Telegram gets a named Yes button and Keep", JSON.stringify(choiceTitles(r)) === JSON.stringify(["Yes, remove Mum", "Keep contact"]));

    const done = await answer(h, "Yes, remove Mum");
    check("remove: yes deletes exactly that contact", h.book.map((b) => b.id).join() === "a1,c3");
    check("remove: yes reports it", !!done && done.reply.includes("Removed *Mum*"));
    check("remove: the question is cleared", h.pending === null);
  }
  {
    const h = harness(BOOK);
    await say(h, "remove mum");
    const r = await answer(h, "no");
    check("remove: no keeps the contact", h.book.length === 3 && !!r && r.reply.includes("Kept"));
    check("remove: no clears the question", h.pending === null);
  }
  {
    const h = harness(BOOK);
    await say(h, "remove Mum");
    const r = await answer(h, "freeze");
    check("remove: 'freeze' is not a yes — it deletes nothing", h.book.length === 3);
    check("remove: 'freeze' falls through so the kill switch still works", r === null);
    check("remove: and the question is dropped", h.pending === null);
  }
  {
    const h = harness(BOOK);
    await say(h, "remove Mum");
    const r = await answer(h, "Yes, remove Chidi");
    check("remove: a stale button for another contact deletes nothing", h.book.length === 3 && !!r);
    check("remove: and the question stays open", h.pending !== null);
  }
  {
    const h = harness(BOOK);
    const r = await say(h, "Yes, remove Mum");
    check("remove: a Yes button with no question deletes nothing", h.book.length === 3 && !!r && r.reply.includes("expired"));
  }
  {
    const h = harness(BOOK);
    await say(h, "remove Mum");
    h.book = h.book.filter((b) => b.id !== "b2"); // removed from another channel meanwhile
    const r = await answer(h, "yes");
    check("remove: double removal is reported, not an error", !!r && r.reply.includes("already removed"));
  }
  {
    const h = harness(BOOK);
    const r = await say(h, "remove Nobody");
    check("remove: an unknown name is said so, nothing stored", !!r && r.reply.includes("don't have") && h.pending === null);
  }
  {
    const h = harness(BOOK);
    const r = await say(h, "Remove Mum", "meta");
    check("remove: WhatsApp gets the question as text", !!r && !r.choices && r.reply.includes("Reply *yes*"));
  }

  // --- rename --------------------------------------------------------------
  {
    const h = harness(BOOK);
    const r = await say(h, "Rename Mum");
    check("rename: asks for the new name", !!r && r.reply.includes("What should I call *Mum*"));
    const done = await answer(h, "Mama");
    check("rename: applies the new name", h.book.find((b) => b.id === "b2")?.label === "Mama");
    check("rename: reports it", !!done && done.reply.includes("Renamed *Mum* to *Mama*"));
    check("rename: the address is untouched", h.book.find((b) => b.id === "b2")?.recipient_address === BOOK[1].recipient_address);
  }
  {
    const h = harness(BOOK);
    await say(h, "Rename Mum");
    const bad = await answer(h, "!!");
    check("rename: an invalid name is refused and the question stays", !!bad && bad.reply.includes("won't work") && h.pending !== null);
    const taken = await answer(h, "chidi");
    check("rename: a taken name is refused", !!taken && taken.reply.includes("already have someone"));
    check("rename: and the question is re-armed for another try", h.pending !== null);
    check("rename: nothing changed", h.book.find((b) => b.id === "b2")?.label === "Mum");
    await answer(h, "Mama");
    check("rename: a second try succeeds", h.book.find((b) => b.id === "b2")?.label === "Mama");
  }
  {
    const h = harness(BOOK);
    await say(h, "Rename Mum");
    const r = await answer(h, "cancel");
    check("rename: cancel keeps the name", h.book.find((b) => b.id === "b2")?.label === "Mum" && !!r && h.pending === null);
  }
  for (const t of ["freeze", "balance", "/status", "contacts", "Remove Chidi"]) {
    const h = harness(BOOK);
    await say(h, "Rename Mum");
    const r = await answer(h, t);
    check(`rename: ${JSON.stringify(t)} is a new request, not a name`, r === null && h.pending === null && h.book.find((b) => b.id === "b2")?.label === "Mum");
  }

  // --- a row of some other kind is never acted on -------------------------
  {
    const h = harness(BOOK, "confirm");
    h.pending = { ...(h.pending as PendingAction), payload: { action: "freeze", source: "telegram", reason: "x" } as PendingActionPayload };
    const r = await answer(h, "yes");
    check("a freeze row is not mistaken for a contact answer", r === null && h.book.length === 3 && !h.calls.some((c) => c.startsWith("delete:")));
  }
}

contactsFlowTests()
  .then(() => {
    console.log(`beneficiary-flow: ${passed}/${total} passed`);
    if (failures.length) {
      console.error("\nFailures:\n" + failures.join("\n"));
      process.exit(1);
    }
  })
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
