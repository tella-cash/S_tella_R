import { NextResponse } from "next/server";
import { Keypair, StrKey, rpc, xdr } from "@stellar/stellar-sdk";
import {
  buildUserMuxedDeposit,
  parseRouterNetwork,
  resolveDepositRouter,
} from "@/lib/wallet/muxed-deposit";

export const dynamic = "force-dynamic";

/**
 * POST /api/demo/testnet-sandbox
 *
 * Powers the 15-second zero-setup Judge Sandbox at `/demo`:
 * 1. Derives a deterministic Protocol 30 CAP-0084 (`W...`) muxed deposit address
 *    for the supplied handle against the configured Testnet or Mainnet
 *    `TellaDepositRouter` (falling back to the deployed policy contract when a
 *    dedicated Mainnet router has not been deployed yet).
 * 2. Verifies live Stellar RPC protocol status and on-chain contract instance
 *    TTL in strictly read-only mode on Mainnet (`network: "PUBLIC"` / `"mainnet"`).
 * 3. On Testnet only, when `provisionDemoAccount: true` is passed (Seedless
 *    Passkey mode), creates an ephemeral Testnet account and funds it live via
 *    Stellar Friendbot — returning a verifiable Testnet tx hash & explorer link.
 */
export async function POST(request: Request) {
  try {
    const body = (await request.json().catch(() => ({}))) as {
      handle?: string;
      network?: string;
      walletAddress?: string;
      passkeyCredentialId?: string;
      provisionDemoAccount?: boolean;
    };

    let targetNetwork: "TESTNET" | "PUBLIC";
    try {
      targetNetwork = body.network
        ? parseRouterNetwork(body.network)
        : "TESTNET";
    } catch (err) {
      return NextResponse.json(
        {
          ok: false,
          error: err instanceof Error ? err.message : "Invalid network",
        },
        { status: 400 },
      );
    }

    const handle = (body.handle || "@judge_demo").trim().slice(0, 64);
    const resolved = resolveDepositRouter(targetNetwork);
    const routerContractId = resolved.effectiveContractId;
    const explorerBase = `https://stellar.expert/explorer/${resolved.explorerNetwork}`;

    const muxed = buildUserMuxedDeposit(handle, routerContractId);

    const server = new rpc.Server(resolved.rpcUrl);
    const [health, version, contractEntry] = await Promise.all([
      server.getHealth(),
      server.getVersionInfo(),
      server
        .getContractData(
          routerContractId,
          xdr.ScVal.scvLedgerKeyContractInstance(),
          rpc.Durability.Persistent,
        )
        .catch(() => null),
    ]);

    let demoAccount: {
      publicKey: string;
      fundedViaFriendbot: boolean;
      friendbotTxHash: string | null;
      explorerAccountUrl: string;
      explorerTxUrl: string | null;
    } | null = null;

    if (body.walletAddress && StrKey.isValidEd25519PublicKey(body.walletAddress)) {
      demoAccount = {
        publicKey: body.walletAddress,
        fundedViaFriendbot: false,
        friendbotTxHash: null,
        explorerAccountUrl: `${explorerBase}/account/${body.walletAddress}`,
        explorerTxUrl: null,
      };
    } else if (body.provisionDemoAccount && !resolved.readOnly) {
      // Ephemeral Friendbot provisioning is strictly restricted to Testnet.
      const kp = Keypair.random();
      const publicKey = kp.publicKey();
      let friendbotTxHash: string | null = null;
      let fundedViaFriendbot = false;

      try {
        const fbRes = await fetch(
          `https://friendbot.stellar.org/?addr=${encodeURIComponent(publicKey)}`,
          { signal: AbortSignal.timeout(12_000) },
        );
        if (fbRes.ok) {
          const fbJson = (await fbRes.json()) as { hash?: string };
          friendbotTxHash = fbJson.hash ?? null;
          fundedViaFriendbot = true;
        }
      } catch {
        // Friendbot occasionally throttles; return the valid generated key + RPC proof.
      }

      demoAccount = {
        publicKey,
        fundedViaFriendbot,
        friendbotTxHash,
        explorerAccountUrl: `${explorerBase}/account/${publicKey}`,
        explorerTxUrl: friendbotTxHash
          ? `${explorerBase}/tx/${friendbotTxHash}`
          : null,
      };
    }

    return NextResponse.json({
      ok: true,
      network: resolved.network,
      readOnly: resolved.readOnly,
      protocolVersion: version.protocolVersion,
      captiveCoreVersion: version.captiveCoreVersion,
      latestLedger: health.latestLedger,
      passkeyCredentialId: body.passkeyCredentialId ?? null,
      muxedDeposit: {
        ...muxed,
        standard: "CAP-0084 (Protocol 30 Bell)",
        hasDedicatedRouter: resolved.hasDedicatedRouter,
        routerLiveOnChain: Boolean(contractEntry),
        routerLiveUntilLedger: contractEntry?.liveUntilLedgerSeq ?? null,
        routerExplorerUrl: `${explorerBase}/contract/${routerContractId}`,
      },
      policyContract: {
        contractId: resolved.policyContractId,
        explorerUrl: `${explorerBase}/contract/${resolved.policyContractId}`,
      },
      demoAccount,
    });
  } catch (err) {
    console.error("[demo:testnet-sandbox] error", err);
    return NextResponse.json(
      {
        ok: false,
        error: err instanceof Error ? err.message : "Testnet sandbox error",
      },
      { status: 500 },
    );
  }
}
