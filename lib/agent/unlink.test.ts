/**
 * `/unlink <channel>` tests (#81). Runner-free — run with `pnpm test`.
 * Exits non-zero on any failure.
 */

import {
  isActiveChannel,
  MIN_ACTIVE_CHANNELS_TO_UNLINK,
  planUnlink,
  type UserChannel,
} from "@/lib/messaging/channels";
import {
  UNLINK_USAGE,
  buildUnlinkUrl,
  parseUnlinkRequest,
  unlinkConfirmReply,
  unlinkRefusalReply,
} from "./unlink";

function channel(over: Partial<UserChannel>): UserChannel {
  return {
    id: "c1",
    user_id: "u1",
    provider: "meta",
    external_id: "2348000000001",
    display_name: null,
    is_primary: false,
    verified_at: "2026-12-01T00:00:00.000Z",
    last_inbound_at: null,
    created_at: "2026-12-01T00:00:00.000Z",
    ...over,
  };
}

const WA = channel({ id: "wa", provider: "meta", is_primary: true, created_at: "2026-11-01T00:00:00.000Z" });
const TG = channel({ id: "tg", provider: "telegram", external_id: "777", created_at: "2026-12-01T00:00:00.000Z" });
const TG_UNVERIFIED = { ...TG, verified_at: null };

type Check = [string, () => boolean];

const CHECKS: Check[] = [
  ["parses /unlink telegram, unlink whatsapp, aliases, @bot suffix and case", () => {
    const p = (t: string) => JSON.stringify(parseUnlinkRequest(t));
    return (
      p("/unlink telegram") === JSON.stringify({ kind: "unlink", provider: "telegram" }) &&
      p("unlink WhatsApp") === JSON.stringify({ kind: "unlink", provider: "meta" }) &&
      p("/unlink@TellaBot tg") === JSON.stringify({ kind: "unlink", provider: "telegram" }) &&
      p("  /UNLINK wa  ") === JSON.stringify({ kind: "unlink", provider: "meta" })
    );
  }],
  ["a bare /unlink or an unknown channel asks for usage", () =>
    parseUnlinkRequest("/unlink")?.kind === "usage" &&
    parseUnlinkRequest("unlink signal")?.kind === "usage"],
  ["other messages are not unlink requests", () =>
    ["unlinked", "send 5 to unlink", "/link telegram", "please unlink me"].every(
      (t) => parseUnlinkRequest(t) === null,
    )],
  ["two active channels: unlinking the secondary is allowed, with no promotion", () => {
    const plan = planUnlink([WA, TG], { provider: "telegram" });
    return plan.ok && plan.channel.id === "tg" && plan.promote === null;
  }],
  ["unlinking the primary promotes the remaining active channel", () => {
    const plan = planUnlink([WA, TG], { provider: "meta" });
    return plan.ok && plan.channel.id === "wa" && plan.promote?.id === "tg";
  }],
  ["a single channel is the last way in and is refused", () => {
    const plan = planUnlink([WA], { provider: "meta" });
    return !plan.ok && plan.reason === "last_channel";
  }],
  ["an unverified second channel does not count as active", () => {
    const plan = planUnlink([WA, TG_UNVERIFIED], { provider: "telegram" });
    return !plan.ok && plan.reason === "last_channel" && !isActiveChannel(TG_UNVERIFIED);
  }],
  ["the minimum is two active channels", () => MIN_ACTIVE_CHANNELS_TO_UNLINK === 2],
  ["a channel that is not linked is refused as not_linked", () => {
    const plan = planUnlink([WA], { provider: "telegram" });
    return !plan.ok && plan.reason === "not_linked";
  }],
  ["two chats on the same provider are ambiguous by provider, but fine by id", () => {
    const WA2 = channel({ id: "wa2", provider: "meta", external_id: "2348000000002" });
    const byProvider = planUnlink([WA, WA2, TG], { provider: "meta" });
    const byId = planUnlink([WA, WA2, TG], { id: "wa2" });
    return !byProvider.ok && byProvider.reason === "ambiguous" && byId.ok && byId.channel.id === "wa2";
  }],
  ["refusal replies name the channel and the reason", () =>
    unlinkRefusalReply("last_channel", "telegram").includes("Telegram") &&
    unlinkRefusalReply("last_channel", "telegram").includes("at least two") &&
    unlinkRefusalReply("not_linked", "meta").includes("WhatsApp isn't linked")],
  ["the confirm reply carries the link, says nothing changes yet, and warns when it is this chat", () => {
    const url = buildUnlinkUrl("tok-1", "https://example.test/");
    const other = unlinkConfirmReply(TG, url, false);
    const same = unlinkConfirmReply(TG, url, true);
    return (
      url === "https://example.test/security/unlink/tok-1" &&
      other.includes(url) &&
      other.includes("Nothing changes until you confirm") &&
      !other.includes("stop answering here") &&
      same.includes("stop answering here")
    );
  }],
  ["usage text names both commands", () => UNLINK_USAGE.includes("/unlink telegram") && UNLINK_USAGE.includes("/unlink whatsapp")],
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

console.log(`unlink: ${passed}/${CHECKS.length} passed`);
if (failures.length) {
  console.error("\nFailures:\n" + failures.join("\n"));
  process.exit(1);
}
