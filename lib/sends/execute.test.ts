/**
 * Tests for the pure parts of the send path and performTransfer routing.
 * Runner-free — run with `pnpm test`. Exits non-zero on any failure.
 */

import {
  isAmbiguousFailure,
  formatSendResultForChat,
  sendFailureStatus,
  performTransfer,
} from "./execute";
import { PolicyContractRejectedError } from "@/lib/wallet/policy-contract";
import { TransactionFailedError } from "@stellar/stellar-sdk";
import type { SendPayload } from "@/lib/supabase/types";

/** A TransactionFailedError, without needing a real Horizon response object. */
function transactionFailed(resultCode: string): TransactionFailedError {
  const err = new TransactionFailedError("Transaction Failed", {
    status: 400,
    data: { extras: { result_codes: { transaction: resultCode }, envelope_xdr: "", result_xdr: "" } },
  });
  return err;
}

let passed = 0;
const failures: string[] = [];

function check(name: string, actual: unknown, expected: unknown) {
  if (JSON.stringify(actual) === JSON.stringify(expected)) {
    passed++;
  } else {
    failures.push(
      `  ✗ ${name}\n      got:      ${JSON.stringify(actual)}\n      expected: ${JSON.stringify(expected)}`,
    );
  }
}

/* ---------- isAmbiguousFailure ---------- */

check(
  "op_underfunded is a definite rejection",
  isAmbiguousFailure(transactionFailed("tx_failed")),
  false,
);
check(
  "tx_bad_seq is a definite rejection",
  isAmbiguousFailure(transactionFailed("tx_bad_seq")),
  false,
);
check(
  "tx_insufficient_fee is a definite rejection",
  isAmbiguousFailure(transactionFailed("tx_insufficient_fee")),
  false,
);
check(
  "PolicyContractRejectedError is a definite rejection",
  isAmbiguousFailure(new PolicyContractRejectedError("ExceedsDailyLimit", "txhash-1")),
  false,
);

check("a generic Horizon 5xx is ambiguous", isAmbiguousFailure({ response: { status: 500 } }), true);
check("a rate limit is ambiguous", isAmbiguousFailure({ response: { status: 429 } }), true);
check("timeout with no response is ambiguous", isAmbiguousFailure(new Error("ETIMEDOUT")), true);
check("null error is ambiguous", isAmbiguousFailure(null), true);
check("undefined error is ambiguous", isAmbiguousFailure(undefined), true);
check("string error is ambiguous", isAmbiguousFailure("socket hang up"), true);

/* ---------- formatSendResultForChat ---------- */

const unchanged = "Your balance is unchanged";

check(
  "a definite failure may say the balance is unchanged",
  formatSendResultForChat({ ok: false, reason: "transfer_failed" }).includes(unchanged),
  true,
);
check(
  "an ambiguous failure must NOT say the balance is unchanged",
  formatSendResultForChat({ ok: false, reason: "transfer_unknown" }).includes(unchanged),
  false,
);
check(
  "an ambiguous failure tells the user to check their balance",
  formatSendResultForChat({ ok: false, reason: "transfer_unknown" })
    .toLowerCase()
    .includes("balance"),
  true,
);
check(
  "a duplicate confirm says it did not send twice",
  formatSendResultForChat({ ok: false, reason: "already_used" }).includes("twice"),
  true,
);
check(
  "an over-cap send explains the cap",
  formatSendResultForChat({
    ok: false,
    reason: "limit",
    failure: { kind: "over_per_tx", cap: 100, requested: 250 },
  }).includes("100"),
  true,
);
check(
  "insufficient balance reports what is actually available",
  formatSendResultForChat({
    ok: false,
    reason: "limit",
    failure: { kind: "insufficient", available: 3.5, requested: 10 },
  }).includes("3.5"),
  true,
);
check(
  "a failed balance check does not claim the balance is unchanged",
  formatSendResultForChat({
    ok: false,
    reason: "limit",
    failure: { kind: "check_failed" },
  }).includes(unchanged),
  false,
);

/* ---------- sendFailureStatus ---------- */

check("limit breaches are 422, not 502", sendFailureStatus("limit"), 422);
check("a reused link is 409", sendFailureStatus("already_used"), 409);
check("an inactive wallet is 409", sendFailureStatus("wallet_inactive"), 409);
check("a definite transfer failure is 502", sendFailureStatus("transfer_failed"), 502);
check("an ambiguous transfer failure is 502", sendFailureStatus("transfer_unknown"), 502);

/* ---------- performTransfer: policy contract vs classic fallback ---------- */

const SAMPLE_PAYLOAD: SendPayload = {
  amount: "25.00",
  amountNgn: "40000",
  token: "USDC",
  recipientName: "Ada",
  recipientAddress: "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN",
  recipientUserId: null,
  recipientWhatsappNumber: null,
};

const BASE_ARGS = {
  userId: "user-1",
  sendId: "send-1",
  fromAddress: "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5",
  secretCiphertext: "ciphertext",
  transactionRowId: "tx-row-1",
  payload: SAMPLE_PAYLOAD,
};

async function runTransferTests() {
  const origFlag = process.env.STELLAR_USE_POLICY_CONTRACT;
  delete process.env.STELLAR_USE_POLICY_CONTRACT;

  try {
    // 1. Contract-enabled mode (immediate execution)
    {
      let policyCalled = 0;
      let classicCalled = 0;
      let completed: { txHash: string; operationId: string } | null = null;

      const res = await performTransfer(BASE_ARGS, {
        getPolicyContractId: () => "CCLQQY5T4EL4X63EBIYVU72Q4XW2WDNZGCVIUQW6PKPSNHDMU6YLGW4L",
        invokePolicySendOrHold: async () => {
          policyCalled++;
          return {
            txHash: "policy-tx-hash-1",
            outcome: ["Executed"],
            parsedOutcome: { kind: "executed" },
            holdId: null,
          };
        },
        buildSignedPayment: async () => {
          classicCalled++;
          return "XDR";
        },
        completeStellarSend: async (_rowId, data) => {
          completed = data;
        },
      });

      check("contract-enabled mode calls invokePolicySendOrHold", policyCalled, 1);
      check("contract-enabled mode skips classic payment", classicCalled, 0);
      check("contract-enabled mode returns policy_contract route", res, {
        ok: true,
        transactionId: "policy-tx-hash-1",
        holdId: null,
        route: "policy_contract",
      });
      check("contract-enabled mode records txHash", completed, {
        txHash: "policy-tx-hash-1",
        operationId: "policy-tx-hash-1",
      });
    }

    // 2. Contract-enabled mode (on-chain hold returning hold_id)
    {
      let completed: { txHash: string; operationId: string } | null = null;

      const res = await performTransfer(BASE_ARGS, {
        getPolicyContractId: () => "CCLQQY5T4EL4X63EBIYVU72Q4XW2WDNZGCVIUQW6PKPSNHDMU6YLGW4L",
        invokePolicySendOrHold: async () => ({
          txHash: "policy-hold-tx-2",
          outcome: ["Held", BigInt(99)],
          parsedOutcome: { kind: "held", holdId: "99" },
          holdId: "99",
        }),
        completeStellarSend: async (_rowId, data) => {
          completed = data;
        },
      });

      check("contract-enabled hold returns holdId and txHash", res, {
        ok: true,
        transactionId: "policy-hold-tx-2",
        holdId: "99",
        route: "policy_contract",
      });
      check("contract-enabled hold records hold_id in operationId", completed, {
        txHash: "policy-hold-tx-2",
        operationId: "policy-hold:99:policy-hold-tx-2",
      });
    }

    // 3. Classic fallback when getPolicyContractId() returns null
    {
      let policyCalled = 0;
      let attachedXdr = "";
      let completed: { txHash: string; operationId: string } | null = null;

      const res = await performTransfer(BASE_ARGS, {
        getPolicyContractId: () => null,
        invokePolicySendOrHold: async () => {
          policyCalled++;
          throw new Error("should not be called");
        },
        buildSignedPayment: async () => "SIGNED_XDR_ENVELOPE",
        attachStellarTxXdr: async (_rowId, xdr) => {
          attachedXdr = xdr;
        },
        submitSignedPayment: async () => ({
          txHash: "classic-tx-hash-3",
          operationId: "classic-op-3",
        }),
        completeStellarSend: async (_rowId, data) => {
          completed = data;
        },
      });

      check("classic fallback does not invoke policy contract", policyCalled, 0);
      check("classic fallback persists XDR before submission", attachedXdr, "SIGNED_XDR_ENVELOPE");
      check("classic fallback returns classic route", res, {
        ok: true,
        transactionId: "classic-tx-hash-3",
        holdId: null,
        route: "classic",
      });
      check("classic fallback records Horizon txHash and operationId", completed, {
        txHash: "classic-tx-hash-3",
        operationId: "classic-op-3",
      });
    }

    // 4. Definite policy contract rejection -> reason: failed, no transfer_unknown alert
    {
      let alerts = 0;
      const res = await performTransfer(BASE_ARGS, {
        getPolicyContractId: () => "CCLQQY5T4EL4X63EBIYVU72Q4XW2WDNZGCVIUQW6PKPSNHDMU6YLGW4L",
        invokePolicySendOrHold: async () => {
          throw new PolicyContractRejectedError("AccountFrozen", "failed-tx-4");
        },
        raiseAlert: () => {
          alerts++;
        },
      });

      check("definite policy rejection classifies as failed", res, {
        ok: false,
        reason: "failed",
      });
      check("definite policy rejection does not raise transfer_unknown alert", alerts, 0);
    }

    // 5. Ambiguous RPC timeout -> reason: unknown, raises transfer_unknown alert
    {
      let alerts = 0;
      const res = await performTransfer(BASE_ARGS, {
        getPolicyContractId: () => "CCLQQY5T4EL4X63EBIYVU72Q4XW2WDNZGCVIUQW6PKPSNHDMU6YLGW4L",
        invokePolicySendOrHold: async () => {
          throw new Error("ETIMEDOUT");
        },
        raiseAlert: () => {
          alerts++;
        },
      });

      check("ambiguous RPC timeout classifies as unknown", res, {
        ok: false,
        reason: "unknown",
      });
      check("ambiguous RPC timeout raises transfer_unknown alert", alerts, 1);
    }
  } finally {
    if (origFlag === undefined) delete process.env.STELLAR_USE_POLICY_CONTRACT;
    else process.env.STELLAR_USE_POLICY_CONTRACT = origFlag;
  }
}

runTransferTests().then(() => {
  const total = passed + failures.length;
  console.log(`execute: ${passed}/${total} passed`);
  if (failures.length) {
    console.error("\nFailures:\n" + failures.join("\n"));
    process.exit(1);
  }
});
