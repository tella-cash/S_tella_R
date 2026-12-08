/**
 * Unit tests for deployment manifest schema & StrKey validation.
 * Run with `pnpm test`. Exits non-zero on any failure.
 */

import testnetManifest from "@/.deployments/testnet.json";
import mainnetManifest from "@/.deployments/mainnet.json";
import { validateDeploymentManifest } from "./verify-deployments";

const VALID_CONTRACT =
  "CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75";
const VALID_ADMIN =
  "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN";
const VALID_HEX64 = "a".repeat(64);

type Check = [string, () => boolean];

const CHECKS: Check[] = [
  [
    "accepts committed .deployments/testnet.json",
    () => validateDeploymentManifest("testnet", testnetManifest).ok === true,
  ],
  [
    "accepts committed .deployments/mainnet.json",
    () => validateDeploymentManifest("mainnet", mainnetManifest).ok === true,
  ],
  [
    "passes cleanly when status is pending_deploy and contractId is empty",
    () => {
      const res = validateDeploymentManifest("testnet", {
        network: "TESTNET",
        protocol: 27,
        contractName: "tella-policy",
        contractId: "",
        usdcSacId: VALID_CONTRACT,
        status: "pending_deploy",
        deployedAt: null,
        deployTxHash: null,
      });
      return res.ok === true && res.contractId === null && res.errors.length === 0;
    },
  ],
  [
    "rejects empty contractId when status is deployed",
    () => {
      const res = validateDeploymentManifest("testnet", {
        ...testnetManifest,
        contractId: "",
        status: "deployed",
      });
      return res.ok === false && res.errors.some((e) => e.includes("pending_deploy"));
    },
  ],
  [
    "rejects malformed contractId (G... account instead of C... contract)",
    () => {
      const res = validateDeploymentManifest("testnet", {
        ...testnetManifest,
        contractId: VALID_ADMIN,
      });
      return res.ok === false && res.errors.some((e) => e.includes("invalid contractId"));
    },
  ],
  [
    "rejects malformed usdcSacId",
    () => {
      const res = validateDeploymentManifest("mainnet", {
        ...mainnetManifest,
        usdcSacId: "NOT_A_CONTRACT",
      });
      return res.ok === false && res.errors.some((e) => e.includes("invalid usdcSacId"));
    },
  ],
  [
    "rejects missing required schema fields",
    () => {
      const res = validateDeploymentManifest("testnet", {
        status: "pending_deploy",
        contractId: "",
      });
      return res.ok === false && res.errors.length >= 3;
    },
  ],
  [
    "rejects network mismatch between filename and manifest.network",
    () => {
      const res = validateDeploymentManifest("testnet", {
        ...mainnetManifest,
      });
      return res.ok === false && res.errors.some((e) => e.includes("does not match"));
    },
  ],
  [
    "rejects invalid admin key and non-hex wasmHash",
    () => {
      const res = validateDeploymentManifest("testnet", {
        ...testnetManifest,
        admin: VALID_CONTRACT,
        wasmHash: "not-a-hex-hash",
      });
      return (
        res.ok === false &&
        res.errors.some((e) => e.includes("invalid admin")) &&
        res.errors.some((e) => e.includes("wasmHash"))
      );
    },
  ],
  [
    "accepts valid deployed manifest with valid admin and 64-hex hashes",
    () => {
      const res = validateDeploymentManifest("mainnet", {
        network: "PUBLIC",
        protocol: 27,
        contractName: "tella-policy",
        contractId: VALID_CONTRACT,
        usdcSacId: VALID_CONTRACT,
        wasmHash: VALID_HEX64,
        admin: VALID_ADMIN,
        status: "deployed",
        deployedAt: "2026-12-08T00:00:00Z",
        deployTxHash: VALID_HEX64,
        smokeTxHash: VALID_HEX64,
      });
      return res.ok === true && res.errors.length === 0;
    },
  ],
];

let passed = 0;
const failures: string[] = [];

for (const [name, fn] of CHECKS) {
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

console.log(`verify-deployments: ${passed}/${CHECKS.length} passed`);
if (failures.length) {
  console.error("\nFailures:\n" + failures.join("\n"));
  process.exit(1);
}
