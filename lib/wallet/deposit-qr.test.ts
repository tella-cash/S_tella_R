/**
 * Deposit QR tests (#96). Runner-free — run with `pnpm test`.
 * Exits non-zero on any failure.
 */

import QRCode from "qrcode";
import { QR_DARK, QR_LIGHT, depositQrSvg } from "./deposit-qr";

const W_ADDRESS = "WAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";

type Check = [string, () => Promise<boolean>];

const CHECKS: Check[] = [
  ["renders an inline SVG document", async () => {
    const svg = await depositQrSvg(W_ADDRESS);
    return svg.trimStart().startsWith("<svg") && svg.trimEnd().endsWith("</svg>");
  }],
  ["references nothing outside itself: no URLs, images or scripts", async () => {
    const svg = await depositQrSvg(W_ADDRESS);
    return !/https?:\/\/(?!www\.w3\.org\/2000\/svg)/.test(svg) && !/<image|<script|href=/i.test(svg);
  }],
  ["uses dark modules on a white background", async () => {
    const svg = await depositQrSvg(W_ADDRESS);
    return svg.toLowerCase().includes(QR_DARK) && svg.toLowerCase().includes(QR_LIGHT);
  }],
  ["encodes exactly the trimmed address", async () => {
    const qr = QRCode.create(W_ADDRESS, { errorCorrectionLevel: "M" });
    const encoded = qr.segments.map((s: { data: Uint8Array | string }) =>
      typeof s.data === "string" ? s.data : Buffer.from(s.data).toString("utf8"),
    ).join("");
    const padded = await depositQrSvg(`  ${W_ADDRESS}  `);
    return encoded === W_ADDRESS && padded === (await depositQrSvg(W_ADDRESS));
  }],
  ["refuses an empty address", async () => {
    try {
      await depositQrSvg("   ");
      return false;
    } catch {
      return true;
    }
  }],
];

(async () => {
  let passed = 0;
  const failures: string[] = [];
  for (const [name, check] of CHECKS) {
    try {
      if (await check()) passed++;
      else failures.push(`  ✗ ${name}`);
    } catch (err) {
      failures.push(`  ✗ ${name} threw: ${(err as Error).message}`);
    }
  }
  console.log(`deposit-qr: ${passed}/${CHECKS.length} passed`);
  if (failures.length) {
    console.error("\nFailures:\n" + failures.join("\n"));
    process.exit(1);
  }
})();
