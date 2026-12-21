import assert from "node:assert/strict";
import { Address, Networks, xdr } from "@stellar/stellar-sdk";
import testnetManifest from "@/.deployments/testnet.json";
import { POST } from "@/app/api/demo/testnet-sandbox/route";
import { verifyRouter, type RouterVerifyRpc } from "./router-verify";

const ROUTER = testnetManifest.depositRouterContractId;
const HASH = testnetManifest.depositRouterWasmHash;

function instanceEntry(wasmHash: string) {
  return xdr.LedgerEntryData.contractData(
    new xdr.ContractDataEntry({
      ext: xdr.ExtensionPoint.v0(),
      contract: new Address(ROUTER).toScAddress(),
      key: xdr.ScVal.scvLedgerKeyContractInstance(),
      durability: xdr.ContractDataDurability.persistent,
      val: xdr.ScVal.scvContractInstance(
        new xdr.ScContractInstance({
          executable: xdr.ContractExecutable.contractExecutableWasm(wasmHash),
          storage: null,
        }),
      ),
    }),
  );
}

/** Only the two read methods exist, so any write attempt would throw. */
function fakeRpc(options: {
  passphrase?: string;
  wasmHash?: string | null;
  fail?: boolean;
}): RouterVerifyRpc {
  return {
    async getNetwork() {
      return { passphrase: options.passphrase ?? Networks.TESTNET };
    },
    async getLedgerEntries() {
      if (options.fail) throw new Error("https://rpc.example/?key=SECRET refused");
      const entries =
        options.wasmHash === null
          ? []
          : [{ val: instanceEntry(options.wasmHash ?? HASH), liveUntilLedgerSeq: 500 }];
      return { entries, latestLedger: 100 };
    },
  } as unknown as RouterVerifyRpc;
}

const post = (body: unknown) =>
  POST(
    new Request("https://example.test/api/demo/testnet-sandbox", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  );

async function main() {
  delete process.env.STELLAR_NETWORK;
  delete process.env.STELLAR_RPC_URL;
  delete process.env.STELLAR_MAINNET_RPC_URL;
  delete process.env.STELLAR_DEPOSIT_ROUTER_CONTRACT_ID;

  const live = await verifyRouter("TESTNET", () => fakeRpc({}));
  assert.equal(live.status, 200);
  assert.deepEqual(
    { ...live.body, explorerRouterUrl: undefined },
    {
      ok: true,
      network: "TESTNET",
      readOnly: true,
      routerContractId: ROUTER,
      explorerRouterUrl: undefined,
      deployed: true,
      latestLedger: 100,
      liveUntilLedger: 500,
      onChainWasmHash: HASH,
      manifestWasmHash: HASH,
      wasmHashMatches: true,
    },
  );

  const drifted = await verifyRouter("TESTNET", () =>
    fakeRpc({ wasmHash: "ab".repeat(32) }),
  );
  assert.equal("wasmHashMatches" in drifted.body && drifted.body.wasmHashMatches, false);

  const missing = await verifyRouter("TESTNET", () => fakeRpc({ wasmHash: null }));
  assert.equal("deployed" in missing.body && missing.body.deployed, false);

  const wrongNetwork = await verifyRouter("TESTNET", () =>
    fakeRpc({ passphrase: Networks.PUBLIC }),
  );
  assert.equal(wrongNetwork.status, 502);
  assert.equal(wrongNetwork.body.ok, false);

  // RPC failures are errors, and the provider URL never reaches the client.
  const failed = await verifyRouter("TESTNET", () => fakeRpc({ fail: true }));
  assert.equal(failed.status, 502);
  assert.doesNotMatch(JSON.stringify(failed.body), /SECRET|rpc\.example/);

  // Route: Mainnet is accepted for verify_router only.
  for (const body of [
    { network: "PUBLIC" },
    { network: "PUBLIC", provisionDemoAccount: true },
    { network: "PUBLIC", action: "muxed_walkthrough" },
    { network: "mainnet", action: "verify_router" },
  ]) {
    assert.equal((await post(body)).status, 400, JSON.stringify(body));
  }

  // Passes before the Mainnet router is deployed (200, deployed: false) and
  // after (503, because no Mainnet RPC is configured here).
  const mainnet = await post({ network: "PUBLIC", action: "verify_router" });
  const mainnetBody = await mainnet.json();
  assert.equal(mainnetBody.network, "PUBLIC");
  assert.equal(mainnet.status, mainnetBody.routerContractId ? 503 : 200);
}

main()
  .then(() => console.log("[test] router-verify checks passed"))
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  });
