/** Receipt link and share fallback tests. Run with `pnpm test`. */
import { receiptPath, shareReceipt } from "./receipt-share";

let passed = 0;
const failures: string[] = [];

function check(name: string, actual: unknown, expected: unknown) {
  if (actual === expected) passed++;
  else failures.push(`  ✗ ${name}: got ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`);
}

const HASH = "ab".repeat(32);
const ok = async () => {};
const failing = (name: string) => async () => {
  throw Object.assign(new Error(name), { name });
};

async function main() {
  check("builds the receipt path", receiptPath(HASH), `/receipt/${HASH}`);
  check("rejects a short reference", receiptPath("abcd1234"), null);
  check("rejects a path injection", receiptPath("../admin"), null);

  check("uses the share sheet", await shareReceipt("u", { share: ok }), "shared");
  check(
    "a dismissed sheet copies nothing",
    await shareReceipt("u", { share: failing("AbortError"), clipboard: { writeText: ok } }),
    "dismissed",
  );
  check(
    "a broken share sheet falls back to the clipboard",
    await shareReceipt("u", { share: failing("NotAllowedError"), clipboard: { writeText: ok } }),
    "copied",
  );
  check(
    "a refused clipboard is reported",
    await shareReceipt("u", { clipboard: { writeText: failing("NotAllowedError") } }),
    "unavailable",
  );
  check("neither API is reported", await shareReceipt("u", {}), "unavailable");

  console.log(`receipt-share: ${passed}/${passed + failures.length} passed`);
  if (failures.length) {
    console.error("\nFailures:\n" + failures.join("\n"));
    process.exit(1);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
