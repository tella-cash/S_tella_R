/**
 * Unit tests for on-chain freeze/unfreeze mirroring and RPC-degraded reconciliation alerts.
 * Run with `pnpm test` or `npx tsx lib/users/freeze.test.ts`.
 */

import {
  mirrorAccountFreezeOnChain,
  mirrorAccountUnfreezeOnChain,
} from "./freeze";
import type { tellaUser } from "@/lib/supabase/types";

const SAMPLE_WALLET =
  "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN";
const SAMPLE_CIPHERTEXT = "v1:encrypted-secret-fixture";

const noopLogger = {
  log: () => {},
  error: () => {},
};

function makeUser(overrides: Partial<tellaUser> = {}): tellaUser {
  return {
    id: "user-123",
    wallet_address: SAMPLE_WALLET,
    stellar_secret_ciphertext: SAMPLE_CIPHERTEXT,
    ...overrides,
  } as tellaUser;
}

type AsyncCheck = [string, () => Promise<boolean>];

const CHECKS: AsyncCheck[] = [
  [
    "mirrorAccountFreezeOnChain skips when policy contract execution is disabled",
    async () => {
      let called = false;
      const res = await mirrorAccountFreezeOnChain({
        userId: "user-123",
        source: "whatsapp",
        deps: {
          isEnabled: () => false,
          findUserById: async () => {
            called = true;
            return makeUser();
          },
          logger: noopLogger,
        },
      });
      return !called && !res.attempted && !res.mirrored && res.skippedReason === "disabled";
    },
  ],
  [
    "mirrorAccountFreezeOnChain skips when user has no wallet address",
    async () => {
      const res = await mirrorAccountFreezeOnChain({
        userId: "user-123",
        source: "panic_code",
        deps: {
          isEnabled: () => true,
          findUserById: async () => makeUser({ wallet_address: null }),
          logger: noopLogger,
        },
      });
      return !res.attempted && !res.mirrored && res.skippedReason === "missing_wallet";
    },
  ],
  [
    "mirrorAccountFreezeOnChain forwards exact freeze(owner, caller, ciphertext) arguments",
    async () => {
      const captured: Array<{
        ownerAddress: string;
        callerAddress: string;
        callerSecretCiphertext: string;
      }> = [];
      const res = await mirrorAccountFreezeOnChain({
        userId: "user-123",
        source: "panic_code",
        deps: {
          isEnabled: () => true,
          findUserById: async () => makeUser(),
          invokePolicyFreeze: async (args) => {
            captured.push(args);
            return { txHash: "tx_freeze_abc", outcome: null };
          },
          logger: noopLogger,
        },
      });
      const call = captured[0];
      return (
        res.attempted &&
        res.mirrored &&
        res.txHash === "tx_freeze_abc" &&
        captured.length === 1 &&
        call.ownerAddress === SAMPLE_WALLET &&
        call.callerAddress === SAMPLE_WALLET &&
        call.callerSecretCiphertext === SAMPLE_CIPHERTEXT
      );
    },
  ],
  [
    "mirrorAccountFreezeOnChain never throws when RPC is degraded and emits structured reconciliation alert",
    async () => {
      const alerts: Array<{
        kind: string;
        message: string;
        context?: Record<string, unknown>;
        force?: boolean;
      }> = [];
      const res = await mirrorAccountFreezeOnChain({
        userId: "user-123",
        source: "telegram",
        deps: {
          isEnabled: () => true,
          findUserById: async () => makeUser(),
          invokePolicyFreeze: async () => {
            throw new Error("RPC 503 Service Unavailable");
          },
          raiseAlert: (alert) => {
            alerts.push(alert);
          },
          logger: noopLogger,
        },
      });
      const alert = alerts[0];
      return (
        res.attempted &&
        !res.mirrored &&
        res.error === "RPC 503 Service Unavailable" &&
        alerts.length === 1 &&
        alert.kind === "account_frozen" &&
        alert.force === true &&
        alert.context?.action === "freeze" &&
        alert.context?.reconciliationRequired === true &&
        alert.context?.userId === "user-123" &&
        alert.context?.walletAddress === SAMPLE_WALLET &&
        alert.context?.source === "telegram" &&
        alert.context?.error === "RPC 503 Service Unavailable"
      );
    },
  ],
  [
    "mirrorAccountUnfreezeOnChain forwards exact unfreeze(owner, ciphertext) arguments",
    async () => {
      const captured: Array<{ ownerAddress: string; secretCiphertext: string }> = [];
      const res = await mirrorAccountUnfreezeOnChain({
        userId: "user-123",
        source: "operator",
        deps: {
          isEnabled: () => true,
          findUserById: async () => makeUser(),
          invokePolicyUnfreeze: async (args) => {
            captured.push(args);
            return { txHash: "tx_unfreeze_xyz", outcome: null };
          },
          logger: noopLogger,
        },
      });
      const call = captured[0];
      return (
        res.attempted &&
        res.mirrored &&
        res.txHash === "tx_unfreeze_xyz" &&
        captured.length === 1 &&
        call.ownerAddress === SAMPLE_WALLET &&
        call.secretCiphertext === SAMPLE_CIPHERTEXT
      );
    },
  ],
  [
    "mirrorAccountUnfreezeOnChain never throws when RPC is degraded and emits structured reconciliation alert",
    async () => {
      const alerts: Array<{
        kind: string;
        message: string;
        context?: Record<string, unknown>;
        force?: boolean;
      }> = [];
      const res = await mirrorAccountUnfreezeOnChain({
        userId: "user-123",
        source: "operator",
        deps: {
          isEnabled: () => true,
          findUserById: async () => makeUser(),
          invokePolicyUnfreeze: async () => {
            throw new Error("RPC timeout after 30s");
          },
          raiseAlert: (alert) => {
            alerts.push(alert);
          },
          logger: noopLogger,
        },
      });
      const alert = alerts[0];
      return (
        res.attempted &&
        !res.mirrored &&
        res.error === "RPC timeout after 30s" &&
        alerts.length === 1 &&
        alert.kind === "account_unfrozen" &&
        alert.force === true &&
        alert.context?.action === "unfreeze" &&
        alert.context?.reconciliationRequired === true &&
        alert.context?.userId === "user-123" &&
        alert.context?.walletAddress === SAMPLE_WALLET &&
        alert.context?.source === "operator" &&
        alert.context?.error === "RPC timeout after 30s"
      );
    },
  ],
];

async function run() {
  let passed = 0;
  const failures: string[] = [];

  for (const [name, fn] of CHECKS) {
    try {
      const ok = await fn();
      if (ok) passed++;
      else failures.push(`  ✗ ${name}`);
    } catch (err) {
      failures.push(`  ✗ ${name} threw: ${(err as Error).message}`);
    }
  }

  console.log(`freeze-mirror: ${passed}/${CHECKS.length} passed`);
  if (failures.length) {
    console.error("\nFailures:\n" + failures.join("\n"));
    process.exit(1);
  }
}

run();
