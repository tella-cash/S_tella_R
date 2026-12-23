import { StrKey } from "@stellar/stellar-sdk";
import { NextResponse } from "next/server";
import {
  isMainnet,
  networkPassphrase,
  usdcAsset,
} from "@/lib/wallet/network";
import { getPolicyContractId } from "@/lib/wallet/policy-contract";
import { SITE } from "@/lib/data/site";

export const dynamic = "force-dynamic";

/**
 * SEP-1 `[[CURRENCIES]]` entry for the USDC asset this deployment actually
 * transacts in. The issuer comes from `STELLAR_USDC_ISSUER`, never from a
 * built-in default: if it is missing or malformed the block is left out, since
 * publishing a guessed issuer would tell wallets to trust the wrong asset.
 */
function usdcCurrencyLines(): string[] {
  let asset: { code: string; issuer: string };
  try {
    asset = usdcAsset();
  } catch (err) {
    console.error("[stellar-toml] omitting CURRENCIES", {
      message: err instanceof Error ? err.message : String(err),
    });
    return [];
  }
  if (!StrKey.isValidEd25519PublicKey(asset.issuer)) {
    console.error(
      "[stellar-toml] omitting CURRENCIES: STELLAR_USDC_ISSUER is not a G... account",
    );
    return [];
  }

  return [
    "",
    "[[CURRENCIES]]",
    `code="${asset.code}"`,
    `issuer="${asset.issuer}"`,
    `status="${isMainnet() ? "live" : "test"}"`,
    "display_decimals=2",
    `name="USD Coin"`,
    `desc="USDC issued by Circle"`,
    "is_asset_anchored=true",
    `anchor_asset_type="fiat"`,
    `anchor_asset="USD"`,
  ];
}

/**
 * Dynamic SEP-0001 Stellar Info File served at `/.well-known/stellar.toml`
 * (via rewrite in `next.config.ts`). Automatically reflects the active
 * `STELLAR_NETWORK` passphrase (`TESTNET` or `PUBLIC`), `APP_BASE_URL`, and
 * deployed `tella-policy` contract ID, with required SEP-1 CORS headers.
 */
export async function GET() {
  const passphrase = networkPassphrase();
  const orgUrl = (
    process.env.APP_BASE_URL?.trim() || "https://s-tella-r.vercel.app"
  ).replace(/\/$/, "");
  const contractId = getPolicyContractId();

  const lines = [
    "# SEP-0001 Stellar Info File for Tella Stellar",
    `VERSION="2.0.0"`,
    "",
    `NETWORK_PASSPHRASE="${passphrase}"`,
    "",
    "[DOCUMENTATION]",
    `ORG_NAME="${SITE.legalName}"`,
    `ORG_DBA="Tella Stellar"`,
    `ORG_URL="${orgUrl}"`,
    `ORG_DESCRIPTION="WhatsApp and Telegram USDC wallet on Stellar with PIN/WebAuthn confirmation, Protocol 27 on-chain spend policies, 24h large-send timelocks, and panic-freeze protection."`,
    `ORG_OFFICIAL_EMAIL="${SITE.privacyEmail}"`,
    `ORG_SUPPORT_EMAIL="${SITE.legalEmail}"`,
    `ORG_GITHUB="tella-cash"`,
    "",
    "[[PRINCIPALS]]",
    `name="Tella Stellar Maintainers"`,
    `github="tella-cash"`,
    ...usdcCurrencyLines(),
  ];

  if (contractId) {
    lines.push(
      "",
      "# Deployed TellaPolicyContract (Protocol 27, wasm32v1-none)",
      `# Contract ID: ${contractId}`,
    );
  }

  return new NextResponse(`${lines.join("\n")}\n`, {
    status: 200,
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Access-Control-Allow-Origin": "*",
      "Cache-Control": "public, max-age=300",
    },
  });
}
