/**
 * Passkey device label tests. Run with `pnpm test`.
 * Exits non-zero on any failure.
 */
import {
  deviceLabelFromUserAgent,
  sanitizeDeviceLabel,
} from "./device-label";

let passed = 0;
const failures: string[] = [];

function check(name: string, actual: unknown, expected: unknown) {
  if (actual === expected) passed++;
  else failures.push(`  ✗ ${name}: got ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`);
}

const WEBKIT = "AppleWebKit/537.36 (KHTML, like Gecko)";
const AGENTS: Array<[string, string]> = [
  [`Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) ${WEBKIT} Version/18.0 Mobile/15E148 Safari/604.1`, "Safari on iPhone"],
  [`Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) ${WEBKIT} CriOS/130.0 Mobile/15E148 Safari/604.1`, "Chrome on iPad"],
  [`Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) ${WEBKIT} Chrome/130.0 Safari/537.36`, "Chrome on macOS"],
  [`Mozilla/5.0 (Linux; Android 14) ${WEBKIT} SamsungBrowser/26.0 Chrome/130.0 Mobile Safari/537.36`, "Samsung Internet on Android"],
  [`Mozilla/5.0 (Windows NT 10.0; Win64; x64) ${WEBKIT} Chrome/130.0 Safari/537.36 Edg/130.0`, "Edge on Windows"],
  ["Mozilla/5.0 (X11; Linux x86_64; rv:131.0) Gecko/20100101 Firefox/131.0", "Firefox on Linux"],
  [`Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) ${WEBKIT} Chrome/130.0 Safari/537.36`, "Chrome on ChromeOS"],
];
for (const [agent, label] of AGENTS) {
  check(label, deviceLabelFromUserAgent(agent), label);
}

check("unknown agent is kept, sanitized", deviceLabelFromUserAgent("<b>Gadget</b>/1.0"), "Gadget /1.0");
check("empty agent has no label", deviceLabelFromUserAgent(""), null);
check("strips tags", sanitizeDeviceLabel('My <img src=x onerror="a()">phone'), "My phone");
check("strips unclosed angle brackets", sanitizeDeviceLabel("a <script b"), "a script b");
check("replaces control characters", sanitizeDeviceLabel("a\u0000b\r\nc\u2028d"), "a b c d");
check("removes bidi overrides", sanitizeDeviceLabel("ab\u202Ecd\u200Be"), "abcde");
check("caps length at 64", sanitizeDeviceLabel("x".repeat(100))?.length, 64);
check("does not split an emoji", sanitizeDeviceLabel("x".repeat(63) + "📱📱"), "x".repeat(63) + "📱");
check("markup only is null", sanitizeDeviceLabel(" <br> "), null);
check("non-strings are null", sanitizeDeviceLabel(undefined), null);

console.log(`device-label: ${passed}/${passed + failures.length} passed`);
if (failures.length) {
  console.error("\nFailures:\n" + failures.join("\n"));
  process.exit(1);
}
