/**
 * Deterministic local fallback decoder tests.
 * Run with `pnpm test`. Exits non-zero on any failure.
 */

import { localDecodeFallback } from "./local-fallback";

const VALID_STELLAR =
  "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN";

type Check = [string, () => boolean];

const CHECKS: Check[] = [
  [
    "parses pay <amount> usdc to <contact>",
    () => {
      const out = localDecodeFallback("pay 12.5 usdc to amara");
      return (
        out.intent === "SEND" &&
        out.amount === "12.5" &&
        out.asset === "USDC" &&
        out.recipient === "amara"
      );
    },
  ],
  [
    "parses transfer to Stellar StrKey",
    () => {
      const out = localDecodeFallback(`transfer 25 to ${VALID_STELLAR}`);
      return (
        out.intent === "SEND" &&
        out.amount === "25" &&
        out.recipient === VALID_STELLAR
      );
    },
  ],
  [
    "parses transfer to phone number",
    () => {
      const out = localDecodeFallback("send 10 usdc to +2348012345678");
      return (
        out.intent === "SEND" &&
        out.amount === "10" &&
        out.recipient === "+2348012345678"
      );
    },
  ],
  [
    "parses transfer to Telegram @username",
    () => {
      const out = localDecodeFallback("send 5 usdc to @vinci00001");
      return (
        out.intent === "SEND" &&
        out.amount === "5" &&
        out.recipient === "@vinci00001"
      );
    },
  ],
  [
    "refuses ambiguous prose recipient on full send (keeps guided flow safe)",
    () => {
      const out = localDecodeFallback("send 50 usdc to my landlord for rent");
      return out.intent === "SEND" && out.recipient === null;
    },
  ],
  [
    "recognizes faucet question",
    () => localDecodeFallback("how do I get testnet usdc?").intent === "FAUCET",
  ],
  [
    "recognizes fees question",
    () => localDecodeFallback("what are the fees?").intent === "FEES",
  ],
  [
    "recognizes contacts query",
    () => localDecodeFallback("show my saved contacts").intent === "LIST_CONTACTS",
  ],
  [
    "recognizes security question",
    () => localDecodeFallback("is my wallet safe?").intent === "SECURITY",
  ],
  [
    "returns UNKNOWN for empty or unrecognized prose",
    () =>
      localDecodeFallback("").intent === "UNKNOWN" &&
      localDecodeFallback("what is the weather in lagos").intent === "UNKNOWN",
  ],
  [
    "recognizes hold cancellation variations as CANCEL",
    () =>
      localDecodeFallback("cancel hold").intent === "CANCEL" &&
      localDecodeFallback("please cancel the hold").intent === "CANCEL" &&
      localDecodeFallback("cancel hold #42").intent === "CANCEL" &&
      localDecodeFallback("cancel pending hold 7!").intent === "CANCEL" &&
      localDecodeFallback("stop the transfer").intent === "CANCEL",
  ],
  [
    "recognizes spend-limit and policy queries as SECURITY",
    () =>
      localDecodeFallback("what is my daily limit?").intent === "SECURITY" &&
      localDecodeFallback("check my spending limit").intent === "SECURITY" &&
      localDecodeFallback("what are the policy limits and hold threshold?").intent === "SECURITY" &&
      localDecodeFallback("how does the timelock work?").intent === "SECURITY",
  ],
  [
    "recognizes send-history variations as HISTORY",
    () =>
      localDecodeFallback("show my send history").intent === "HISTORY" &&
      localDecodeFallback("view recent transfers").intent === "HISTORY" &&
      localDecodeFallback("list past sends").intent === "HISTORY",
  ],
  [
    "recognizes help and options variations as HELP",
    () =>
      localDecodeFallback("show options").intent === "HELP" &&
      localDecodeFallback("what are the available commands?").intent === "HELP",
  ],
  [
    "stays conservative on SEND with multi-word prose recipients",
    () => {
      const out = localDecodeFallback("pay 100 usdc to the coffee shop downstairs");
      return out.intent === "SEND" && out.recipient === null && out.amount === "100";
    },
  ],
];

let passed = 0;
const failures: string[] = [];

for (const [name, fn] of CHECKS) {
  let ok = false;
  try {
    ok = fn();
  } catch (err) {
    failures.push(`  ✗ ${name} threw: ${(err as Error).message}`);
    continue;
  }
  if (ok) passed++;
  else failures.push(`  ✗ ${name}`);
}

console.log(`local-fallback: ${passed}/${CHECKS.length} passed`);
if (failures.length) {
  console.error("\nFailures:\n" + failures.join("\n"));
  process.exit(1);
}
