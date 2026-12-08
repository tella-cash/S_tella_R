import { titleForCallbackData } from "@/lib/agent/menus";

export interface TelegramUpdate {
  update_id: number;
  message?: {
    message_id: number;
    text?: string;
    chat: { id: number; type: string };
    from?: { id: number; username?: string; first_name?: string };
  };
  /** A tapped inline-keyboard button. See lib/telegram/client.ts. */
  callback_query?: {
    id: string;
    data?: string;
    message?: { message_id: number; chat: { id: number; type: string } };
    from?: { id: number; username?: string };
  };
}

export interface InboundUpdate {
  chatId: string;
  text: string;
  messageId: string;
  username: string | null;
  tapped: boolean;
  callbackId: string | null;
  /** Set when this is the `/start <token>` linking handshake. */
  startToken: string | null;
}

/**
 * Flatten Telegram's two inbound shapes into one.
 *
 * A tapped inline button arrives as a callback_query carrying the choice's
 * id, not its label. Resolving it back to the title here is what keeps the
 * promise made in lib/agent/menus.ts: by the time anything downstream sees
 * it, a tap is indistinguishable from the user having typed the button.
 */
export function extractTelegramInbound(update: TelegramUpdate): InboundUpdate | null {
  const cb = update.callback_query;
  if (cb?.data && cb.message) {
    const title = titleForCallbackData(cb.data);
    if (!title) {
      console.warn("[telegram] unknown callback id", { data: cb.data });
      return null;
    }
    return {
      chatId: String(cb.message.chat.id),
      text: title,
      messageId: `cb:${cb.id}`,
      username: cb.from?.username ?? null,
      tapped: true,
      callbackId: cb.id,
      startToken: null,
    };
  }

  const message = update.message;
  // Only plain text in private chats. A group chat containing a wallet bot is
  // not something to serve balances into by accident.
  if (!message?.text || message.chat.type !== "private") return null;

  const trimmed = message.text.trim();
  const startMatch = /^\/start\s+(\S+)$/.exec(trimmed);

  return {
    chatId: String(message.chat.id),
    text: trimmed,
    messageId: String(update.update_id),
    username: message.from?.username ?? null,
    tapped: false,
    callbackId: null,
    startToken: startMatch ? startMatch[1] : null,
  };
}
