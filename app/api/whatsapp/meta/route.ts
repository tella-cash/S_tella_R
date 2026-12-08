import { NextResponse, after } from "next/server";
import { handleInbound } from "@/lib/messaging/inbound";
import {
  verifyMetaSignature,
  extractMetaTextMessages,
  type MetaWebhookPayload,
} from "@/lib/whatsapp/meta-webhook";
import { allowUnsignedWebhooks, redactNumber } from "@/lib/whatsapp/signature-policy";

// The reply is composed inside after(), past the 200 the provider already
// has. Without an explicit ceiling that background work runs on the platform
// default and a slow call can be killed mid-flight, which is exactly how a
// turn goes missing with no reply and no error. The per-call timeouts in the
// decoder are sized to fit inside this.
export const maxDuration = 60;


/**
 * Meta WhatsApp Cloud API webhook.
 *
 * GET  — handshake. Meta sends `hub.mode`, `hub.verify_token`, `hub.challenge`.
 *        We echo back the challenge if the token matches.
 * POST — message events. Verified via X-Hub-Signature-256 (HMAC-SHA256 over
 *        the raw request body with the app secret).
 *
 * This runs in parallel to the Twilio webhook at /api/whatsapp during the
 * migration. Downstream agent + side-effect handling is shared.
 */

export async function GET(request: Request) {
  const url = new URL(request.url);
  const mode = url.searchParams.get("hub.mode");
  const token = url.searchParams.get("hub.verify_token");
  const challenge = url.searchParams.get("hub.challenge");

  const expected = process.env.META_WHATSAPP_VERIFY_TOKEN;
  if (!expected) {
    return NextResponse.json(
      { error: "Server is missing META_WHATSAPP_VERIFY_TOKEN" },
      { status: 500 },
    );
  }

  if (mode === "subscribe" && token === expected && challenge) {
    return new NextResponse(challenge, {
      status: 200,
      headers: { "Content-Type": "text/plain" },
    });
  }

  return NextResponse.json({ error: "Forbidden" }, { status: 403 });
}

export async function POST(request: Request) {
  const rawBody = await request.text();
  const signature = request.headers.get("x-hub-signature-256") ?? "";

  // Enforced everywhere — see lib/whatsapp/signature-policy for why this is
  // no longer conditional on NODE_ENV.
  if (!verifyMetaSignature(rawBody, signature)) {
    if (!allowUnsignedWebhooks()) {
      console.warn("[meta] signature validation failed", {
        hasSignature: Boolean(signature),
      });
      return NextResponse.json({ error: "Invalid signature" }, { status: 403 });
    }
    console.warn("[meta] invalid signature (allowed by WHATSAPP_ALLOW_UNSIGNED)");
  }

  let payload: MetaWebhookPayload;
  try {
    payload = JSON.parse(rawBody) as MetaWebhookPayload;
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  // Meta sends many event types (status updates, deliveries, etc.).
  // We only act on inbound text messages here; status events are 200'd silently.
  const messages = extractMetaTextMessages(payload);

  if (messages.length === 0) {
    return new NextResponse(null, { status: 200 });
  }

  after(async () => {
    // One delivery can carry several messages, and a redelivery can carry a
    // different subset of the same ones — so each is claimed on its own,
    // inside handleInbound.
    for (const msg of messages) {
      // Redacted for the same reason the Twilio route redacts: the message
      // id is enough to find this message in Meta's console, and the phone
      // number, profile name and body are not things that belong in stdout.
      console.log("[meta] incoming", {
        id: msg.messageId,
        from: redactNumber(msg.fromE164),
        chars: msg.text.length,
      });

      try {
        await handleInbound({
          provider: "meta",
          externalId: msg.fromE164,
          text: msg.text,
          messageId: msg.messageId,
          profileName: msg.profileName,
        });
      } catch (err) {
        console.error("[meta] inbound failed", { id: msg.messageId, err });
      }
    }
  });

  return new NextResponse(null, { status: 200 });
}

