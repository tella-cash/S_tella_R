/**
 * Unit tests for admin Stellar network & tella-policy contract status helper.
 * Run with `tsx lib/admin/network-status.test.ts` or `pnpm test`.
 */

import { explorerContractUrl, getAdminNetworkStatus } from "./network-status";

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

const VALID_CONTRACT = "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA";

const origNetwork = process.env.STELLAR_NETWORK;
const origPolicy = process.env.STELLAR_POLICY_CONTRACT_ID;

try {
  // 1. Default testnet
  delete process.env.STELLAR_NETWORK;
  delete process.env.STELLAR_POLICY_CONTRACT_ID;
  const defStatus = getAdminNetworkStatus();
  check("default network is TESTNET", defStatus.network, "TESTNET");
  check("default badge label is Testnet MVP", defStatus.badgeLabel, "Testnet MVP");
  check("default isMainnet is false", defStatus.isMainnet, false);

  // 2. Testnet with explicit deployed contract ID
  process.env.STELLAR_NETWORK = "TESTNET";
  process.env.STELLAR_POLICY_CONTRACT_ID = VALID_CONTRACT;
  const deployedTestnet = getAdminNetworkStatus();
  check("deployed testnet status is deployed", deployedTestnet.policyContract.status, "deployed");
  check("deployed testnet contractId matches", deployedTestnet.policyContract.contractId, VALID_CONTRACT);
  check(
    "deployed testnet explorerUrl points to testnet StellarExpert",
    deployedTestnet.policyContract.explorerUrl,
    `https://stellar.expert/explorer/testnet/contract/${VALID_CONTRACT}`,
  );

  // 3. Testnet with empty contractId -> pending_deploy
  const testnetPending = getAdminNetworkStatus({ resolveContractId: () => null });
  check("testnet pending_deploy status", testnetPending.policyContract.status, "pending_deploy");
  check("testnet pending_deploy contractId is null", testnetPending.policyContract.contractId, null);
  check("testnet pending_deploy explorerUrl is null", testnetPending.policyContract.explorerUrl, null);

  // 4. Mainnet with empty contract ID -> pending_deploy
  process.env.STELLAR_NETWORK = "PUBLIC";
  delete process.env.STELLAR_POLICY_CONTRACT_ID;
  const mainnetPending = getAdminNetworkStatus({ resolveContractId: () => null });
  check("mainnet network is PUBLIC", mainnetPending.network, "PUBLIC");
  check("mainnet badge label is Mainnet", mainnetPending.badgeLabel, "Mainnet");
  check("mainnet isMainnet is true", mainnetPending.isMainnet, true);
  check("mainnet undeployed status is pending_deploy", mainnetPending.policyContract.status, "pending_deploy");
  check("mainnet undeployed contractId is null", mainnetPending.policyContract.contractId, null);
  check("mainnet undeployed explorerUrl is null", mainnetPending.policyContract.explorerUrl, null);

  // 5. Mainnet with explicit deployed contract ID
  process.env.STELLAR_POLICY_CONTRACT_ID = VALID_CONTRACT;
  const mainnetDeployed = getAdminNetworkStatus();
  check("mainnet deployed status is deployed", mainnetDeployed.policyContract.status, "deployed");
  check(
    "mainnet explorerContractUrl points to public StellarExpert",
    explorerContractUrl(VALID_CONTRACT),
    `https://stellar.expert/explorer/public/contract/${VALID_CONTRACT}`,
  );

  // 6. Malformed STELLAR_POLICY_CONTRACT_ID degrades safely to pending_deploy
  process.env.STELLAR_POLICY_CONTRACT_ID = "NOT_A_CONTRACT";
  const malformed = getAdminNetworkStatus();
  check("malformed contract override degrades to pending_deploy", malformed.policyContract.status, "pending_deploy");
  check("malformed contract override returns null contractId", malformed.policyContract.contractId, null);
} finally {
  if (origNetwork === undefined) delete process.env.STELLAR_NETWORK;
  else process.env.STELLAR_NETWORK = origNetwork;
  if (origPolicy === undefined) delete process.env.STELLAR_POLICY_CONTRACT_ID;
  else process.env.STELLAR_POLICY_CONTRACT_ID = origPolicy;
}

const total = passed + failures.length;
console.log(`admin-network-status: ${passed}/${total} passed`);
if (failures.length) {
  console.error("\nFailures:\n" + failures.join("\n"));
  process.exit(1);
}
