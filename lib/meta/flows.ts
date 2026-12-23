import { classifyRecipient, type ParsedSendIntent } from "@/lib/agent/parse-send";
import { parseSendAmount } from "@/lib/agent/send-flow";

/**
 * WhatsApp Flows send composer (#85).
 *
 * The flow (lib/meta/flows/send-composer.flow.json, Flow JSON v5) collects a
 * recipient and an amount inside WhatsApp and returns them in an `nfm_reply`
 * interactive message. These helpers turn that reply into a ParsedSendIntent
 * using the same strict rules as the guided send: parseSendAmount for the
 * amount, classifyRecipient for the recipient. The intent then goes to
 * startSendFlow like every other send, which resolves the recipient, applies
 * the limits and issues the `/confirm/[token]` link. Nothing here moves money
 * or skips confirmation.
 */

/** The fields a completed composer flow carries. */
export interface ComposerSendFields {
  amount: string;
  recipient: string;
}

const MAX_RECIPIENT_CHARS = 64;
const MAX_AMOUNT_CHARS = 32;

interface NfmReply {
  name?: string;
  body?: string;
  response_json?: string;
}

/**
 * Reads the recipient and amount from an `nfm_reply`. Returns null for
 * anything that is not a well-formed composer response: invalid JSON, missing
 * or non-string fields, control characters, or values longer than any real
 * recipient or amount.
 */
export function parseComposerReply(nfm: NfmReply | undefined | null): ComposerSendFields | null {
  if (!nfm || typeof nfm.response_json !== "string") return null;
  let data: unknown;
  try {
    data = JSON.parse(nfm.response_json);
  } catch {
    return null;
  }
  if (!data || typeof data !== "object") return null;
  const { amount, recipient } = data as Record<string, unknown>;
  if (typeof amount !== "string" || typeof recipient !== "string") return null;

  const a = amount.trim();
  const r = recipient.trim();
  if (!a || !r || a.length > MAX_AMOUNT_CHARS || r.length > MAX_RECIPIENT_CHARS) return null;
  if (/[\u0000-\u001f\u007f]/.test(a + r)) return null;
  return { amount: a, recipient: r };
}

export type ComposerIntentResult =
  | { ok: true; intent: ParsedSendIntent }
  | { ok: false; reply: string };

/**
 * Validates composer fields the same way the guided send validates typed
 * answers, and builds the intent startSendFlow takes.
 */
export function composerSendIntent(fields: ComposerSendFields): ComposerIntentResult {
  const amount = parseSendAmount(fields.amount);
  if (!amount) {
    return {
      ok: false,
      reply: `"${fields.amount}" isn't an amount I can send. Use a number like 25 or 12.50, then try the form again.`,
    };
  }
  const recipient = classifyRecipient(fields.recipient);
  if (recipient.kind === "invalid_phone") {
    return {
      ok: false,
      reply: `${recipient.typed} doesn't look like a full phone number. Include the country code, like +234…, then try the form again.`,
    };
  }
  return { ok: true, intent: { amount, token: "USDC", recipient } };
}

/** The plain-text form of a composer submission, for logs and the message claim. */
export function composerSummary(fields: ComposerSendFields): string {
  return `send ${fields.amount} USDC to ${fields.recipient}`;
}

/**
 * The interactive `flow` message that opens the composer. The flow id comes
 * from META_WHATSAPP_SEND_FLOW_ID (the published flow in Meta's Flow Builder);
 * `flowToken` comes back in the nfm_reply so a response can be tied to the
 * message that opened it.
 */
export function buildSendComposerFlowPayload({
  flowId,
  flowToken,
  body = "Choose who to pay and how much. You'll confirm with your PIN or Face ID before anything is sent.",
  cta = "Send USDC",
}: {
  flowId: string;
  flowToken: string;
  body?: string;
  cta?: string;
}) {
  return {
    type: "interactive",
    interactive: {
      type: "flow",
      body: { text: body },
      action: {
        name: "flow",
        parameters: {
          flow_message_version: "3",
          flow_token: flowToken,
          flow_id: flowId,
          flow_cta: cta,
          flow_action: "navigate",
          flow_action_payload: { screen: "COMPOSE" },
        },
      },
    },
  } as const;
}
