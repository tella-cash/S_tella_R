import { NextResponse } from "next/server";
import { StrKey } from "@stellar/stellar-sdk";
import { stellarNetwork, usdcSacAddress } from "@/lib/wallet/network";
import {
  getDeploymentManifest,
  getPolicyContractId,
  readOnChainFrozen,
} from "@/lib/wallet/policy-contract";
import {
  activeCaip2Network,
  activeClassicUsdcIssuer,
  buildX402PaymentRequirements,
  parseX402PaymentHeader,
  signPolicyCheckPayload,
  verifySacPaymentReceipt,
  type SettlementVerifierFn,
  type X402ReplayGuard,
} from "@/lib/x402/stellar-verifier";

export const dynamic = "force-dynamic";

export interface PolicyCheckRouteDeps {
  verifySettlement?: SettlementVerifierFn;
  replayGuard?: X402ReplayGuard;
  readFrozen?: (wallet: string) => Promise<boolean | null>;
}

function resolvePayToAddress(): string {
  const envPayTo = process.env.X402_PAY_TO_ADDRESS?.trim();
  if (envPayTo && StrKey.isValidEd25519PublicKey(envPayTo)) return envPayTo;
  const manifestAdmin = getDeploymentManifest().admin?.trim();
  if (manifestAdmin && StrKey.isValidEd25519PublicKey(manifestAdmin)) return manifestAdmin;
  return "GCO56Q2P4BQVOKG7K2FNDQBSEQBMWVP4652SDBQHBEYACHTHPYBHOZQQ";
}

export async function handlePolicyCheckGet(
  request: Request,
  deps: PolicyCheckRouteDeps = {},
): Promise<NextResponse> {
  const url = new URL(request.url);
  const wallet = url.searchParams.get("wallet")?.trim() ?? "";

  if (!wallet || !StrKey.isValidEd25519PublicKey(wallet)) {
    return NextResponse.json(
      { error: "Query parameter `wallet` must be a valid Stellar Ed25519 public key (G...)" },
      { status: 400 },
    );
  }

  const payTo = resolvePayToAddress();
  const resource = `${url.origin}${url.pathname}?wallet=${encodeURIComponent(wallet)}`;
  const paymentHeader =
    request.headers.get("x-payment") ?? request.headers.get("payment-signature");

  if (!paymentHeader) {
    const challenge = buildX402PaymentRequirements({ resource, payTo });
    const encoded = Buffer.from(JSON.stringify(challenge), "utf8").toString("base64");
    return NextResponse.json(challenge, {
      status: 402,
      headers: {
        "X-PAYMENT-REQUIRED": encoded,
        "Cache-Control": "no-store",
      },
    });
  }

  const parsed = parseX402PaymentHeader(paymentHeader);
  if (!parsed.ok) {
    const challenge = buildX402PaymentRequirements({
      resource,
      payTo,
      error: parsed.error,
    });
    return NextResponse.json(challenge, { status: 402 });
  }

  const verified = await verifySacPaymentReceipt({
    receipt: parsed.receipt,
    expectedPayTo: payTo,
    verifySettlement: deps.verifySettlement,
    replayGuard: deps.replayGuard,
  });

  if (!verified.ok) {
    const status = verified.code === "REPLAY_DETECTED" ? 409 : 402;
    const challenge = buildX402PaymentRequirements({
      resource,
      payTo,
      error: verified.error,
    });
    return NextResponse.json(
      { ...challenge, code: verified.code },
      { status },
    );
  }

  const readFrozenFn = deps.readFrozen ?? readOnChainFrozen;
  let frozen: boolean | null = null;
  try {
    frozen = await readFrozenFn(wallet);
  } catch {
    frozen = null;
  }

  const responsePayload = {
    wallet,
    network: stellarNetwork(),
    caip2Network: activeCaip2Network(),
    policyContractId: getPolicyContractId(),
    assets: {
      classicUsdc: {
        code: "USDC",
        issuer: activeClassicUsdcIssuer(),
      },
      usdcSacContractId: usdcSacAddress(),
    },
    policyPosture: {
      frozen,
      riskLevel: frozen === true ? "high" : "normal",
    },
    sponsorReserveQuote: {
      baseReserveEntries: 3,
      estimatedXlm: "1.5000000",
      sponsoredOperations: [
        "beginSponsoringFutureReserves",
        "createAccount",
        "changeTrust(USDC)",
        "endSponsoringFutureReserves",
      ],
    },
    paymentReceipt: {
      txHash: verified.txHash,
      payer: verified.payer,
      amountStroops: verified.amountStroops,
      assetContractId: verified.assetContractId,
      ledger: verified.ledger ?? null,
    },
    checkedAt: new Date().toISOString(),
  };

  const sig = signPolicyCheckPayload(responsePayload);

  return NextResponse.json(
    {
      ...responsePayload,
      signature: sig,
    },
    {
      status: 200,
      headers: {
        "X-PAYMENT-RESPONSE": Buffer.from(
          JSON.stringify({
            settled: true,
            txHash: verified.txHash,
            network: verified.network,
          }),
          "utf8",
        ).toString("base64"),
        "X-TELLA-SIGNATURE": sig.signature,
        "Cache-Control": "no-store",
      },
    },
  );
}

export async function GET(request: Request) {
  return handlePolicyCheckGet(request);
}
