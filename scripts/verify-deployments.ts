/**
 * Verifies `.deployments/testnet.json` and `.deployments/mainnet.json` schema,
 * Stellar `C...` / `G...` StrKeys, and (with `--live`) live on-chain presence
 * via Stellar RPC.
 *
 * Usage:
 *   npx tsx scripts/verify-deployments.ts
 *   npx tsx scripts/verify-deployments.ts --json
 *   npx tsx scripts/verify-deployments.ts --live
 *   npx tsx scripts/verify-deployments.ts --live --json
 */

import { pathToFileURL } from "node:url";
import { StrKey, rpc, xdr } from "@stellar/stellar-sdk";
import testnetManifest from "@/.deployments/testnet.json";
import mainnetManifest from "@/.deployments/mainnet.json";
import type { DeploymentManifest } from "@/lib/wallet/policy-contract";

const HEX64 = /^[0-9a-f]{64}$/i;

export interface ManifestCheckResult {
  name: string;
  network: string | null;
  status: string | null;
  contractId: string | null;
  usdcSacId: string | null;
  ok: boolean;
  errors: string[];
  live?: {
    checked: boolean;
    lastModifiedLedgerSeq?: number;
    liveUntilLedgerSeq?: number;
  };
}

export function validateDeploymentManifest(
  name: string,
  raw: unknown,
): ManifestCheckResult {
  const errors: string[] = [];

  if (!raw || typeof raw !== "object") {
    return {
      name,
      network: null,
      status: null,
      contractId: null,
      usdcSacId: null,
      ok: false,
      errors: [`${name}: manifest must be a JSON object`],
    };
  }

  const m = raw as Partial<DeploymentManifest> & Record<string, unknown>;
  const expectedNetwork =
    name === "testnet" ? "TESTNET" : name === "mainnet" ? "PUBLIC" : null;

  if (m.network !== "TESTNET" && m.network !== "PUBLIC") {
    errors.push(`${name}: invalid or missing network "${String(m.network)}"`);
  } else if (expectedNetwork && m.network !== expectedNetwork) {
    errors.push(
      `${name}: network "${m.network}" does not match expected "${expectedNetwork}"`,
    );
  }

  if (
    typeof m.protocol !== "number" ||
    !Number.isInteger(m.protocol) ||
    m.protocol <= 0
  ) {
    errors.push(`${name}: protocol must be a positive integer`);
  }

  if (typeof m.contractName !== "string" || m.contractName.trim().length === 0) {
    errors.push(`${name}: missing or empty contractName`);
  }

  if (
    typeof m.usdcSacId !== "string" ||
    !StrKey.isValidContract(m.usdcSacId.trim())
  ) {
    errors.push(`${name}: invalid usdcSacId "${String(m.usdcSacId ?? "")}"`);
  }

  if (m.status !== "pending_deploy" && m.status !== "deployed") {
    errors.push(`${name}: invalid status "${String(m.status)}"`);
  }

  const contractId =
    typeof m.contractId === "string" ? m.contractId.trim() : "";

  if (!contractId) {
    if (m.status !== "pending_deploy") {
      errors.push(
        `${name}: empty contractId must have status "pending_deploy" (got "${String(m.status)}")`,
      );
    }
  } else if (!StrKey.isValidContract(contractId)) {
    errors.push(`${name}: invalid contractId "${contractId}"`);
  }

  if (m.status === "deployed") {
    if (!contractId) {
      // Already captured above
    }
    if (typeof m.deployedAt !== "string" || Number.isNaN(Date.parse(m.deployedAt))) {
      errors.push(`${name}: deployed manifest requires valid ISO deployedAt`);
    }
    if (typeof m.deployTxHash !== "string" || !HEX64.test(m.deployTxHash)) {
      errors.push(`${name}: deployed manifest requires 64-hex deployTxHash`);
    }
  }

  if (m.admin !== undefined && m.admin !== null && m.admin !== "") {
    if (typeof m.admin !== "string" || !StrKey.isValidEd25519PublicKey(m.admin)) {
      errors.push(`${name}: invalid admin Ed25519 public key "${String(m.admin)}"`);
    }
  }

  for (const hashField of ["wasmHash", "smokeTxHash"] as const) {
    const val = m[hashField];
    if (val !== undefined && val !== null && val !== "") {
      if (typeof val !== "string" || !HEX64.test(val)) {
        errors.push(`${name}: ${hashField} must be a 64-char hex string`);
      }
    }
  }

  return {
    name,
    network: typeof m.network === "string" ? m.network : null,
    status: typeof m.status === "string" ? m.status : null,
    contractId: contractId || null,
    usdcSacId: typeof m.usdcSacId === "string" ? m.usdcSacId.trim() : null,
    ok: errors.length === 0,
    errors,
  };
}

async function checkManifest(
  name: string,
  manifest: unknown,
  rpcUrl: string | null,
  live: boolean,
  jsonMode: boolean,
): Promise<ManifestCheckResult> {
  const result = validateDeploymentManifest(name, manifest);
  if (!result.ok) {
    return result;
  }

  if (!result.contractId) {
    if (!jsonMode) {
      console.log(`[verify] ${name}: pending_deploy (honest manifest OK)`);
    }
    return result;
  }

  if (!jsonMode) {
    console.log(`[verify] ${name}: valid StrKey ${result.contractId}`);
  }

  if (live && rpcUrl) {
    const server = new rpc.Server(rpcUrl);
    const entry = await server.getContractData(
      result.contractId,
      xdr.ScVal.scvLedgerKeyContractInstance(),
      rpc.Durability.Persistent,
    );
    result.live = {
      checked: true,
      lastModifiedLedgerSeq: entry.lastModifiedLedgerSeq,
      liveUntilLedgerSeq: entry.liveUntilLedgerSeq,
    };
    if (!jsonMode) {
      console.log(
        `[verify] ${name}: LIVE ON-CHAIN CONFIRMED at ledger ${entry.lastModifiedLedgerSeq} (TTL=${entry.liveUntilLedgerSeq})`,
      );
    }
  }

  return result;
}

async function main() {
  const live = process.argv.includes("--live");
  const jsonMode = process.argv.includes("--json");

  const results = [
    await checkManifest(
      "testnet",
      testnetManifest,
      "https://soroban-testnet.stellar.org",
      live,
      jsonMode,
    ),
    await checkManifest(
      "mainnet",
      mainnetManifest,
      process.env.STELLAR_RPC_URL?.trim() || null,
      live,
      jsonMode,
    ),
  ];

  const ok = results.every((r) => r.ok);

  if (jsonMode) {
    console.log(
      JSON.stringify(
        {
          ok,
          live,
          checkedAt: new Date().toISOString(),
          manifests: results,
        },
        null,
        2,
      ),
    );
  } else if (ok) {
    console.log("[verify] all deployment manifests valid");
  } else {
    for (const r of results) {
      for (const err of r.errors) {
        console.error(`[verify] FAILED: ${err}`);
      }
    }
  }

  if (!ok) {
    process.exit(1);
  }
}

const isDirectRun =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (isDirectRun) {
  main().catch((err) => {
    console.error("[verify] FAILED:", err);
    process.exit(1);
  });
}
