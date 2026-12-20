import assert from "node:assert/strict";
import { SITE, buildSiteConfig } from "./site";

let passed = 0;
function check(name: string, fn: () => void) {
  fn();
  passed += 1;
  void name;
}

check("formats Telegram link cleanly with and without leading @", () => {
  const withAt = buildSiteConfig({
    NEXT_PUBLIC_TELEGRAM_BOT_USERNAME: "  @TellaStellarBot ",
  });
  assert.equal(withAt.telegramLink, "https://t.me/TellaStellarBot");

  const withoutAt = buildSiteConfig({
    NEXT_PUBLIC_TELEGRAM_BOT_USERNAME: "TellaStellarBot",
  });
  assert.equal(withoutAt.telegramLink, "https://t.me/TellaStellarBot");

  const empty = buildSiteConfig({ NEXT_PUBLIC_TELEGRAM_BOT_USERNAME: "   " });
  assert.equal(empty.telegramLink, null);
});

check("formats WhatsApp link cleanly with and without leading +", () => {
  const withPlus = buildSiteConfig({
    NEXT_PUBLIC_WHATSAPP_NUMBER: " +2348012345678 ",
  });
  assert.equal(withPlus.whatsappNumber, "2348012345678");
  assert.equal(
    withPlus.whatsappLink,
    "https://wa.me/2348012345678?text=Hi%20tella",
  );

  const withoutPlus = buildSiteConfig({
    NEXT_PUBLIC_WHATSAPP_NUMBER: "2348012345678",
  });
  assert.equal(withoutPlus.whatsappNumber, "2348012345678");
  assert.equal(
    withoutPlus.whatsappLink,
    "https://wa.me/2348012345678?text=Hi%20tella",
  );
});

check("isMainnet defaults safely to false on unset or invalid env values", () => {
  for (const val of [undefined, "", "TESTNET", "testnet", "mainnet", "staging", "invalid"]) {
    const cfg = buildSiteConfig({ NEXT_PUBLIC_STELLAR_NETWORK: val });
    assert.equal(cfg.stellarNetwork, "TESTNET");
    assert.equal(cfg.isMainnet, false);
  }

  for (const val of ["PUBLIC", "public", "  Public  "]) {
    const cfg = buildSiteConfig({ NEXT_PUBLIC_STELLAR_NETWORK: val });
    assert.equal(cfg.stellarNetwork, "PUBLIC");
    assert.equal(cfg.isMainnet, true);
  }
});

check("never emits placeholder @example.com emails", () => {
  const defaults = buildSiteConfig({});
  assert.equal(defaults.privacyEmail, "privacy@tella.cash");
  assert.equal(defaults.legalEmail, "legal@tella.cash");
  assert.equal(defaults.privacyEmail.endsWith("@example.com"), false);
  assert.equal(defaults.legalEmail.endsWith("@example.com"), false);

  const placeholders = buildSiteConfig({
    NEXT_PUBLIC_PRIVACY_EMAIL: "privacy@example.com",
    NEXT_PUBLIC_LEGAL_EMAIL: "LEGAL@EXAMPLE.COM",
  });
  assert.equal(placeholders.privacyEmail, "privacy@tella.cash");
  assert.equal(placeholders.legalEmail, "legal@tella.cash");

  assert.equal(SITE.privacyEmail.endsWith("@example.com"), false);
  assert.equal(SITE.legalEmail.endsWith("@example.com"), false);
});

console.log(`site: ${passed}/${passed} passed`);
