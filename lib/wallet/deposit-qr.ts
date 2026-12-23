import QRCode from "qrcode";

/**
 * Builds the QR code for a deposit address as an SVG string, entirely in
 * process: no network request, no third-party image service. Used by the
 * /demo page so a judge can scan the CAP-0084 `W...` address from a mobile
 * wallet (#96).
 *
 * Dark modules on a white quiet zone regardless of the page theme: scanners
 * need dark-on-light, and #111827 on #ffffff is a 17.7:1 contrast ratio.
 */
export const QR_DARK = "#111827";
export const QR_LIGHT = "#ffffff";

export async function depositQrSvg(address: string): Promise<string> {
  const value = address.trim();
  if (!value) throw new Error("depositQrSvg: empty address");
  return QRCode.toString(value, {
    type: "svg",
    errorCorrectionLevel: "M",
    margin: 2,
    color: { dark: QR_DARK, light: QR_LIGHT },
  });
}
