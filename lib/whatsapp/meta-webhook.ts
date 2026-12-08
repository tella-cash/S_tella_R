import crypto from "node:crypto";

export interface IncomingMessage {
  fromE164: string;
  text: string;
  messageId: string;
  profileName?: string;
}

export interface MetaWebhookPayload {
  object?: string;
  entry?: Array<{
    changes?: Array<{
      field?: string;
      value?: {
        contacts?: Array<{ profile?: { name?: string }; wa_id?: string }>;
        messages?: Array<{
          id?: string;
          from?: string;
          type?: string;
          text?: { body?: string };
          interactive?: {
            type?: string;
            button_reply?: { id?: string; title?: string };
            list_reply?: { id?: string; title?: string };
          };
        }>;
      };
    }>;
  }>;
}

export function verifyMetaSignature(rawBody: string, signature: string): boolean {
  const secret = process.env.META_WHATSAPP_APP_SECRET;
  if (!secret || !signature.startsWith("sha256=")) return false;

  const expected = crypto
    .createHmac("sha256", secret)
    .update(rawBody)
    .digest("hex");
  const received = signature.slice("sha256=".length);

  const expectedBuf = Buffer.from(expected, "hex");
  const receivedBuf = Buffer.from(received, "hex");
  if (expectedBuf.length !== receivedBuf.length) return false;
  return crypto.timingSafeEqual(expectedBuf, receivedBuf);
}

export function extractMetaTextMessages(payload: MetaWebhookPayload): IncomingMessage[] {
  const out: IncomingMessage[] = [];
  for (const entry of payload.entry ?? []) {
    for (const change of entry.changes ?? []) {
      const value = change.value;
      const profile = value?.contacts?.[0]?.profile?.name;
      for (const m of value?.messages ?? []) {
        if (!m.from || !m.id) continue;

        if (m.type === "text" && m.text?.body) {
          out.push({
            fromE164: m.from,
            text: m.text.body,
            messageId: m.id,
            profileName: profile,
          });
          continue;
        }

        if (m.type === "interactive") {
          const title =
            m.interactive?.button_reply?.title ??
            m.interactive?.list_reply?.title;
          if (title) {
            out.push({
              fromE164: m.from,
              text: title,
              messageId: m.id,
              profileName: profile,
            });
          }
        }
      }
    }
  }
  return out;
}
