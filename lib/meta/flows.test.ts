/**
 * WhatsApp Flows send composer tests (#85). Runner-free — run with `pnpm test`.
 * Exits non-zero on any failure.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  buildSendComposerFlowPayload,
  composerSendIntent,
  composerSummary,
  parseComposerReply,
} from "./flows";

const reply = (data: unknown) => ({ name: "flow", body: "Sent", response_json: JSON.stringify(data) });
const ADDRESS = "GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN7";

type Check = [string, () => boolean];

const CHECKS: Check[] = [
  ["reads recipient and amount from a composer nfm_reply, trimmed", () => {
    const f = parseComposerReply(reply({ recipient: " +2348012345678 ", amount: " 25 ", flow_token: "t" }));
    return f?.recipient === "+2348012345678" && f.amount === "25";
  }],
  ["rejects missing, malformed or non-string responses", () =>
    parseComposerReply(undefined) === null &&
    parseComposerReply({ name: "flow" }) === null &&
    parseComposerReply({ response_json: "{not json" }) === null &&
    parseComposerReply({ response_json: "null" }) === null &&
    parseComposerReply(reply({ recipient: "chidi" })) === null &&
    parseComposerReply(reply({ recipient: "chidi", amount: 25 })) === null &&
    parseComposerReply(reply({ recipient: "  ", amount: "5" })) === null],
  ["rejects over-long values and control characters", () =>
    parseComposerReply(reply({ recipient: "x".repeat(65), amount: "5" })) === null &&
    parseComposerReply(reply({ recipient: "chidi", amount: "1".repeat(33) })) === null &&
    parseComposerReply(reply({ recipient: "chi\ndi", amount: "5" })) === null],
  ["valid phone recipient and amount build a USDC intent", () => {
    const r = composerSendIntent({ recipient: "+2348012345678", amount: "12.50" });
    return r.ok && r.intent.token === "USDC" && r.intent.amount === "12.50" &&
      r.intent.recipient.kind === "phone";
  }],
  ["a saved name and a Stellar address classify like typed sends", () => {
    const label = composerSendIntent({ recipient: "Chidi", amount: "5" });
    const addr = composerSendIntent({ recipient: ADDRESS, amount: "5" });
    return label.ok && label.intent.recipient.kind === "label" &&
      addr.ok && addr.intent.recipient.kind === "address";
  }],
  ["amounts go through the strict parser: prose, zero, negatives and excess precision are refused", () =>
    ["about 5", "0", "-5", "5 to chidi", "1.123456789", "abc"].every((amount) => {
      const r = composerSendIntent({ recipient: "Chidi", amount });
      return !r.ok && r.reply.includes("isn't an amount");
    })],
  ["a phone-shaped but invalid number is refused with a country-code hint", () => {
    const r = composerSendIntent({ recipient: "+234 801", amount: "5" });
    return !r.ok && r.reply.includes("country code");
  }],
  ["summary text names amount and recipient", () =>
    composerSummary({ amount: "5", recipient: "Chidi" }) === "send 5 USDC to Chidi"],
  ["the flow message payload opens the COMPOSE screen of the configured flow", () => {
    const p = buildSendComposerFlowPayload({ flowId: "123", flowToken: "tok" });
    const params = p.interactive.action.parameters;
    return p.type === "interactive" && p.interactive.type === "flow" &&
      params.flow_id === "123" && params.flow_token === "tok" &&
      params.flow_action_payload.screen === "COMPOSE";
  }],
  ["the Flow JSON has a COMPOSE screen returning recipient and amount", () => {
    const flow = JSON.parse(readFileSync(join(__dirname, "flows", "send-composer.flow.json"), "utf8"));
    const screen = flow.screens.find((s: { id: string }) => s.id === "COMPOSE");
    const text = JSON.stringify(screen);
    return Boolean(screen?.terminal) && text.includes('"name":"recipient"') &&
      text.includes('"name":"amount"') && text.includes('"name":"complete"');
  }],
];

let passed = 0;
const failures: string[] = [];
for (const [name, check] of CHECKS) {
  let ok = false;
  try {
    ok = check();
  } catch (err) {
    failures.push(`  ✗ ${name} threw: ${(err as Error).message}`);
    continue;
  }
  if (ok) passed++;
  else failures.push(`  ✗ ${name}`);
}

console.log(`meta flows: ${passed}/${CHECKS.length} passed`);
if (failures.length) {
  console.error("\nFailures:\n" + failures.join("\n"));
  process.exit(1);
}
