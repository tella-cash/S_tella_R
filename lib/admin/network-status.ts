import { getPolicyContractId } from "@/lib/wallet/policy-contract";
import { isMainnet, stellarNetwork, type StellarNetwork } from "@/lib/wallet/network";

export interface AdminNetworkStatus {
  network: StellarNetwork;
  badgeLabel: "Mainnet" | "Testnet MVP";
  isMainnet: boolean;
  policyContract: {
    contractId: string | null;
    status: "deployed" | "pending_deploy";
    explorerUrl: string | null;
  };
}

/** StellarExpert contract page URL for the active Stellar network. */
export function explorerContractUrl(contractId: string): string {
  const networkSlug = isMainnet() ? "public" : "testnet";
  return `https://stellar.expert/explorer/${networkSlug}/contract/${contractId}`;
}

/**
 * Resolves the active Stellar network badge and `tella-policy` contract
 * deployment status for `/admin` and `/api/admin/stats`.
 */
export function getAdminNetworkStatus(deps?: {
  resolveContractId?: () => string | null;
}): AdminNetworkStatus {
  const network = stellarNetwork();
  const mainnet = isMainnet();
  let contractId: string | null = null;
  try {
    contractId = (deps?.resolveContractId ?? getPolicyContractId)();
  } catch {
    contractId = null;
  }

  return {
    network,
    badgeLabel: mainnet ? "Mainnet" : "Testnet MVP",
    isMainnet: mainnet,
    policyContract: {
      contractId,
      status: contractId ? "deployed" : "pending_deploy",
      explorerUrl: contractId ? explorerContractUrl(contractId) : null,
    },
  };
}
