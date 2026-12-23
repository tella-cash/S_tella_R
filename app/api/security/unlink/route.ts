import { NextResponse } from "next/server";
import { readJson } from "@/lib/http/json";
import { loadResetContext, consumeResetToken } from "@/lib/security/reset-tokens";
import { verifyPin } from "@/lib/auth/pin";
import { recordAuthAttempt, resetAuthAttempts, formatRetryAfter } from "@/lib/auth/rate-limit";
import { verifyAuthentication } from "@/lib/webauthn/server";
import { consumeChallenge, listCredentials, updateCredentialCounter } from "@/lib/webauthn/repository";
import { listChannels, planUnlink, unlinkChannel } from "@/lib/messaging/channels";
import { notifyUser } from "@/lib/messaging/notify";
import { PROVIDERS } from "@/lib/messaging/providers";
import { channelLabel, unlinkRefusalReply } from "@/lib/agent/unlink";
import type { AuthenticationResponseJSON } from "@simplewebauthn/server";

export const dynamic = "force-dynamic";

/**
 * POST /api/security/unlink (#81)
 *
 * The out-of-band half of `/unlink <channel>`. The chat command only mints a
 * single-use token; the link is removed here, and only after a PIN or passkey.
 * The "at least two active channels" rule is checked again against fresh rows
 * (unlinkChannel), so a link minted earlier cannot remove the last channel.
 *
 * The token is consumed only on success: a wrong PIN costs an attempt, not
 * the link.
 */
export async function POST(request: Request) {
  const parsed = await readJson<{
    token?: string;
    pin?: string;
    assertion?: AuthenticationResponseJSON;
  }>(request);
  if (!parsed.ok) return parsed.response;
  const body = parsed.body;

  if (!body.token) {
    return NextResponse.json({ error: "Missing token" }, { status: 400 });
  }

  const ctx = await loadResetContext(body.token, "unlink_channel");
  const channelId = ctx?.token.payload?.channelId;
  if (!ctx || !channelId) {
    return NextResponse.json(
      { error: "This link is invalid, already used, or expired." },
      { status: 404 },
    );
  }

  // Refuse before asking for a factor if the rule no longer holds.
  const channels = await listChannels(ctx.user.id);
  const plan = planUnlink(channels, { id: channelId });
  if (!plan.ok) {
    const provider = channels.find((c) => c.id === channelId)?.provider ?? "telegram";
    return NextResponse.json({ error: unlinkRefusalReply(plan.reason, provider) }, { status: 409 });
  }

  const attempt = await recordAuthAttempt(ctx.user.id, "pin_verify");
  if (!attempt.allowed) {
    return NextResponse.json(
      { error: `Too many attempts. Try again in ${formatRetryAfter(attempt.retryAfterSeconds)}.` },
      { status: 429 },
    );
  }

  let proved = false;
  if (body.assertion) {
    const challenge = await consumeChallenge(ctx.user.id, "authentication");
    const credentials = challenge ? await listCredentials(ctx.user.id) : [];
    const credential = credentials.find((c) => c.credential_id === body.assertion!.id);
    if (challenge && credential) {
      try {
        const verification = await verifyAuthentication(body.assertion, challenge, credential);
        if (verification.verified) {
          await updateCredentialCounter(
            credential.credential_id,
            verification.authenticationInfo.newCounter,
          );
          proved = true;
        }
      } catch (err) {
        console.error("[security] unlink passkey verify threw", { err });
      }
    }
  } else if (body.pin) {
    proved = ctx.user.pin_hash ? await verifyPin(body.pin, ctx.user.pin_hash) : false;
  }

  if (!proved) {
    return NextResponse.json({ error: "That didn't match. Try again." }, { status: 401 });
  }

  const consumed = await consumeResetToken(ctx.token.id);
  if (!consumed) {
    return NextResponse.json({ error: "This link was already used." }, { status: 409 });
  }
  await resetAuthAttempts(ctx.user.id, "pin_verify");

  const result = await unlinkChannel({ userId: ctx.user.id, id: channelId });
  if (!result.ok) {
    return NextResponse.json(
      { error: unlinkRefusalReply(result.reason, plan.channel.provider) },
      { status: 409 },
    );
  }

  const label = channelLabel(result.channel.provider);
  // The remaining channels hear about it (the fan-out reads the table, which
  // no longer has the removed row), and so does the removed chat itself, once:
  // whoever holds it should know it no longer controls this account.
  await Promise.allSettled([
    notifyUser({
      user: ctx.user,
      body: [
        `🔓 ${label} was unlinked from your tella account.`,
        "",
        "If this wasn't you, reply *freeze* immediately.",
      ].join("\n"),
    }),
    PROVIDERS[result.channel.provider].sendText({
      to: result.channel.external_id,
      body: "This chat has been unlinked from your tella account. Messages here no longer reach it.",
    }),
  ]);

  console.log("[security] channel unlinked via web", {
    userId: ctx.user.id,
    provider: result.channel.provider,
    promoted: result.promote?.id ?? null,
  });
  return NextResponse.json({ ok: true, provider: result.channel.provider });
}
