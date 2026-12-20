/**
 * Public site metadata and contact endpoints.
 *
 * Contact addresses default to the domain's real legal/privacy inboxes and can
 * be overridden per deployment via NEXT_PUBLIC_PRIVACY_EMAIL and
 * NEXT_PUBLIC_LEGAL_EMAIL — never @example.com placeholders.
 */
const DEFAULT_WHATSAPP_NUMBER = "2349043580863";
const DEFAULT_PRIVACY_EMAIL = "privacy@tella.cash";
const DEFAULT_LEGAL_EMAIL = "legal@tella.cash";

function resolvePublicEmail(raw: string | undefined, fallback: string): string {
  const cleaned = raw?.trim() ?? "";
  if (!cleaned || /@example\.com$/i.test(cleaned)) {
    return fallback;
  }
  return cleaned;
}

export function buildSiteConfig(env: Record<string, string | undefined> = process.env) {
  const telegramBotUsername = (env.NEXT_PUBLIC_TELEGRAM_BOT_USERNAME ?? "")
    .trim()
    .replace(/^@+/, "");

  const stellarNetwork: "PUBLIC" | "TESTNET" =
    env.NEXT_PUBLIC_STELLAR_NETWORK?.trim().toUpperCase() === "PUBLIC"
      ? "PUBLIC"
      : "TESTNET";

  const rawWhatsapp = env.NEXT_PUBLIC_WHATSAPP_NUMBER?.trim() || DEFAULT_WHATSAPP_NUMBER;
  const whatsappNumber = rawWhatsapp.replace(/^\++/, "") || DEFAULT_WHATSAPP_NUMBER;

  return {
    brandName: "tella",
    legalName: "TELLA CORE LTD",
    repoUrl: "https://github.com/tella-cash/S_tella_R",
    stellarNetwork,
    isMainnet: stellarNetwork === "PUBLIC",
    whatsappNumber,
    whatsappLink:
      `https://wa.me/${whatsappNumber}?text=` + encodeURIComponent("Hi tella"),
    telegramLink: telegramBotUsername
      ? `https://t.me/${telegramBotUsername}`
      : (null as string | null),

    privacyEmail: resolvePublicEmail(
      env.NEXT_PUBLIC_PRIVACY_EMAIL,
      DEFAULT_PRIVACY_EMAIL,
    ),
    legalEmail: resolvePublicEmail(
      env.NEXT_PUBLIC_LEGAL_EMAIL,
      DEFAULT_LEGAL_EMAIL,
    ),

    // Social links are omitted rather than pointed at dead URLs. Set these to
    // real profiles to render the footer icons.
    twitterUrl: null as string | null,
    facebookUrl: null as string | null,

    termsUrl: "/terms",
    privacyUrl: "/privacy",
    dataDeletionUrl: "/data-deletion",
  } as const;
}

export const SITE = buildSiteConfig(process.env);

export const NAV_LINKS = [
  { label: "Use Cases", href: "/#use-cases" },
  { label: "Features", href: "/#features" },
  { label: "Security", href: "/#security" },
  { label: "P30 Sandbox", href: "/demo" },
  { label: "FAQ", href: "/#faqs" },
] as const;
