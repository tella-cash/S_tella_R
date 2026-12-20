import assert from "node:assert/strict";
import type { tellaUser } from "@/lib/supabase/types";
import { gateSpend, gateWalletReady, isFrozen } from "./wallet-gate";

const SAMPLE_ADDRESS =
  "GC4KBZJUQDIYHXU6X3TR5FURGOVZY67JWVH77A2SF3L5EEJ2GE3RQHOS";

function makeUser(overrides: Partial<tellaUser> = {}): tellaUser {
  return {
    id: "user-test-1",
    whatsapp_number: "+2348012345678",
    whatsapp_channel: "meta",
    profile_name: "Ada",
    onboarding_step: "completed",
    circle_wallet_id: null,
    wallet_address: SAMPLE_ADDRESS,
    wallet_status: "active",
    stellar_secret_ciphertext: "enc:v1:stub",
    pin_hash: null,
    pin_salt: null,
    pin_set_at: null,
    frozen_at: null,
    frozen_reason: null,
    frozen_source: null,
    panic_code_hash: null,
    created_at: "2026-12-01T00:00:00Z",
    updated_at: "2026-12-01T00:00:00Z",
    ...overrides,
  };
}

let passed = 0;
function check(name: string, fn: () => void) {
  fn();
  passed += 1;
  void name;
}

check("active, unfrozen wallet passes both gateSpend and gateWalletReady", () => {
  const user = makeUser();
  assert.equal(isFrozen(user), false);
  assert.deepEqual(gateSpend(user), { ok: true, address: SAMPLE_ADDRESS });
  assert.deepEqual(gateWalletReady(user), { ok: true, address: SAMPLE_ADDRESS });
});

check("pending wallet activation blocks both spend and read with provisioning reason", () => {
  const user = makeUser({ wallet_status: "pending", wallet_address: null });
  assert.deepEqual(gateSpend(user), { ok: false, reason: "provisioning" });
  assert.deepEqual(gateWalletReady(user), { ok: false, reason: "provisioning" });
});

check("unprovisioned, failed, or address-less wallets fail with not_provisioned", () => {
  for (const overrides of [
    { wallet_status: "none" as const, wallet_address: null },
    { wallet_status: "failed" as const, wallet_address: null },
    { wallet_status: "active" as const, wallet_address: null },
    { wallet_status: "active" as const, wallet_address: "" },
  ]) {
    const user = makeUser(overrides);
    assert.deepEqual(gateSpend(user), { ok: false, reason: "not_provisioned" });
    assert.deepEqual(gateWalletReady(user), { ok: false, reason: "not_provisioned" });
  }
});

check("frozen active wallet blocks gateSpend while keeping gateWalletReady open for reads/receives", () => {
  const user = makeUser({
    frozen_at: "2026-12-20T00:00:00Z",
    frozen_reason: "Lost phone",
    frozen_source: "telegram",
  });
  assert.equal(isFrozen(user), true);
  assert.deepEqual(gateSpend(user), { ok: false, reason: "frozen" });
  assert.deepEqual(gateWalletReady(user), { ok: true, address: SAMPLE_ADDRESS });
});

check("frozen takes precedence over pending/unprovisioned on gateSpend", () => {
  const pendingFrozen = makeUser({
    wallet_status: "pending",
    wallet_address: null,
    frozen_at: "2026-12-20T00:00:00Z",
  });
  assert.deepEqual(gateSpend(pendingFrozen), { ok: false, reason: "frozen" });
  assert.deepEqual(gateWalletReady(pendingFrozen), {
    ok: false,
    reason: "provisioning",
  });
});

console.log(`wallet-gate: ${passed}/${passed} passed`);
