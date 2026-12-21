/**
 * Passkey device labels: derived from the User-Agent at enrollment and editable
 * by the user afterwards. Both sources are untrusted, so everything stored goes
 * through sanitizeDeviceLabel.
 */

export const MAX_DEVICE_LABEL_LENGTH = 64;

/**
 * Plain single-line text of at most 64 characters, or null if nothing is left.
 * Removes HTML tags, stray angle brackets, and control or invisible format
 * characters (including bidirectional overrides, which can disguise a name).
 */
export function sanitizeDeviceLabel(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  const text = raw
    .replace(/<[^<>]*>/g, " ")
    .replace(/[<>]/g, " ")
    .replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, " ")
    .replace(/[\p{Cf}\p{Cs}]/gu, "")
    .replace(/\s+/g, " ")
    .trim();
  // Array.from counts code points, so truncation never splits a surrogate pair.
  return Array.from(text).slice(0, MAX_DEVICE_LABEL_LENGTH).join("").trim() || null;
}

// Order matters: most browsers also claim to be Chrome and Safari.
const BROWSERS: Array<[RegExp, string]> = [
  [/Edg(?:e|A|iOS)?\//, "Edge"],
  [/OPR\/|OPiOS\//, "Opera"],
  [/SamsungBrowser\//, "Samsung Internet"],
  [/Firefox\/|FxiOS\//, "Firefox"],
  [/Chrome\/|CriOS\//, "Chrome"],
  [/Version\/[\d.]+.*Safari\//, "Safari"],
];

// iOS and Android user agents also mention Mac OS and Linux.
const PLATFORMS: Array<[RegExp, string]> = [
  [/iPhone/, "iPhone"],
  [/iPad/, "iPad"],
  [/Android/, "Android"],
  [/CrOS/, "ChromeOS"],
  [/Windows/, "Windows"],
  [/Macintosh|Mac OS X/, "macOS"],
  [/Linux/, "Linux"],
];

/** A friendly "Browser on Platform" label, as far as the User-Agent allows. */
export function deviceLabelFromUserAgent(userAgent: string): string | null {
  const browser = BROWSERS.find(([pattern]) => pattern.test(userAgent))?.[1];
  const platform = PLATFORMS.find(([pattern]) => pattern.test(userAgent))?.[1];
  if (browser && platform) return `${browser} on ${platform}`;
  return browser ?? platform ?? sanitizeDeviceLabel(userAgent);
}
