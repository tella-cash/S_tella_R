import type { MessageProvider } from "@/lib/messaging/processed-messages";
import type { UnlinkRefusal, UserChannel } from "@/lib/messaging/channels";

/**
 * `/unlink <channel>` (#81): detach a secondary messaging channel. Pure parsing
 * and wording; the handler does the lookups and mints the confirmation link,
 * and app/api/security/unlink does the deletion after a PIN or passkey.
 */

const CHANNEL_WORDS: Record<string, MessageProvider> = {
  telegram: "telegram",
  tg: "telegram",
  whatsapp: "meta",
  wa: "meta",
};

export type UnlinkRequest =
  | { kind: "unlink"; provider: MessageProvider }
  | { kind: "usage" };

/**
 * `/unlink telegram`, `unlink whatsapp`, `/unlink@Bot tg`. A bare `/unlink` or
 * an unknown channel asks for usage. Anything else is not an unlink request.
 */
export function parseUnlinkRequest(text: string): UnlinkRequest | null {
  const match = text.trim().match(/^\/?unlink(?:@\w+)?(?:\s+(.*))?$/i);
  if (!match) return null;
  const word = (match[1] ?? "").trim().toLowerCase();
  const provider = CHANNEL_WORDS[word];
  return provider ? { kind: "unlink", provider } : { kind: "usage" };
}

export function channelLabel(provider: MessageProvider): string {
  return provider === "telegram" ? "Telegram" : "WhatsApp";
}

export const UNLINK_USAGE =
  "Which channel? Send */unlink telegram* or */unlink whatsapp*. You need at least one other linked channel to keep.";

/** Why an unlink was refused, in the user's terms. */
export function unlinkRefusalReply(reason: UnlinkRefusal, provider: MessageProvider): string {
  const label = channelLabel(provider);
  switch (reason) {
    case "not_linked":
      return `${label} isn't linked to your tella account, so there's nothing to unlink.`;
    case "ambiguous":
      return `You have more than one ${label} chat linked. Reply *help* and a human will remove the right one with you.`;
    case "last_channel":
      return [
        `I can't unlink ${label}: it's one of your last ways into this account.`,
        "",
        "You need at least two working channels before removing one, so you can never lock yourself out.",
      ].join("\n");
  }
}

/** The link the user must open to confirm with their PIN or passkey. */
export function unlinkConfirmReply(channel: UserChannel, url: string, sameChannel: boolean): string {
  const label = channelLabel(channel.provider);
  return [
    `Confirm unlinking ${label}:`,
    "",
    url,
    "",
    "Open it and confirm with Face ID, your fingerprint or your PIN. It works once and expires in 10 minutes. Nothing changes until you confirm.",
    ...(sameChannel
      ? ["", `This chat is the ${label} one, so after you confirm I'll stop answering here.`]
      : []),
  ].join("\n");
}

export function buildUnlinkUrl(token: string, base = process.env.APP_BASE_URL ?? ""): string {
  return `${base.replace(/\/$/, "")}/security/unlink/${token}`;
}
