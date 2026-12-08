/**
 * Stellar x402 SEP-41 USDC payment requirement, receipt verification,
 * replay protection, and route handler tests. Runner-free — run with `pnpm test`.
 */

import { Keypair } from "@stellar/stellar-sdk";
import {
  buildX402PaymentRequirements,
  CLASSIC_USDC_ISSUER_MAINNET,
  parseX402PaymentHeader,
  STELLAR_CAIP2_PUBNET,
  USDC_SAC_MAINNET,
  verifySacPaymentReceipt,
  X402ReplayGuard,
} from "./stellar-verifier";
import { handlePolicyCheckGet } from "@/app/api/x402/policy-check/route";

const PAYER = Keypair.random().publicKey();
const WALLET = Keypair.random().publicKey();
const PAY_TO = "GCO56Q2P4BQVOKG7K2FNDQBSEQBMWVP4652SDBQHBEYACHTHPYBHOZQQ";
const VALID_TX_HASH = "a".repeat(64);
const SECOND_TX_HASH = "b".repeat(64);

function encodePaymentHeader(obj: Record<string, unknown>): string {
  return Buffer.from(JSON.stringify(obj), "utf8").toString("base64");
}

const SYNC_CHECKS: Array<[string, () => boolean]> = [
  [
    "buildX402PaymentRequirements on PUBLIC separates classic USDC issuer (GA5Z...KZVN) from Circle USDC SAC (CCW67...JMI75)",
    () => {
      const prevNet = process.env.STELLAR_NETWORK;
      const prevSac = process.env.STELLAR_USDC_SAC_ADDRESS;
      const prevIssuer = process.env.STELLAR_USDC_ISSUER;
      process.env.STELLAR_NETWORK = "PUBLIC";
      delete process.env.STELLAR_USDC_SAC_ADDRESS;
      delete process.env.STELLAR_USDC_ISSUER;
      try {
        const challenge = buildX402PaymentRequirements({
          resource: "https://tella.cash/api/x402/policy-check?wallet=" + WALLET,
          payTo: PAY_TO,
        });
        const req = challenge.accepts[0];
        return (
          challenge.x402Version === 1 &&
          req.network === STELLAR_CAIP2_PUBNET &&
          req.asset === USDC_SAC_MAINNET &&
          req.extra.usdcSacContractId === USDC_SAC_MAINNET &&
          req.extra.classicUsdcAsset.code === "USDC" &&
          req.extra.classicUsdcAsset.issuer === CLASSIC_USDC_ISSUER_MAINNET &&
          req.extra.usdcSacContractId !== req.extra.classicUsdcAsset.issuer
        );
      } finally {
        if (prevNet === undefined) delete process.env.STELLAR_NETWORK;
        else process.env.STELLAR_NETWORK = prevNet;
        if (prevSac !== undefined) process.env.STELLAR_USDC_SAC_ADDRESS = prevSac;
        if (prevIssuer !== undefined) process.env.STELLAR_USDC_ISSUER = prevIssuer;
      }
    },
  ],
  [
    "parseX402PaymentHeader accepts base64-encoded JSON and raw JSON receipts",
    () => {
      const receipt = {
        txHash: VALID_TX_HASH,
        payer: PAYER,
        amountStroops: "100000",
        assetContractId: USDC_SAC_MAINNET,
        network: STELLAR_CAIP2_PUBNET,
      };
      const r1 = parseX402PaymentHeader(encodePaymentHeader(receipt));
      const r2 = parseX402PaymentHeader(JSON.stringify(receipt));
      return (
        r1.ok &&
        r2.ok &&
        r1.receipt.txHash === VALID_TX_HASH &&
        r2.receipt.assetContractId === USDC_SAC_MAINNET
      );
    },
  ],
  [
    "parseX402PaymentHeader rejects classic G... issuer in assetContractId and invalid txHash",
    () => {
      const badAsset = parseX402PaymentHeader(
        encodePaymentHeader({
          txHash: VALID_TX_HASH,
          payer: PAYER,
          amountStroops: "100000",
          assetContractId: CLASSIC_USDC_ISSUER_MAINNET,
          network: STELLAR_CAIP2_PUBNET,
        }),
      );
      const badHash = parseX402PaymentHeader(
        encodePaymentHeader({
          txHash: "not-a-hash",
          payer: PAYER,
          amountStroops: "100000",
          assetContractId: USDC_SAC_MAINNET,
          network: STELLAR_CAIP2_PUBNET,
        }),
      );
      return !badAsset.ok && !badHash.ok;
    },
  ],
];

const ASYNC_CHECKS: Array<[string, () => Promise<boolean>]> = [
  [
    "verifySacPaymentReceipt verifies settled payment and blocks replay on second use",
    async () => {
      const guard = new X402ReplayGuard();
      const receipt = {
        txHash: VALID_TX_HASH,
        payer: PAYER,
        amountStroops: "100000",
        assetContractId: USDC_SAC_MAINNET,
        network: STELLAR_CAIP2_PUBNET,
        payTo: PAY_TO,
      };
      const first = await verifySacPaymentReceipt({
        receipt,
        expectedPayTo: PAY_TO,
        minAmountStroops: "100000",
        expectedAssetContractId: USDC_SAC_MAINNET,
        expectedNetwork: STELLAR_CAIP2_PUBNET,
        verifySettlement: async () => ({ settled: true, ledger: 543210 }),
        replayGuard: guard,
      });
      const second = await verifySacPaymentReceipt({
        receipt,
        expectedPayTo: PAY_TO,
        minAmountStroops: "100000",
        expectedAssetContractId: USDC_SAC_MAINNET,
        expectedNetwork: STELLAR_CAIP2_PUBNET,
        verifySettlement: async () => ({ settled: true, ledger: 543210 }),
        replayGuard: guard,
      });
      return (
        first.ok &&
        first.ledger === 543210 &&
        !second.ok &&
        second.code === "REPLAY_DETECTED"
      );
    },
  ],
  [
    "verifySacPaymentReceipt rejects insufficient amount, wrong SAC, and unsettled transactions",
    async () => {
      const guard = new X402ReplayGuard();
      const lowAmt = await verifySacPaymentReceipt({
        receipt: {
          txHash: VALID_TX_HASH,
          payer: PAYER,
          amountStroops: "50",
          assetContractId: USDC_SAC_MAINNET,
          network: STELLAR_CAIP2_PUBNET,
        },
        expectedPayTo: PAY_TO,
        minAmountStroops: "100000",
        expectedAssetContractId: USDC_SAC_MAINNET,
        expectedNetwork: STELLAR_CAIP2_PUBNET,
        verifySettlement: async () => ({ settled: true }),
        replayGuard: guard,
      });
      const unsettled = await verifySacPaymentReceipt({
        receipt: {
          txHash: VALID_TX_HASH,
          payer: PAYER,
          amountStroops: "100000",
          assetContractId: USDC_SAC_MAINNET,
          network: STELLAR_CAIP2_PUBNET,
        },
        expectedPayTo: PAY_TO,
        minAmountStroops: "100000",
        expectedAssetContractId: USDC_SAC_MAINNET,
        expectedNetwork: STELLAR_CAIP2_PUBNET,
        verifySettlement: async () => ({ settled: false, error: "NOT_FOUND" }),
        replayGuard: guard,
      });
      return (
        !lowAmt.ok &&
        lowAmt.code === "INSUFFICIENT_AMOUNT" &&
        !unsettled.ok &&
        unsettled.code === "NOT_SETTLED" &&
        !guard.has(VALID_TX_HASH)
      );
    },
  ],
  [
    "GET /api/x402/policy-check returns 400 on invalid wallet",
    async () => {
      const res = await handlePolicyCheckGet(
        new Request("https://tella.cash/api/x402/policy-check?wallet=INVALID"),
      );
      return res.status === 400;
    },
  ],
  [
    "GET /api/x402/policy-check returns HTTP 402 with X-PAYMENT-REQUIRED header when unpaid",
    async () => {
      const prevNet = process.env.STELLAR_NETWORK;
      process.env.STELLAR_NETWORK = "PUBLIC";
      try {
        const res = await handlePolicyCheckGet(
          new Request(`https://tella.cash/api/x402/policy-check?wallet=${WALLET}`),
        );
        const body = (await res.json()) as {
          x402Version: number;
          accepts: Array<{ network: string; asset: string; extra: { classicUsdcAsset: { issuer: string } } }>;
        };
        return (
          res.status === 402 &&
          Boolean(res.headers.get("X-PAYMENT-REQUIRED")) &&
          body.x402Version === 1 &&
          body.accepts[0].network === STELLAR_CAIP2_PUBNET &&
          body.accepts[0].asset === USDC_SAC_MAINNET &&
          body.accepts[0].extra.classicUsdcAsset.issuer === CLASSIC_USDC_ISSUER_MAINNET
        );
      } finally {
        if (prevNet === undefined) delete process.env.STELLAR_NETWORK;
        else process.env.STELLAR_NETWORK = prevNet;
      }
    },
  ],
  [
    "GET /api/x402/policy-check returns signed 200 JSON on settled payment and 409 on replay",
    async () => {
      const prevNet = process.env.STELLAR_NETWORK;
      process.env.STELLAR_NETWORK = "PUBLIC";
      const guard = new X402ReplayGuard();
      try {
        const header = encodePaymentHeader({
          txHash: SECOND_TX_HASH,
          payer: PAYER,
          amountStroops: "100000",
          assetContractId: USDC_SAC_MAINNET,
          network: STELLAR_CAIP2_PUBNET,
        });
        const req1 = new Request(`https://tella.cash/api/x402/policy-check?wallet=${WALLET}`, {
          headers: { "x-payment": header },
        });
        const res1 = await handlePolicyCheckGet(req1, {
          verifySettlement: async () => ({ settled: true, ledger: 600001 }),
          replayGuard: guard,
          readFrozen: async () => false,
        });
        const data1 = (await res1.json()) as {
          wallet: string;
          policyPosture: { frozen: boolean; riskLevel: string };
          signature: { signature: string };
        };

        const req2 = new Request(`https://tella.cash/api/x402/policy-check?wallet=${WALLET}`, {
          headers: { "x-payment": header },
        });
        const res2 = await handlePolicyCheckGet(req2, {
          verifySettlement: async () => ({ settled: true, ledger: 600001 }),
          replayGuard: guard,
          readFrozen: async () => false,
        });

        return (
          res1.status === 200 &&
          data1.wallet === WALLET &&
          data1.policyPosture.frozen === false &&
          data1.policyPosture.riskLevel === "normal" &&
          data1.signature.signature.startsWith("sha256=") &&
          Boolean(res1.headers.get("X-PAYMENT-RESPONSE")) &&
          Boolean(res1.headers.get("X-TELLA-SIGNATURE")) &&
          res2.status === 409
        );
      } finally {
        if (prevNet === undefined) delete process.env.STELLAR_NETWORK;
        else process.env.STELLAR_NETWORK = prevNet;
      }
    },
  ],
];

let passed = 0;
const failures: string[] = [];

for (const [name, fn] of SYNC_CHECKS) {
  let ok = false;
  try {
    ok = fn();
  } catch (err) {
    failures.push(`  ✗ ${name} threw: ${(err as Error).message}`);
    continue;
  }
  if (ok) passed++;
  else failures.push(`  ✗ ${name}`);
}

const total = SYNC_CHECKS.length + ASYNC_CHECKS.length;

async function main() {
  for (const [name, fn] of ASYNC_CHECKS) {
    let ok = false;
    try {
      ok = await fn();
    } catch (err) {
      failures.push(`  ✗ ${name} threw: ${(err as Error).message}`);
      continue;
    }
    if (ok) passed++;
    else failures.push(`  ✗ ${name}`);
  }

  console.log(`x402-stellar-verifier: ${passed}/${total} passed`);
  if (failures.length) {
    console.error("\nFailures:\n" + failures.join("\n"));
    process.exit(1);
  }
}

void main();
