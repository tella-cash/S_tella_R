import { Address, rpc, xdr } from "@stellar/stellar-sdk";
import {
  liveErrorReason,
  liveStateFromEntry,
} from "@/lib/admin/contract-status";
import {
  resolveRouterTarget,
  type RouterTarget,
} from "@/lib/wallet/muxed-deposit";

export type RouterVerifyRpc = Pick<rpc.Server, "getNetwork" | "getLedgerEntries">;

/**
 * Read-only check that the `TellaDepositRouter` for `network` is live and, when
 * the manifest records a WASM hash, that the chain is running that code.
 *
 * Only ledger reads: no transaction is built, signed or submitted, so it is
 * safe to point at Mainnet. Any check that cannot complete is reported as an
 * error, never as "not deployed" or "verified".
 */
export async function verifyRouter(
  network: RouterTarget["network"],
  createServer: (rpcUrl: string) => RouterVerifyRpc = (url) => new rpc.Server(url),
) {
  const target = resolveRouterTarget(network);
  const base = {
    network,
    readOnly: true,
    routerContractId: target.routerContractId,
    explorerRouterUrl: target.explorerUrl,
  };

  if (!target.routerContractId) {
    return { status: 200, body: { ok: true, ...base, deployed: false } };
  }
  if (!target.rpcUrl) {
    return {
      status: 503,
      body: {
        ok: false,
        ...base,
        error: "No Mainnet RPC is configured (set STELLAR_MAINNET_RPC_URL)",
      },
    };
  }

  try {
    const server = createServer(target.rpcUrl);
    const { passphrase } = await server.getNetwork();
    if (passphrase !== target.networkPassphrase) {
      return {
        status: 502,
        body: { ok: false, ...base, error: "RPC serves a different network" },
      };
    }

    const res = await server.getLedgerEntries(
      xdr.LedgerKey.contractData(
        new xdr.LedgerKeyContractData({
          contract: new Address(target.routerContractId).toScAddress(),
          key: xdr.ScVal.scvLedgerKeyContractInstance(),
          durability: xdr.ContractDataDurability.persistent,
        }),
      ),
    );
    const entry = res.entries[0];
    if (!entry) {
      return { status: 200, body: { ok: true, ...base, deployed: false } };
    }

    const live = liveStateFromEntry(
      entry.val,
      entry.liveUntilLedgerSeq ?? 0,
      res.latestLedger,
    );
    return {
      status: 200,
      body: {
        ok: true,
        ...base,
        deployed: true,
        latestLedger: res.latestLedger,
        liveUntilLedger: entry.liveUntilLedgerSeq ?? null,
        onChainWasmHash: live.onChainWasmHash,
        manifestWasmHash: target.manifestWasmHash,
        // null: the manifest has no hash for this contract, so nothing to compare.
        wasmHashMatches: target.manifestWasmHash
          ? live.onChainWasmHash === target.manifestWasmHash
          : null,
      },
    };
  } catch (err) {
    const reason = liveErrorReason(err);
    console.error("[router-verify] lookup failed", { network, reason });
    return { status: 502, body: { ok: false, ...base, error: reason } };
  }
}
