/**
 * Deterministic webhook route, signature, callback, and idempotency tests.
 * Runner-free — run with `pnpm test` with zero external network calls.
 */
import crypto from "node:crypto";
import { POST as telegramPost } from "@/app/api/telegram/route";
import { GET as metaGet, POST as metaPost } from "@/app/api/whatsapp/meta/route";
import { extractTelegramInbound } from "@/lib/telegram/webhook";
import {
  verifyMetaSignature,
  extractMetaTextMessages,
} from "@/lib/whatsapp/meta-webhook";
import {
  claimMessage,
  messageKey,
  type ProcessedMessageStore,
} from "./processed-messages";

let passed = 0;
const failures: string[] = [];

function check(label: string, ok: boolean, detail = ""): void {
  if (ok) passed++;
  else failures.push(`  ✗ ${label}${detail ? ` — ${detail}` : ""}`);
}

function signMeta(body: string, secret: string): string {
  return (
    "sha256=" +
    crypto.createHmac("sha256", secret).update(body).digest("hex")
  );
}

function createInMemoryStore(): ProcessedMessageStore {
  const seen = new Set<string>();
  return {
    from(_table: string) {
      return {
        async insert(row) {
          if (seen.has(row.key)) {
            return { error: { code: "23505", message: "duplicate key value violates unique constraint" } };
          }
          seen.add(row.key);
          return { error: null };
        },
      };
    },
  };
}

async function run() {
  const origTgSecret = process.env.TELEGRAM_WEBHOOK_SECRET;
  const origMetaSecret = process.env.META_WHATSAPP_APP_SECRET;
  const origMetaVerify = process.env.META_WHATSAPP_VERIFY_TOKEN;
  const origAllowUnsigned = process.env.WHATSAPP_ALLOW_UNSIGNED;

  try {
    /* ---------- /api/telegram route: auth & group-chat rejection ---------- */
    process.env.TELEGRAM_WEBHOOK_SECRET = "tg-test-secret-123";

    const tgMissingSecret = await telegramPost(
      new Request("https://tella.test/api/telegram", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ update_id: 1 }),
      }),
    );
    check(
      "/api/telegram rejects missing secret header with 401",
      tgMissingSecret.status === 401,
      `status=${tgMissingSecret.status}`,
    );

    const tgWrongSecret = await telegramPost(
      new Request("https://tella.test/api/telegram", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-telegram-bot-api-secret-token": "wrong-secret",
        },
        body: JSON.stringify({ update_id: 2 }),
      }),
    );
    check(
      "/api/telegram rejects invalid secret header with 401",
      tgWrongSecret.status === 401,
      `status=${tgWrongSecret.status}`,
    );

    const tgBadJson = await telegramPost(
      new Request("https://tella.test/api/telegram", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-telegram-bot-api-secret-token": "tg-test-secret-123",
        },
        body: "{not-json",
      }),
    );
    check(
      "/api/telegram rejects invalid JSON with 400",
      tgBadJson.status === 400,
      `status=${tgBadJson.status}`,
    );

    const tgGroupChat = await telegramPost(
      new Request("https://tella.test/api/telegram", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-telegram-bot-api-secret-token": "tg-test-secret-123",
        },
        body: JSON.stringify({
          update_id: 100,
          message: {
            message_id: 10,
            text: "balance",
            chat: { id: -100123456, type: "supergroup" },
            from: { id: 42, username: "amara" },
          },
        }),
      }),
    );
    check(
      "/api/telegram ignores non-private group chats with 200 ok",
      tgGroupChat.status === 200 && (await tgGroupChat.json()).ok === true,
      `status=${tgGroupChat.status}`,
    );

    /* ---------- extractTelegramInbound: private, group, callback_query ---------- */
    const groupExtracted = extractTelegramInbound({
      update_id: 101,
      message: {
        message_id: 11,
        text: "balance",
        chat: { id: -999, type: "group" },
      },
    });
    check("extractTelegramInbound ignores group chats", groupExtracted === null);

    const privateExtracted = extractTelegramInbound({
      update_id: 102,
      message: {
        message_id: 12,
        text: "  /start tok_abc123  ",
        chat: { id: 777, type: "private" },
        from: { id: 777, username: "amara" },
      },
    });
    check(
      "extractTelegramInbound extracts private /start token and chatId",
      privateExtracted !== null &&
        privateExtracted.chatId === "777" &&
        privateExtracted.startToken === "tok_abc123" &&
        privateExtracted.messageId === "102" &&
        privateExtracted.tapped === false,
      `got ${JSON.stringify(privateExtracted)}`,
    );

    const cbValid = extractTelegramInbound({
      update_id: 103,
      callback_query: {
        id: "cbq_42",
        data: "send_by_username",
        message: { message_id: 13, chat: { id: 777, type: "private" } },
        from: { id: 777, username: "amara" },
      },
    });
    check(
      "extractTelegramInbound resolves valid callback_query to button title and cb:<id>",
      cbValid !== null &&
        cbValid.tapped === true &&
        cbValid.callbackId === "cbq_42" &&
        cbValid.messageId === "cb:cbq_42" &&
        cbValid.text === "By @username",
      `got ${JSON.stringify(cbValid)}`,
    );

    const cbRetired = extractTelegramInbound({
      update_id: 104,
      callback_query: {
        id: "cbq_old",
        data: "retired_button_id",
        message: { message_id: 14, chat: { id: 777, type: "private" } },
      },
    });
    check(
      "extractTelegramInbound returns null for retired callback_query so route acknowledges spinner",
      cbRetired === null,
    );

    /* ---------- /api/whatsapp/meta: HMAC-SHA256 & handshake ---------- */
    process.env.META_WHATSAPP_APP_SECRET = "meta-app-secret-xyz";
    process.env.META_WHATSAPP_VERIFY_TOKEN = "meta-verify-token-xyz";
    process.env.WHATSAPP_ALLOW_UNSIGNED = "false";

    const rawStatusBody = JSON.stringify({
      object: "whatsapp_business_account",
      entry: [{ changes: [{ field: "messages", value: {} }] }],
    });
    const validSig = signMeta(rawStatusBody, "meta-app-secret-xyz");
    const wrongSig = signMeta(rawStatusBody, "wrong-secret");

    check(
      "verifyMetaSignature accepts valid HMAC-SHA256",
      verifyMetaSignature(rawStatusBody, validSig) === true,
    );
    check(
      "verifyMetaSignature rejects wrong secret HMAC",
      verifyMetaSignature(rawStatusBody, wrongSig) === false,
    );
    check(
      "verifyMetaSignature rejects tampered body",
      verifyMetaSignature(rawStatusBody + " ", validSig) === false,
    );
    check(
      "verifyMetaSignature rejects missing sha256= prefix",
      verifyMetaSignature(rawStatusBody, validSig.slice("sha256=".length)) === false,
    );
    check(
      "verifyMetaSignature rejects length-mismatched hex signature",
      verifyMetaSignature(rawStatusBody, "sha256=deadbeef") === false,
    );

    const metaNoSig = await metaPost(
      new Request("https://tella.test/api/whatsapp/meta", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: rawStatusBody,
      }),
    );
    check(
      "/api/whatsapp/meta rejects missing signature with 403",
      metaNoSig.status === 403,
      `status=${metaNoSig.status}`,
    );

    const metaBadSig = await metaPost(
      new Request("https://tella.test/api/whatsapp/meta", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-hub-signature-256": wrongSig,
        },
        body: rawStatusBody,
      }),
    );
    check(
      "/api/whatsapp/meta rejects invalid signature with 403",
      metaBadSig.status === 403,
      `status=${metaBadSig.status}`,
    );

    const metaValidStatus = await metaPost(
      new Request("https://tella.test/api/whatsapp/meta", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-hub-signature-256": validSig,
        },
        body: rawStatusBody,
      }),
    );
    check(
      "/api/whatsapp/meta accepts validly signed status payload with 200",
      metaValidStatus.status === 200,
      `status=${metaValidStatus.status}`,
    );

    const metaHandshakeOk = await metaGet(
      new Request(
        "https://tella.test/api/whatsapp/meta?hub.mode=subscribe&hub.verify_token=meta-verify-token-xyz&hub.challenge=chal_999",
      ),
    );
    check(
      "/api/whatsapp/meta GET handshake echoes challenge with 200",
      metaHandshakeOk.status === 200 && (await metaHandshakeOk.text()) === "chal_999",
      `status=${metaHandshakeOk.status}`,
    );

    const metaHandshakeBad = await metaGet(
      new Request(
        "https://tella.test/api/whatsapp/meta?hub.mode=subscribe&hub.verify_token=bad&hub.challenge=chal_999",
      ),
    );
    check(
      "/api/whatsapp/meta GET handshake rejects bad verify token with 403",
      metaHandshakeBad.status === 403,
      `status=${metaHandshakeBad.status}`,
    );

    const extractedWa = extractMetaTextMessages({
      entry: [
        {
          changes: [
            {
              value: {
                contacts: [{ profile: { name: "Amara" }, wa_id: "2348012345678" }],
                messages: [
                  { id: "wamid.1", from: "2348012345678", type: "text", text: { body: "balance" } },
                  {
                    id: "wamid.2",
                    from: "2348012345678",
                    type: "interactive",
                    interactive: { button_reply: { id: "send_by_phone", title: "By phone number" } },
                  },
                ],
              },
            },
          ],
        },
      ],
    });
    check(
      "extractMetaTextMessages extracts both text and interactive button replies",
      extractedWa.length === 2 &&
        extractedWa[0].text === "balance" &&
        extractedWa[1].text === "By phone number",
      `got ${JSON.stringify(extractedWa)}`,
    );

    /* ---------- claimMessage: duplicate-delivery idempotency ---------- */
    check(
      "messageKey namespaces provider and messageId",
      messageKey("meta", "wamid.1") === "meta:wamid.1" &&
        messageKey("telegram", "cb:42") === "telegram:cb:42",
    );

    const store = createInMemoryStore();
    const firstMeta = await claimMessage({ provider: "meta", messageId: "wamid.dup1", store });
    const secondMeta = await claimMessage({ provider: "meta", messageId: "wamid.dup1", store });
    const sameIdTelegram = await claimMessage({ provider: "telegram", messageId: "wamid.dup1", store });
    const dupTelegram = await claimMessage({ provider: "telegram", messageId: "wamid.dup1", store });

    check("claimMessage accepts first Meta delivery", firstMeta === true);
    check("claimMessage drops duplicate Meta messageId", secondMeta === false);
    check("claimMessage namespaces identical messageId across providers", sameIdTelegram === true);
    check("claimMessage drops duplicate Telegram messageId", dupTelegram === false);

    const failingStore: ProcessedMessageStore = {
      from() {
        return {
          async insert() {
            return { error: { code: "42P01", message: "relation does not exist" } };
          },
        };
      },
    };
    let threw = false;
    try {
      await claimMessage({ provider: "telegram", messageId: "err-1", store: failingStore });
    } catch {
      threw = true;
    }
    check("claimMessage fails closed on unexpected DB errors", threw === true);
  } finally {
    if (origTgSecret === undefined) delete process.env.TELEGRAM_WEBHOOK_SECRET;
    else process.env.TELEGRAM_WEBHOOK_SECRET = origTgSecret;
    if (origMetaSecret === undefined) delete process.env.META_WHATSAPP_APP_SECRET;
    else process.env.META_WHATSAPP_APP_SECRET = origMetaSecret;
    if (origMetaVerify === undefined) delete process.env.META_WHATSAPP_VERIFY_TOKEN;
    else process.env.META_WHATSAPP_VERIFY_TOKEN = origMetaVerify;
    if (origAllowUnsigned === undefined) delete process.env.WHATSAPP_ALLOW_UNSIGNED;
    else process.env.WHATSAPP_ALLOW_UNSIGNED = origAllowUnsigned;
  }

  const total = 25;
  console.log(`inbound: ${passed}/${total} passed`);
  if (failures.length || passed !== total) {
    console.error("\nFailures:\n" + failures.join("\n"));
    process.exit(1);
  }
}

run();
