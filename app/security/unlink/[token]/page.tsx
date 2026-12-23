import { loadResetContext } from "@/lib/security/reset-tokens";
import { listFactors } from "@/lib/auth/factors";
import { listChannels } from "@/lib/messaging/channels";
import { channelLabel } from "@/lib/agent/unlink";
import { ConfirmShell } from "@/app/confirm/[token]/confirm-shell";
import { InvalidLinkCard } from "@/app/security/[token]/invalid-link-card";
import { UnlinkClient } from "./unlink-client";
import { returnTarget, asProvider } from "@/lib/messaging/return-link";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Unlink a channel from tella",
  description: "Confirm it's you before a messaging channel is removed from your account.",
  other: { referrer: "no-referrer" },
  robots: { index: false, follow: false, nocache: true },
};

/**
 * The out-of-band confirmation for `/unlink <channel>` (#81). The chat command
 * only minted this link; the channel is removed by /api/security/unlink once
 * the user proves a PIN or passkey here.
 */
export default async function UnlinkPage({
  params,
}: {
  params: Promise<{ token: string }>;
}) {
  const { token } = await params;
  const ctx = await loadResetContext(token, "unlink_channel");
  const channelId = ctx?.token.payload?.channelId;
  const channel = ctx && channelId
    ? (await listChannels(ctx.user.id)).find((c) => c.id === channelId)
    : undefined;

  if (!ctx || !channel) {
    return (
      <ConfirmShell>
        <InvalidLinkCard />
      </ConfirmShell>
    );
  }

  const factors = await listFactors(ctx.user);

  return (
    <ConfirmShell>
      <UnlinkClient
        token={token}
        channelLabel={channelLabel(channel.provider)}
        hasPin={factors.pin}
        hasPasskey={factors.passkey}
        returnTo={returnTarget(ctx.user, asProvider(ctx.token.payload?.origin))}
      />
    </ConfirmShell>
  );
}
