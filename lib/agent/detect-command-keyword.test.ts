/**
 * hasCommandKeyword & /status detector/formatter tests. Runner-free — run with `pnpm test`.
 */
import { hasCommandKeyword, isStatusRequest } from "./detect-command-keyword";
import { formatStatusReply, truncateStellarAddress } from "./replies";

const SHOULD: string[] = [
  // Tier 0 shorthands and taps.
  "balance", "BALANCE", "  address  ", "history", "help", "cancel",
  "/balance", "Check balance",
  "/status", "/status@TellaStellarBot", "status", "my status",
  // The same intents buried in a sentence — anchored fast-path misses these.
  "what's my balance?", "abeg send me my balance",
  "actually, can I see my wallet address",
  "no wait, show me my transactions",
  "send 5 usdc to chidi", "send 20 to 08012345678",
  "i want to transfer some money", "fund my wallet please",
  "who are my beneficiaries?",
  "what is my wallet status?",
];

const SHOULD_NOT: string[] = [
  // Names — the whole reason this is word-boundary matched.
  "Chidi", "Mum", "Landlord", "Sandra", "Helper", "Menuka", "Balancia",
  "my landlord", "Uncle Emeka", "the guy from work",
  // Answers to the prompt itself.
  "yes", "no", "yeah save him", "abeg no",
  // Nothing to act on.
  "", "   ", "???", "asdkjhasd",
];

const STATUS_SHOULD = [
  "/status",
  "/status@TellaStellarBot",
  "status",
  "  STATUS  ",
  "my status",
  "wallet status",
  "account status",
];

const STATUS_SHOULD_NOT = [
  "balance",
  "send 5 to status",
  "what is the status of my transfer?",
  "",
];

let passed = 0;
const failures: string[] = [];
for (const t of SHOULD) {
  if (hasCommandKeyword(t)) passed++;
  else failures.push(`  ✗ expected KEYWORD for ${JSON.stringify(t)}`);
}
for (const t of SHOULD_NOT) {
  if (!hasCommandKeyword(t)) passed++;
  else failures.push(`  ✗ expected NO keyword for ${JSON.stringify(t)}`);
}
for (const t of STATUS_SHOULD) {
  if (isStatusRequest(t)) passed++;
  else failures.push(`  ✗ expected isStatusRequest=true for ${JSON.stringify(t)}`);
}
for (const t of STATUS_SHOULD_NOT) {
  if (!isStatusRequest(t)) passed++;
  else failures.push(`  ✗ expected isStatusRequest=false for ${JSON.stringify(t)}`);
}

// Verify status formatting truncates G... address and never leaks sensitive fields
{
  const fullPubKey = "GC4KBZJUQDIYHXU6X3TR5FURGOVZY67JWVH77A2SF3L5EEJ2GE3RQHOS";
  const reply = formatStatusReply({
    network: "TESTNET",
    telegramUsername: "alice_dev",
    walletAddress: fullPubKey,
    walletStatus: "active",
    usdcTrustline: "active",
    hasPin: true,
    hasPasskey: true,
    frozen: false,
  });

  const checks: Array<[string, boolean]> = [
    ["truncates Stellar address cleanly", truncateStellarAddress(fullPubKey) === "GC4KBZ…3RQHOS"],
    ["includes network", reply.includes("Stellar Testnet")],
    ["includes @username", reply.includes("@alice_dev")],
    ["includes truncated G... address", reply.includes("GC4KBZ…3RQHOS")],
    ["does not include full public key", !reply.includes(fullPubKey)],
    ["includes USDC trustline status", reply.includes("Enabled")],
    ["includes Passkey + PIN enrollment", reply.includes("Passkey + PIN")],
    ["includes freeze status", reply.includes("Active (unfrozen)")],
  ];

  for (const [label, ok] of checks) {
    if (ok) passed++;
    else failures.push(`  ✗ status format check failed: ${label}`);
  }
}

const total =
  SHOULD.length + SHOULD_NOT.length + STATUS_SHOULD.length + STATUS_SHOULD_NOT.length + 8;
console.log(`detect-command-keyword: ${passed}/${total} passed`);
if (failures.length) { console.error("\nFailures:\n" + failures.join("\n")); process.exit(1); }
