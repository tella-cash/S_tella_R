import assert from "node:assert/strict";
import { isStellarAddress, normalizePhone } from "./phone";

// 1. Nigerian formats (+234, 00234, local 080/070/090)
assert.equal(normalizePhone("+2348012345678"), "+2348012345678");
assert.equal(normalizePhone("+234 801-234-5678"), "+2348012345678");
assert.equal(normalizePhone("002348012345678"), "+2348012345678");
assert.equal(normalizePhone("0801 234 5678"), "+2348012345678");
assert.equal(normalizePhone("0903-111-2222"), "+2349031112222");

// 2. US, UK, Kenyan E.164 formats with punctuation
assert.equal(normalizePhone("+1 (415) 555-2671"), "+14155552671");
assert.equal(normalizePhone("+44 7911 123456"), "+447911123456");
assert.equal(normalizePhone("+254 712 345 678"), "+254712345678");
assert.equal(normalizePhone("0044 7911 123456"), "+447911123456");

// 3. Invalid inputs rejected
assert.equal(normalizePhone(""), null);
assert.equal(normalizePhone("   "), null);
assert.equal(normalizePhone("+123"), null);
assert.equal(normalizePhone("+1234567890123456"), null);
assert.equal(normalizePhone("not-a-phone"), null);
assert.equal(normalizePhone("1234567890"), null);

// 4. Stellar address validation (accepts G..., rejects C... and invalid)
assert.equal(
  isStellarAddress("GDRXE2BQUC3AZNPVFSCEZ76NJ3WWL25FYFK6RGZGIEKWE4SOOHSUJUJ6"),
  true,
);
assert.equal(
  isStellarAddress("CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75"),
  false,
);
assert.equal(isStellarAddress("not-a-key"), false);

console.log("[test] lib/utils/phone.test.ts passed");
