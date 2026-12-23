import { NextResponse } from "next/server";
import {
  Account,
  Address,
  Contract,
  Keypair,
  Networks,
  StrKey,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  scValToNative,
  xdr,
} from "@stellar/stellar-sdk";
import testnetManifest from "@/.deployments/testnet.json";
import { buildUserMuxedDeposit } from "@/lib/wallet/muxed-deposit";
import { verifyRouter } from "@/lib/wallet/router-verify";
import {
  buildDemoSetPolicyTx,
  parseDemoSetPolicyInput,
  parseSignedDemoSetPolicy,
  testnetTxUrl,
} from "@/lib/wallet/demo-set-policy";

export const dynamic = "force-dynamic";

const TESTNET_RPC_URL = "https://soroban-testnet.stellar.org";
const DEMO_RATE_WINDOW_MS = 60_000;
const DEMO_RATE_MAX_CALLS = 10;
const ipHits = new Map<string, number[]>();

function isIpRateLimited(request: Request): boolean {
  const ip =
    request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    request.headers.get("x-real-ip")?.trim() ||
    "unknown";
  const now = Date.now();
  const recent = (ipHits.get(ip) ?? []).filter((t) => now - t < DEMO_RATE_WINDOW_MS);
  if (recent.length >= DEMO_RATE_MAX_CALLS) {
    ipHits.set(ip, recent);
    return true;
  }
  recent.push(now);
  ipHits.set(ip, recent);
  return false;
}

async function simulateRouterRead(
  server: rpc.Server,
  routerContractId: string,
  method: string,
  muxedId: string,
): Promise<unknown> {
  const dummy = new Account("GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF", "0");
  const contract = new Contract(routerContractId);
  const tx = new TransactionBuilder(dummy, {
    fee: "100",
    networkPassphrase: Networks.TESTNET,
  })
    .addOperation(contract.call(method, nativeToScVal(BigInt(muxedId), { type: "u64" })))
    .setTimeout(30)
    .build();
  const sim = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationSuccess(sim) && sim.result) {
    return scValToNative(sim.result.retval);
  }
  return null;
}

interface TestnetManifestShape {
  contractId: string;
  usdcSacId: string;
  wasmHash?: string;
  depositRouterContractId?: string | null;
  depositRouterWasmHash?: string | null;
}

/**
 * POST /api/demo/testnet-sandbox
 *
 * Powers the 15-second zero-setup Judge Sandbox at `/demo`:
 * 1. Derives a deterministic Protocol 30 CAP-0084 (`W...`) muxed deposit address
 *    for the supplied handle against the live Testnet `TellaDepositRouter`.
 * 2. Verifies live Stellar Testnet RPC Protocol 30 status and on-chain contract
 *    instance TTL.
 * 3. When `provisionDemoAccount: true` is passed (Seedless Passkey mode),
 *    creates an ephemeral Testnet account and funds it live via Stellar
 *    Friendbot — returning a verifiable Testnet tx hash & Stellar Expert link.
 * 4. `prepare_set_policy` / `submit_set_policy` build an unsigned `set_policy`
 *    transaction for a connected wallet and submit it once the wallet signed it.
 *
 * `action: "verify_router"` is the one mode that accepts `network: "PUBLIC"`:
 * a read-only check of the deployed router on either network. Every other
 * action is Testnet-only and refuses a Mainnet request.
 */
function stroopsToUsdc(stroops: bigint): number {
  return Number(stroops) / 10_000_000;
}

async function simulateReadOnlyCall(
  server: rpc.Server,
  contractId: string,
  method: string,
  args: xdr.ScVal[],
): Promise<unknown> {
  const dummyAccount = new Account(
    "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF",
    "0",
  );
  const contract = new Contract(contractId);
  const tx = new TransactionBuilder(dummyAccount, {
    fee: "100",
    networkPassphrase: Networks.TESTNET,
  })
    .addOperation(contract.call(method, ...args))
    .setTimeout(30)
    .build();

  const sim = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationSuccess(sim) && sim.result) {
    return scValToNative(sim.result.retval);
  }
  return null;
}

export async function POST(request: Request) {
  try {
    if (isIpRateLimited(request)) {
      return NextResponse.json(
        { ok: false, error: "Too many demo requests from this IP. Try again in a minute." },
        { status: 429 },
      );
    }

    const body = (await request.json().catch(() => ({}))) as {
      action?: string;
      network?: string;
      address?: string;
      amountUsdc?: number;
      handle?: string;
      walletAddress?: string;
      passkeyCredentialId?: string;
      provisionDemoAccount?: boolean;
      maxSingleUsdc?: string | number;
      dailyLimitUsdc?: string | number;
      holdThresholdUsdc?: string | number;
      holdDurationSecs?: string | number;
      signedXdr?: string;
    };

    const network = body.network ?? "TESTNET";
    if (network !== "TESTNET" && network !== "PUBLIC") {
      return NextResponse.json(
        { ok: false, error: 'network must be "TESTNET" or "PUBLIC"' },
        { status: 400 },
      );
    }
    if (body.action === "verify_router") {
      const result = await verifyRouter(network);
      return NextResponse.json(result.body, { status: result.status });
    }
    if (network === "PUBLIC") {
      return NextResponse.json(
        { ok: false, error: "Mainnet is read-only here: use action verify_router." },
        { status: 400 },
      );
    }

    const manifest = testnetManifest as TestnetManifestShape & {
      depositRouterDeployTxHash?: string;
      depositRouterSmokeTxHash?: string;
    };

    // #102, step 1: the unsigned set_policy transaction for the connected
    // wallet, simulated and assembled by Testnet RPC prepareTransaction.
    if (body.action === "prepare_set_policy") {
      const parsed = parseDemoSetPolicyInput(body);
      if (!parsed.ok) {
        return NextResponse.json({ ok: false, error: parsed.error }, { status: 400 });
      }
      const server = new rpc.Server(TESTNET_RPC_URL);
      let account;
      try {
        account = await server.getAccount(parsed.value.owner);
      } catch (err) {
        // Only "not found" means unfunded; an RPC outage is a server error.
        if (!(err instanceof Error && /account not found/i.test(err.message))) throw err;
        return NextResponse.json(
          {
            ok: false,
            error:
              "That account doesn't exist on Testnet yet. Fund it with Friendbot (https://friendbot.stellar.org) and try again.",
          },
          { status: 400 },
        );
      }
      const prepared = await server.prepareTransaction(
        buildDemoSetPolicyTx(account, manifest.contractId, parsed.value),
      );
      return NextResponse.json({
        ok: true,
        xdr: prepared.toXDR(),
        networkPassphrase: Networks.TESTNET,
        contractId: manifest.contractId,
      });
    }

    // #102, step 2: submit the wallet-signed envelope, only if it is that one
    // set_policy call, and wait briefly for the ledger to include it.
    if (body.action === "submit_set_policy") {
      const parsed = parseSignedDemoSetPolicy(
        typeof body.signedXdr === "string" ? body.signedXdr : "",
        manifest.contractId,
      );
      if (!parsed.ok) {
        return NextResponse.json({ ok: false, error: parsed.error }, { status: 400 });
      }
      const server = new rpc.Server(TESTNET_RPC_URL);
      const sent = await server.sendTransaction(parsed.value);
      if (sent.status === "ERROR" || sent.status === "TRY_AGAIN_LATER") {
        return NextResponse.json(
          { ok: false, error: `Testnet rejected the transaction (${sent.status}).`, txHash: sent.hash },
          { status: 502 },
        );
      }
      const deadline = Date.now() + 20_000;
      let status: string = sent.status;
      while (Date.now() < deadline) {
        const got = await server.getTransaction(sent.hash);
        status = got.status;
        if (got.status !== rpc.Api.GetTransactionStatus.NOT_FOUND) break;
        await new Promise((r) => setTimeout(r, 1_000));
      }
      const confirmed = status === rpc.Api.GetTransactionStatus.SUCCESS;
      if (status === rpc.Api.GetTransactionStatus.FAILED) {
        return NextResponse.json(
          { ok: false, error: "set_policy failed on Testnet.", txHash: sent.hash, explorerTxUrl: testnetTxUrl(sent.hash) },
          { status: 502 },
        );
      }
      return NextResponse.json({
        ok: true,
        txHash: sent.hash,
        confirmed,
        explorerTxUrl: testnetTxUrl(sent.hash),
      });
    }

    if (body.action === "simulate_policy") {
      const address = (body.address || "").trim();
      const amountUsdc = Number(body.amountUsdc);
      if (!StrKey.isValidEd25519PublicKey(address)) {
        return NextResponse.json(
          { ok: false, error: "Provide a valid Stellar G... address." },
          { status: 400 },
        );
      }
      if (!Number.isFinite(amountUsdc) || amountUsdc <= 0) {
        return NextResponse.json(
          { ok: false, error: "Provide a positive USDC amount." },
          { status: 400 },
        );
      }

      const server = new rpc.Server(TESTNET_RPC_URL);
      const ownerScVal = Address.fromString(address).toScVal();
      const [rawPolicy, rawFrozen] = await Promise.all([
        simulateReadOnlyCall(server, manifest.contractId, "get_policy", [ownerScVal]),
        simulateReadOnlyCall(server, manifest.contractId, "is_frozen", [ownerScVal]),
      ]);

      const p = (rawPolicy ?? {}) as {
        max_single?: bigint | number;
        daily_limit?: bigint | number;
        hold_threshold?: bigint | number;
        hold_duration_secs?: bigint | number;
        guardian?: string | null;
      };
      const maxSingle = BigInt(p.max_single ?? 0);
      const dailyLimit = BigInt(p.daily_limit ?? 0);
      const holdThreshold = BigInt(p.hold_threshold ?? 0);
      const holdDurationSecs = Number(p.hold_duration_secs ?? 86_400);
      const isFrozen = Boolean(rawFrozen);
      const amountStroops = BigInt(Math.round(amountUsdc * 10_000_000));

      let outcome:
        | "BLOCKED_FROZEN"
        | "BLOCKED_SINGLE_LIMIT"
        | "BLOCKED_DAILY_LIMIT"
        | "HELD_24H"
        | "EXECUTE_IMMEDIATELY" = "EXECUTE_IMMEDIATELY";
      if (isFrozen) {
        outcome = "BLOCKED_FROZEN";
      } else if (maxSingle > BigInt(0) && amountStroops > maxSingle) {
        outcome = "BLOCKED_SINGLE_LIMIT";
      } else if (dailyLimit > BigInt(0) && amountStroops > dailyLimit) {
        outcome = "BLOCKED_DAILY_LIMIT";
      } else if (holdThreshold > BigInt(0) && amountStroops >= holdThreshold) {
        outcome = "HELD_24H";
      }

      return NextResponse.json({
        ok: true,
        address,
        amountUsdc,
        contractId: manifest.contractId,
        isFrozen,
        policy: {
          maxSingleUsdc: stroopsToUsdc(maxSingle),
          dailyLimitUsdc: stroopsToUsdc(dailyLimit),
          holdThresholdUsdc: stroopsToUsdc(holdThreshold),
          holdDurationSecs,
          guardian: p.guardian ?? null,
        },
        outcome,
      });
    }

    const handle = (body.handle || "@judge_demo").trim().slice(0, 64);
    const routerContractId =
      manifest.depositRouterContractId || manifest.contractId;

    const muxed = buildUserMuxedDeposit(handle, routerContractId);
    const server = new rpc.Server(TESTNET_RPC_URL);

    if (body.action === "muxed_walkthrough") {
      const [latest, route, virtualBal] = await Promise.all([
        server.getLatestLedger(),
        simulateRouterRead(server, routerContractId, "get_route", muxed.muxedId).catch(() => null),
        simulateRouterRead(server, routerContractId, "get_virtual_balance", muxed.muxedId).catch(() => 0),
      ]);

      return NextResponse.json({
        ok: true,
        latestLedger: latest.sequence,
        handle: muxed.userIdentifier,
        muxedId: muxed.muxedId,
        muxedAddress: muxed.muxedAddress,
        routerContractId,
        route: typeof route === "string" ? route : null,
        virtualBalanceStroops: String(virtualBal ?? 0),
        explorerRouterUrl: `https://stellar.expert/explorer/testnet/contract/${routerContractId}`,
        smokeTxHash: manifest.depositRouterSmokeTxHash ?? null,
        explorerSmokeTxUrl: manifest.depositRouterSmokeTxHash
          ? `https://stellar.expert/explorer/testnet/tx/${manifest.depositRouterSmokeTxHash}`
          : null,
      });
    }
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
        explorerAccountUrl: `https://stellar.expert/explorer/testnet/account/${body.walletAddress}`,
        explorerTxUrl: null,
      };
    } else if (body.provisionDemoAccount) {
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
        explorerAccountUrl: `https://stellar.expert/explorer/testnet/account/${publicKey}`,
        explorerTxUrl: friendbotTxHash
          ? `https://stellar.expert/explorer/testnet/tx/${friendbotTxHash}`
          : null,
      };
    }

    return NextResponse.json({
      ok: true,
      network: "TESTNET",
      protocolVersion: version.protocolVersion,
      captiveCoreVersion: version.captiveCoreVersion,
      latestLedger: health.latestLedger,
      passkeyCredentialId: body.passkeyCredentialId ?? null,
      muxedDeposit: {
        ...muxed,
        standard: "CAP-0084 (Protocol 30 Bell)",
        routerLiveOnChain: Boolean(contractEntry),
        routerLiveUntilLedger: contractEntry?.liveUntilLedgerSeq ?? null,
        routerExplorerUrl: `https://stellar.expert/explorer/testnet/contract/${routerContractId}`,
      },
      policyContract: {
        contractId: manifest.contractId,
        explorerUrl: `https://stellar.expert/explorer/testnet/contract/${manifest.contractId}`,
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
