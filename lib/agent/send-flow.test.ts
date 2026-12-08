/**
 * Guided send flow tests. Runner-free — run with `npm test`.
 *
 * Two things are pinned here and they are not the same kind of thing.
 *
 * parseSendAmount decides how much money moves, from a string a person typed
 * in a chat window. The interesting column is REJECTED: every entry there is
 * something that could plausibly arrive at the "how much?" question, and
 * accepting any of them means a transfer for an amount the user did not name.
 *
 * The choice round-trip is the other half. A tapped option has to arrive back
 * as text identical to the label that was drawn, or the recipient the user
 * picked is not the recipient the send resolves. That contract is stated in
 * menus.ts and was previously guaranteed only by every title being a short
 * literal in that file; the moment the options became the user's own
 * beneficiary names it needed an encoding and a test.
 */
import {
  parseSendAmount,
  parseSendReply,
  beneficiaryChoices,
  isSendFlowPayload,
  recipientPrompt,
  recipientPromptWithAmount,
} from "./send-flow";
import { classifyRecipient } from "./parse-send";
import {
  encodeChoiceData,
  titleForCallbackData,
  QUICK_CHOICES,
  TELEGRAM_SEND_METHOD_CHOICES,
  WHATSAPP_SEND_METHOD_CHOICES,
} from "./menus";
import type { Beneficiary } from "@/lib/supabase/types";

let passed = 0;
const failures: string[] = [];

function check(label: string, ok: boolean, detail = ""): void {
  if (ok) passed++;
  else failures.push(`  ✗ ${label}${detail ? ` — ${detail}` : ""}`);
}

/* ---------- parseSendAmount ---------- */

const ACCEPTED: Array<[string, string]> = [
  ["5", "5"],
  ["  5  ", "5"],
  ["12.50", "12.50"],
  ["0.0000001", "0.0000001"],
  ["5 usdc", "5"],
  ["5USDC", "5"],
  ["usdc 5", "5"],
  ["1000", "1000"],
  // The digits are returned as typed, never round-tripped through a float.
  ["0.10", "0.10"],
];

const REJECTED: string[] = [
  // Not a number at all.
  "", "   ", "all of it", "the usual", "lots",
  // A number with an instruction wrapped around it. "5 to chidi" at the
  // amount step means the user answered a different question than the one
  // asked, and guessing which half is the amount is how the wrong person
  // gets paid.
  "5 to chidi", "send 5", "about 5", "5 or 6", "5, actually 10",
  // Zero and negatives. Number() accepts both and every downstream check is
  // a `>` comparison, so a zero would sail through as a valid transfer.
  "0", "0.0", "-5", "-0.5",
  // More precision than Stellar's ledger has (7 decimal places for every
  // classic asset). Truncating silently would move a different amount than
  // the one on screen.
  "1.12345678",
  // Shapes that Number() forgives and a wallet must not.
  "1e3", "0x5", "Infinity", "NaN", "5.", ".5", "1,000", "５",
  // Currency the flow does not deal in.
  "5 ngn", "$5", "₦5000",
];

for (const [text, expected] of ACCEPTED) {
  const got = parseSendAmount(text);
  check(
    `accepts ${JSON.stringify(text)}`,
    got === expected,
    `got ${JSON.stringify(got)}, expected ${JSON.stringify(expected)}`,
  );
}

for (const text of REJECTED) {
  const got = parseSendAmount(text);
  check(`rejects ${JSON.stringify(text)}`, got === null, `got ${JSON.stringify(got)}`);
}

/* ---------- parseSendReply: one answer, either slot, or both ---------- */

/**
 * The question is "who are you sending to?" and people do not answer it with
 * only a name. Reading the whole reply as a label meant "5 to chidi" was
 * looked up as a beneficiary of that name, which nobody has.
 *
 * The two rows that would send money to the WRONG PLACE if this split them are
 * called out below. A phone number with spaces ends in digits; a saved name
 * can too.
 */
const SLOTS: Array<[string, string | null, string | null]> = [
  // amount alone
  ["5", "5", null],
  ["5 usdc", "5", null],
  ["usdc 5", "5", null],
  ["12.50", "12.50", null],
  // recipient alone
  ["chidi", null, "chidi"],
  ["Mum", null, "Mum"],
  // both, amount first — with and without "to"
  ["5 to chidi", "5", "chidi"],
  ["5 chidi", "5", "chidi"],
  ["5 usdc to chidi", "5", "chidi"],
  ["12.50 to Mum", "12.50", "Mum"],
  ["send 5 to chidi", "5", "chidi"],
  // both, recipient first — how people actually reply to "5 USDC to who?"
  ["chidi 5", "5", "chidi"],
  ["Mum 12.50", "12.50", "Mum"],
  // A phone number written with spaces ends in digits. Splitting it would read
  // "5678" as the amount and send to a truncated number.
  ["+234 801 234 5678", null, "+234 801 234 5678"],
  ["5 to +234 801 234 5678", "5", "+234 801 234 5678"],
  // An address is never split either.
  [
    "GDJBUPILZLX6VWTSG7SCUT4EDUW4OYQ54W2PRWSL2HJKRAKDIQ3LIXAS",
    null,
    "GDJBUPILZLX6VWTSG7SCUT4EDUW4OYQ54W2PRWSL2HJKRAKDIQ3LIXAS",
  ],
  // Telegram @username recipients — never split or drop the @username.
  ["@amara", null, "@amara"],
  ["@amara_123", null, "@amara_123"],
  ["5 to @amara", "5", "@amara"],
  ["5 @amara", "5", "@amara"],
  ["5 usdc to @amara", "5", "@amara"],
  ["send 5 to @amara", "5", "@amara"],
  ["@amara 5", "5", "@amara"],
  // Empty.
  ["", null, null],
  ["   ", null, null],
];

for (const [text, amount, recipient] of SLOTS) {
  const got = parseSendReply(text);
  check(
    `slots ${JSON.stringify(text)}`,
    got.amount === amount && got.recipient === recipient,
    `got ${JSON.stringify(got)}`,
  );
}

// A saved name ending in a number DOES split here, and that is deliberate:
// whether "Landlord 2" is a name is a fact about the user's address book, not
// about the string. handleSendFlowResponse checks saved labels against the
// whole reply first, so a saved name always wins. This pins the split so that
// the guard is never quietly removed as unnecessary.
check(
  "a trailing number splits — the address-book check at the call site is what prevents it",
  (() => {
    const r = parseSendReply("Landlord 2");
    return r.amount === "2" && r.recipient === "Landlord";
  })(),
);

/* ---------- payload narrowing ---------- */

check(
  "narrows a send payload",
  isSendFlowPayload({ action: "send", step: "recipient" }),
);
check(
  "does not narrow a freeze payload",
  !isSendFlowPayload({ action: "freeze", source: "whatsapp", reason: "x" }),
);
check(
  "does not narrow a decoder-flow payload",
  !isSendFlowPayload({ flow: "save_beneficiary", token: "opaque" }),
);

/* ---------- choice round-trip ---------- */

function beneficiary(label: string, id = "b1"): Beneficiary {
  return {
    id,
    user_id: "u1",
    label,
    recipient_user_id: null,
    recipient_address: "GBGOHIMW63HB2MOV2DY6WLES27ZDADXQEC3BR4RUC64GNSQDCRIPEYRE",
    recipient_whatsapp_number: null,
    created_at: new Date().toISOString(),
  };
}

// Static choices keep travelling as ids, so renaming a button's copy cannot
// stop it matching itself.
for (const c of QUICK_CHOICES) {
  check(
    `static choice round-trips: ${c.title}`,
    titleForCallbackData(encodeChoiceData(c)!) === c.title,
  );
}

// Dynamic ones carry their own title. The names below are the ones that would
// break a naive encoding: one that collides with a static button id, and one
// that is long enough to have been truncated by the old renderers.
const DYNAMIC_LABELS = [
  "Mum",
  "Chidi",
  "ubiquitous computing",
  "balance",
  "My address",
  "Landlord 2",
  "Ada's shop",
  "Zoë",
];

for (const label of DYNAMIC_LABELS) {
  const [choice] = beneficiaryChoices([beneficiary(label)]);
  const data = encodeChoiceData(choice);
  check(
    `dynamic choice round-trips: ${JSON.stringify(label)}`,
    data !== null && titleForCallbackData(data) === label,
    `data=${JSON.stringify(data)}`,
  );
}

// A beneficiary nicknamed after a button must not come back as that button.
const [balanceBene] = beneficiaryChoices([beneficiary("balance")]);
check(
  "a beneficiary named after a button does not collide with it",
  encodeChoiceData(balanceBene) !== "balance",
  `got ${JSON.stringify(encodeChoiceData(balanceBene))}`,
);

// Too long to round-trip in 64 bytes → null, so the renderer degrades the set
// to text instead of drawing a button whose data is clipped.
const overlong = beneficiaryChoices([beneficiary("é".repeat(40))])[0];
check(
  "refuses to encode a title that cannot fit callback_data",
  encodeChoiceData(overlong) === null,
);

check("unknown callback data resolves to null", titleForCallbackData("nope") === null);
check("empty dynamic payload resolves to null", titleForCallbackData("t:") === null);

/* ---------- offered list is bounded ---------- */

const many = Array.from({ length: 25 }, (_, i) => beneficiary(`Person ${i}`, `b${i}`));
check("caps how many saved names are offered", beneficiaryChoices(many).length === 8);
check("offers nothing when nothing is saved", beneficiaryChoices([]).length === 0);


/* ---------- classifyRecipient for Telegram @username ---------- */

const tgLower = classifyRecipient("@amara");
check(
  "classifies @amara as telegram_username",
  tgLower.kind === "telegram_username" && tgLower.username === "amara",
  `got ${JSON.stringify(tgLower)}`,
);

const tgMixed = classifyRecipient("  @Amara_99  ");
check(
  "normalizes @username case and trims whitespace",
  tgMixed.kind === "telegram_username" && tgMixed.username === "amara_99",
  `got ${JSON.stringify(tgMixed)}`,
);

/* ---------- separated send-method choices round-trip ---------- */

check(
  "TELEGRAM_SEND_METHOD_CHOICES exposes @username and wallet address options",
  TELEGRAM_SEND_METHOD_CHOICES.map((c) => c.title).join("|") ===
    "By @username|By wallet address",
);

check(
  "WHATSAPP_SEND_METHOD_CHOICES exposes phone number and wallet address options",
  WHATSAPP_SEND_METHOD_CHOICES.map((c) => c.title).join("|") ===
    "By phone number|By wallet address",
);

for (const c of TELEGRAM_SEND_METHOD_CHOICES) {
  const data = encodeChoiceData(c);
  check(
    `telegram send-method choice round-trips: ${c.title}`,
    data === c.id && titleForCallbackData(data!) === c.title,
    `data=${JSON.stringify(data)}`,
  );
}

for (const c of WHATSAPP_SEND_METHOD_CHOICES) {
  const data = encodeChoiceData(c);
  check(
    `whatsapp send-method choice round-trips: ${c.title}`,
    data === c.id && titleForCallbackData(data!) === c.title,
    `data=${JSON.stringify(data)}`,
  );
}

/* ---------- channel-tailored recipient prompts ---------- */

const tgSaved = recipientPrompt(true, "telegram");
const tgFresh = recipientPrompt(false, "telegram");
const metaSaved = recipientPrompt(true, "meta");
const metaFresh = recipientPrompt(false, "meta");
const twilioSaved = recipientPrompt(true, "twilio");
const twilioFresh = recipientPrompt(false, "twilio");

check(
  "recipientPrompt(true, telegram) mentions @username and not phone number",
  tgSaved.includes("@username") &&
    tgSaved.includes("Tap a saved name") &&
    !tgSaved.toLowerCase().includes("phone number"),
);
check(
  "recipientPrompt(false, telegram) mentions @username and wallet address",
  tgFresh.includes("@username") &&
    tgFresh.includes("Stellar wallet address") &&
    !tgFresh.toLowerCase().includes("phone number"),
);
check(
  "recipientPrompt(true, meta) mentions phone number and not @username",
  metaSaved.includes("phone number") &&
    metaSaved.includes("Tap a saved name") &&
    !metaSaved.includes("@username"),
);
check(
  "recipientPrompt(false, meta) mentions phone number with country code",
  metaFresh.includes("phone number with the country code") &&
    !metaFresh.includes("@username"),
);
check(
  "recipientPrompt(true, twilio) matches meta copy",
  twilioSaved === metaSaved,
);
check(
  "recipientPrompt(false, twilio) matches meta copy",
  twilioFresh === metaFresh,
);

const tgAmtSaved = recipientPromptWithAmount("10", true, "telegram");
const tgAmtFresh = recipientPromptWithAmount("10", false, "telegram");
const metaAmtSaved = recipientPromptWithAmount("10", true, "meta");
const metaAmtFresh = recipientPromptWithAmount("10", false, "meta");
const twilioAmtSaved = recipientPromptWithAmount("10", true, "twilio");
const twilioAmtFresh = recipientPromptWithAmount("10", false, "twilio");

check(
  "recipientPromptWithAmount(telegram, saved) includes amount and @username",
  tgAmtSaved.startsWith("10 USDC to who?") &&
    tgAmtSaved.includes("@username") &&
    !tgAmtSaved.toLowerCase().includes("phone number"),
);
check(
  "recipientPromptWithAmount(telegram, fresh) includes amount and @username example",
  tgAmtFresh.startsWith("10 USDC to who?") &&
    tgAmtFresh.includes("@amara") &&
    !tgAmtFresh.toLowerCase().includes("phone number"),
);
check(
  "recipientPromptWithAmount(meta, saved) includes amount and phone number",
  metaAmtSaved.startsWith("10 USDC to who?") &&
    metaAmtSaved.includes("phone number") &&
    !metaAmtSaved.includes("@username"),
);
check(
  "recipientPromptWithAmount(meta, fresh) includes amount and country code hint",
  metaAmtFresh.startsWith("10 USDC to who?") &&
    metaAmtFresh.includes("phone number with the country code") &&
    !metaAmtFresh.includes("@username"),
);
check(
  "recipientPromptWithAmount(twilio) matches meta copy for saved and fresh",
  twilioAmtSaved === metaAmtSaved && twilioAmtFresh === metaAmtFresh,
);

const total =
  ACCEPTED.length +
  REJECTED.length +
  SLOTS.length +
  1 +
  3 +
  QUICK_CHOICES.length +
  DYNAMIC_LABELS.length +
  TELEGRAM_SEND_METHOD_CHOICES.length +
  WHATSAPP_SEND_METHOD_CHOICES.length +
  // The standalone checks below the loops (6 original + 15 new).
  21;

console.log(`send-flow: ${passed}/${total} passed`);
if (failures.length) {
  console.error("\nFailures:\n" + failures.join("\n"));
  process.exit(1);
}
