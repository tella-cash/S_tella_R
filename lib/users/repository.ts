import { getSupabaseAdmin } from "@/lib/supabase/admin";
import { findChannel, upsertChannel } from "@/lib/messaging/channels";
import type { tellaUser, WhatsAppChannel } from "@/lib/supabase/types";

/**
 * Looks up (or creates) the user for an inbound WhatsApp message.
 *
 * `channel` records which provider (Twilio vs Meta Cloud API) this message
 * arrived through. It's kept current on every inbound message — not just
 * set at creation — so a user who moves between channels (e.g. during the
 * Twilio→Meta migration) always gets outbound notifications (payment
 * received, send receipts) routed through whichever API they're actually
 * reachable on. Same underlying `whatsapp_number` matches either way, since
 * both webhooks normalize to Twilio-style `whatsapp:+E164`.
 */
/**
 * Resolve an inbound WhatsApp identifier to a user, creating one if needed.
 *
 * The channel column is no longer clobbered. It used to be updated in place
 * whenever a message arrived on a different provider, which recorded "the
 * channel last used" rather than "the channels available" and silently
 * repointed every outbound notification at whichever provider happened to
 * deliver last. tella_user_channel is the record now; this column survives
 * only because half a dozen call sites still read it, and is kept in step as
 * the user's PRIMARY channel rather than as a running log of the last one.
 */
export async function findOrCreateUser({
  whatsappNumber,
  channel = "twilio",
  profileName,
}: {
  whatsappNumber: string;
  channel?: WhatsAppChannel;
  /** The provider's display name for this sender. Stored on the channel row. */
  profileName?: string | null;
}): Promise<{ user: tellaUser; isNew: boolean }> {
  const supabase = getSupabaseAdmin();

  const { data: existing, error: findError } = await supabase
    .from("tella_users")
    .select("*")
    .eq("whatsapp_number", whatsappNumber)
    .maybeSingle();

  if (findError) {
    throw new Error(`findOrCreateUser lookup failed: ${findError.message}`, {
      cause: findError,
    });
  }

  if (existing) {
    const existingUser = existing as tellaUser;

    // Dual-write while the legacy columns are still read elsewhere. The
    // channel row is the authority; this keeps the column usable until the
    // contract migration retires it.
    await recordChannel(existingUser.id, channel, whatsappNumber, existingUser.whatsapp_channel === channel, profileName);

    if (existingUser.whatsapp_channel !== channel) {
      const { data: updated, error: updateError } = await supabase
        .from("tella_users")
        .update({ whatsapp_channel: channel })
        .eq("id", existingUser.id)
        .select()
        .single();

      if (updateError) {
        throw new Error(
          `findOrCreateUser channel update failed: ${updateError.message}`,
          { cause: updateError },
        );
      }
      return { user: updated as tellaUser, isNew: false };
    }
    return { user: existingUser, isNew: false };
  }

  const { data: created, error: createError } = await supabase
    .from("tella_users")
    .insert({
      whatsapp_number: whatsappNumber,
      whatsapp_channel: channel,
      onboarding_step: "awaiting_name",
    })
    .select()
    .single();

  if (createError) {
    throw new Error(`findOrCreateUser insert failed: ${createError.message}`, {
      cause: createError,
    });
  }

  const createdUser = created as tellaUser;
  await recordChannel(createdUser.id, channel, whatsappNumber, true, profileName);

  return { user: createdUser, isNew: true };
}

/**
 * Resolve an inbound Telegram chat_id to a user, creating a standalone
 * Telegram-first account if the chat is not yet linked to any tella wallet.
 *
 * Stores a synthetic `telegram:<chatId>` key in the legacy `whatsapp_number`
 * column so unique-key invariants hold without colliding with WhatsApp E.164
 * numbers, while recording the real verified primary `telegram` channel row in
 * `tella_user_channel` (which `lib/messaging/notify.ts` reads first).
 */
export async function findOrCreateTelegramUser({
  chatId,
  displayName,
}: {
  chatId: string;
  displayName?: string | null;
}): Promise<{ user: tellaUser; isNew: boolean }> {
  const existingChannel = await findChannel("telegram", chatId);
  if (existingChannel?.verified_at) {
    const existingUser = await findUserById(existingChannel.user_id);
    if (existingUser) {
      const normalizedHandle = displayName?.trim().replace(/^@/, "") || null;
      if (normalizedHandle && existingChannel.display_name !== normalizedHandle) {
        try {
          await upsertChannel({
            userId: existingUser.id,
            provider: "telegram",
            externalId: chatId,
            displayName: normalizedHandle,
            verified: true,
          });
        } catch (err) {
          console.error("[users] telegram username sync failed", { chatId, err });
        }
      }
      return { user: existingUser, isNew: false };
    }
  }

  const supabase = getSupabaseAdmin();
  const syntheticKey = `telegram:${chatId}`;

  const { data: existingByKey, error: lookupError } = await supabase
    .from("tella_users")
    .select("*")
    .eq("whatsapp_number", syntheticKey)
    .maybeSingle();

  if (lookupError) {
    throw new Error(`findOrCreateTelegramUser lookup failed: ${lookupError.message}`, {
      cause: lookupError,
    });
  }

  if (existingByKey) {
    const user = existingByKey as tellaUser;
    await upsertChannel({
      userId: user.id,
      provider: "telegram",
      externalId: chatId,
      isPrimary: true,
      verified: true,
      ...(displayName ? { displayName } : {}),
    });
    return { user, isNew: false };
  }

  const { data: created, error: createError } = await supabase
    .from("tella_users")
    .insert({
      whatsapp_number: syntheticKey,
      whatsapp_channel: "meta",
      onboarding_step: "awaiting_name",
    })
    .select()
    .single();

  if (createError) {
    throw new Error(`findOrCreateTelegramUser insert failed: ${createError.message}`, {
      cause: createError,
    });
  }

  const createdUser = created as tellaUser;
  await upsertChannel({
    userId: createdUser.id,
    provider: "telegram",
    externalId: chatId,
    isPrimary: true,
    verified: true,
    ...(displayName ? { displayName } : {}),
  });

  return { user: createdUser, isNew: true };
}

/**
 * Mirror an inbound WhatsApp identifier into tella_user_channel.
 *
 * Best-effort and deliberately non-fatal: the legacy columns are still
 * written and still read, so a failure here degrades the fan-out for one
 * message rather than dropping the message. It becomes fatal on the day the
 * contract migration removes that fallback, and not before.
 *
 * An inbound message is proof the channel belongs to whoever answered on it,
 * so it is verified on sight — unlike Telegram, which has to be linked from
 * an already-authenticated channel first.
 */
async function recordChannel(
  userId: string,
  provider: WhatsAppChannel,
  externalId: string,
  isPrimary: boolean,
  displayName?: string | null,
): Promise<void> {
  try {
    await upsertChannel({
      userId,
      provider,
      externalId,
      isPrimary,
      verified: true,
      // Passed only when the provider actually sent one. upsertChannel omits
      // the column for `undefined`, so a delivery without a profile name
      // leaves an existing one alone instead of blanking it.
      ...(displayName ? { displayName } : {}),
    });
  } catch (err) {
    console.error("[users] channel mirror failed", { userId, provider, err });
  }
}


export async function completeOnboarding({
  userId,
  name,
}: {
  userId: string;
  name: string;
}): Promise<tellaUser> {
  const supabase = getSupabaseAdmin();
  const { data, error } = await supabase
    .from("tella_users")
    .update({
      profile_name: name,
      onboarding_step: "completed",
    })
    .eq("id", userId)
    .select()
    .single();

  if (error) throw new Error(`completeOnboarding failed: ${error.message}`);
  return data as tellaUser;
}


export async function markWalletPending(userId: string): Promise<void> {
  const supabase = getSupabaseAdmin();
  const { error } = await supabase
    .from("tella_users")
    .update({ wallet_status: "pending" })
    .eq("id", userId);
  if (error) throw new Error(`markWalletPending failed: ${error.message}`);
}

/**
 * Persists a freshly generated keypair's address + encrypted secret WHILE
 * STILL 'pending' — before funding or the trustline run, on purpose. If the
 * process dies between this call and setWalletActive, a retry
 * (provisionWalletForUser) finds these already written and resumes funding
 * the SAME account instead of generating and funding an orphaned second one.
 */
export async function saveWalletKeys({
  userId,
  address,
  secretCiphertext,
}: {
  userId: string;
  address: string;
  secretCiphertext: string;
}): Promise<void> {
  const supabase = getSupabaseAdmin();
  const { error } = await supabase
    .from("tella_users")
    .update({ wallet_address: address, stellar_secret_ciphertext: secretCiphertext })
    .eq("id", userId);
  if (error) throw new Error(`saveWalletKeys failed: ${error.message}`);
}

export async function setWalletActive({
  userId,
  address,
}: {
  userId: string;
  address: string;
}): Promise<void> {
  const supabase = getSupabaseAdmin();
  const { error } = await supabase
    .from("tella_users")
    .update({ wallet_address: address, wallet_status: "active" })
    .eq("id", userId);
  if (error) throw new Error(`setWalletActive failed: ${error.message}`);
}

export async function markWalletFailed(userId: string): Promise<void> {
  const supabase = getSupabaseAdmin();
  const { error } = await supabase
    .from("tella_users")
    .update({ wallet_status: "failed" })
    .eq("id", userId);
  if (error) throw new Error(`markWalletFailed failed: ${error.message}`);
}

/**
 * Users whose wallet provisioning never completed.
 *
 * Both 'failed' and long-stuck 'pending' are returned. A 'pending' row older
 * than the grace period means the process died between markWalletPending and
 * setWalletActive — provision.ts's own comment says such users are
 * recoverable by re-running: it activates the existing wallet_address if one
 * was already written rather than generating and funding a second keypair.
 */
export async function listUsersNeedingWallet(
  stalePendingMinutes = 10,
  limit = 50,
): Promise<tellaUser[]> {
  const supabase = getSupabaseAdmin();
  const staleBefore = new Date(
    Date.now() - stalePendingMinutes * 60 * 1000,
  ).toISOString();

  const { data, error } = await supabase
    .from("tella_users")
    .select("*")
    .or(`wallet_status.eq.failed,and(wallet_status.eq.pending,updated_at.lt.${staleBefore})`)
    .order("updated_at", { ascending: true })
    .limit(limit);

  if (error) throw new Error(`listUsersNeedingWallet failed: ${error.message}`);
  return (data as tellaUser[]) ?? [];
}

/** By primary key. Used by jobs that hold a user_id rather than a channel id. */
export async function findUserById(userId: string): Promise<tellaUser | null> {
  const supabase = getSupabaseAdmin();
  const { data, error } = await supabase
    .from("tella_users")
    .select("*")
    .eq("id", userId)
    .maybeSingle();

  if (error) throw new Error(`findUserById failed: ${error.message}`);
  return (data as tellaUser | null) ?? null;
}

export async function findUserByWhatsApp(
  whatsappNumber: string,
): Promise<tellaUser | null> {
  const supabase = getSupabaseAdmin();
  const { data, error } = await supabase
    .from("tella_users")
    .select("*")
    .eq("whatsapp_number", whatsappNumber)
    .maybeSingle();

  if (error) throw new Error(`findUserByWhatsApp failed: ${error.message}`);
  return (data as tellaUser | null) ?? null;
}

/**
 * Look up a verified Telegram user by their `@username` (case-insensitive).
 * Used when a sender types `send 5 to @username`.
 */
export async function findUserByTelegramUsername(
  username: string,
): Promise<tellaUser | null> {
  const clean = username.trim().replace(/^@/, "");
  if (!clean) return null;

  const supabase = getSupabaseAdmin();
  const { data, error } = await supabase
    .from("tella_user_channel")
    .select("user_id")
    .eq("provider", "telegram")
    .not("verified_at", "is", null)
    .ilike("display_name", clean)
    .limit(1)
    .maybeSingle();

  if (error) {
    throw new Error(`findUserByTelegramUsername failed: ${error.message}`);
  }
  const userId = (data as { user_id: string } | null)?.user_id;
  if (!userId) return null;

  return findUserById(userId);
}

/**
 * Look up a user's linked Telegram `@username` (display_name), if any.
 */
export async function findTelegramUsernameForUser(
  userId: string,
): Promise<string | null> {
  const supabase = getSupabaseAdmin();
  const { data, error } = await supabase
    .from("tella_user_channel")
    .select("display_name")
    .eq("user_id", userId)
    .eq("provider", "telegram")
    .not("verified_at", "is", null)
    .limit(1)
    .maybeSingle();

  if (error) {
    throw new Error(`findTelegramUsernameForUser failed: ${error.message}`);
  }
  const name = (data as { display_name: string | null } | null)?.display_name?.trim();
  return name ? name.replace(/^@/, "") : null;
}

/**
 * Resolves an on-chain wallet address back to the tella user who owns it,
 * so an inbound transfer from another tella user can be labeled with their
 * name instead of a shortened address. Case-SENSITIVE: unlike EVM's
 * checksum-casing (which was never guaranteed to match byte-for-byte, hence
 * the old `ilike` here), a Stellar StrKey address is case-significant —
 * lowercasing or otherwise re-casing it produces either an invalid address
 * or a different one.
 */
export async function findUserByWalletAddress(
  address: string,
): Promise<tellaUser | null> {
  const supabase = getSupabaseAdmin();
  const { data, error } = await supabase
    .from("tella_users")
    .select("*")
    .eq("wallet_address", address)
    .maybeSingle();

  if (error) {
    throw new Error(`findUserByWalletAddress failed: ${error.message}`);
  }
  return (data as tellaUser | null) ?? null;
}