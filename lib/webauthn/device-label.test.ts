import assert from "node:assert/strict";
import {
  MAX_DEVICE_LABEL_LENGTH,
  sanitizeDeviceLabel,
} from "./repository";

let passed = 0;
function check(name: string, fn: () => void) {
  fn();
  passed += 1;
  void name;
}

check("returns null for nullish, empty, or whitespace-only inputs", () => {
  assert.equal(sanitizeDeviceLabel(null), null);
  assert.equal(sanitizeDeviceLabel(undefined), null);
  assert.equal(sanitizeDeviceLabel(""), null);
  assert.equal(sanitizeDeviceLabel("   \t\n  "), null);
});

check("strips HTML tags and stray angle brackets", () => {
  assert.equal(
    sanitizeDeviceLabel("<script>alert(1)</script>Safari on iPhone"),
    "alert(1)Safari on iPhone",
  );
  assert.equal(sanitizeDeviceLabel("<b>Chrome</b> on <Mac>"), "Chrome on");
  assert.equal(sanitizeDeviceLabel("<>   </>"), null);
});

check("strips ASCII and Unicode control characters and collapses whitespace", () => {
  assert.equal(
    sanitizeDeviceLabel("  Chrome\u0000\u0007 on \r\n\t  Mac\u007f\u0090  "),
    "Chrome on Mac",
  );
});

check("truncates sanitized device labels to at most 64 characters", () => {
  const raw = "A".repeat(120);
  const out = sanitizeDeviceLabel(raw);
  assert.equal(out?.length, MAX_DEVICE_LABEL_LENGTH);
  assert.equal(out, "A".repeat(64));
});

check("preserves clean friendly browser/platform labels unchanged", () => {
  assert.equal(sanitizeDeviceLabel("Safari on iPhone 16 Pro"), "Safari on iPhone 16 Pro");
  assert.equal(sanitizeDeviceLabel("Chrome on Mac"), "Chrome on Mac");
});

console.log(`device-label: ${passed}/${passed} passed`);
