import {
  Address,
  Contract,
  StrKey,
  nativeToScVal,
  xdr,
} from "@stellar/stellar-sdk";

/**
 * Browser-safe Protocol 30 / CAP-71 `authorize_delegate` builder & XDR preview
 * helpers matching `contracts/tella-policy/src/lib.rs`.
 */

export const MAX_DELEGATE_ALLOWED_RECIPIENTS = 10;

export interface DelegatePolicyInput {
  contractId: string;
  ownerAddress: string;
  delegateAddress: string;
  maxSingleUsdc: string;
  dailyLimitUsdc: string;
  /** Unix timestamp in seconds, or 0 for no expiry. */
  expiresAtUnix: number;
  allowedRecipients: string[];
}

export interface DelegatePolicyArgPreview {
  name: string;
  sorobanType: string;
  displayValue: string;
  xdrBase64: string;
}

export interface AuthorizeDelegatePreview {
  ok: true;
  method: "authorize_delegate";
  contractId: string;
  args: DelegatePolicyArgPreview[];
  operationXdrBase64: string;
  cliCommand: string;
  invariants: string[];
}

export interface AuthorizeDelegateValidationError {
  ok: false;
  errors: string[];
}

function parsePositiveUsdcToStroops(raw: string, fieldLabel: string): bigint | string {
  const trimmed = raw.trim();
  if (!/^\d+(?:\.\d{1,7})?$/.test(trimmed)) {
    return `${fieldLabel} must be a positive USDC number with up to 7 decimal places.`;
  }
  const [whole, frac = ""] = trimmed.split(".");
  const stroops = BigInt(whole) * BigInt(10_000_000) + BigInt(frac.padEnd(7, "0"));
  if (stroops <= BigInt(0)) {
    return `${fieldLabel} must be greater than 0 USDC.`;
  }
  return stroops;
}

export function buildAuthorizeDelegatePreview(
  input: DelegatePolicyInput,
  nowUnix: number = Math.floor(Date.now() / 1000),
): AuthorizeDelegatePreview | AuthorizeDelegateValidationError {
  const errors: string[] = [];

  const contractId = input.contractId.trim();
  const ownerAddress = input.ownerAddress.trim();
  const delegateAddress = input.delegateAddress.trim();

  if (!StrKey.isValidContract(contractId)) {
    errors.push("Policy contract ID must be a valid Stellar contract address (C...).");
  }
  if (!StrKey.isValidEd25519PublicKey(ownerAddress)) {
    errors.push("Owner address must be a valid Stellar public key (G...).");
  }
  if (!StrKey.isValidEd25519PublicKey(delegateAddress)) {
    errors.push("Delegate address must be a valid Stellar public key (G...).");
  }
  if (
    StrKey.isValidEd25519PublicKey(ownerAddress) &&
    StrKey.isValidEd25519PublicKey(delegateAddress) &&
    ownerAddress === delegateAddress
  ) {
    errors.push("Delegate address must be distinct from the owner address.");
  }

  const maxSingle = parsePositiveUsdcToStroops(input.maxSingleUsdc, "Single-tx cap");
  if (typeof maxSingle === "string") errors.push(maxSingle);

  const dailyLimit = parsePositiveUsdcToStroops(input.dailyLimitUsdc, "24h daily cap");
  if (typeof dailyLimit === "string") errors.push(dailyLimit);

  if (
    typeof maxSingle === "bigint" &&
    typeof dailyLimit === "bigint" &&
    maxSingle > dailyLimit
  ) {
    errors.push("Single-tx cap cannot exceed the 24h daily cap.");
  }

  if (
    !Number.isInteger(input.expiresAtUnix) ||
    input.expiresAtUnix < 0 ||
    (input.expiresAtUnix > 0 && input.expiresAtUnix <= nowUnix)
  ) {
    errors.push("Expiry must be 0 (no expiry) or a future Unix timestamp.");
  }

  const normalizedRecipients = input.allowedRecipients
    .map((r) => r.trim())
    .filter(Boolean);

  if (normalizedRecipients.length > MAX_DELEGATE_ALLOWED_RECIPIENTS) {
    errors.push(
      `Allowlist cannot exceed the on-chain ceiling of ${MAX_DELEGATE_ALLOWED_RECIPIENTS} recipients.`,
    );
  }

  const seenRecipients = new Set<string>();
  for (const recipient of normalizedRecipients) {
    if (!StrKey.isValidEd25519PublicKey(recipient)) {
      errors.push(`Allowlist entry "${recipient.slice(0, 16)}…" is not a valid Stellar G... address.`);
    } else if (seenRecipients.has(recipient)) {
      errors.push(`Duplicate recipient in allowlist: ${recipient.slice(0, 10)}…`);
    } else {
      seenRecipients.add(recipient);
    }
  }

  if (errors.length > 0 || typeof maxSingle !== "bigint" || typeof dailyLimit !== "bigint") {
    return { ok: false, errors };
  }

  const ownerScVal = new Address(ownerAddress).toScVal();
  const delegateScVal = new Address(delegateAddress).toScVal();
  const maxSingleScVal = nativeToScVal(maxSingle, { type: "i128" });
  const dailyLimitScVal = nativeToScVal(dailyLimit, { type: "i128" });
  const expiresAtScVal = nativeToScVal(BigInt(input.expiresAtUnix), { type: "u64" });
  const recipientsScVal = xdr.ScVal.scvVec(
    normalizedRecipients.map((r) => new Address(r).toScVal()),
  );

  const contract = new Contract(contractId);
  const op = contract.call(
    "authorize_delegate",
    ownerScVal,
    delegateScVal,
    maxSingleScVal,
    dailyLimitScVal,
    expiresAtScVal,
    recipientsScVal,
  );

  const recipientsJson = JSON.stringify(normalizedRecipients);
  const cliCommand = [
    "stellar contract invoke \\",
    `  --id ${contractId} \\`,
    "  --network testnet \\",
    "  -- authorize_delegate \\",
    `  --owner ${ownerAddress} \\`,
    `  --delegate ${delegateAddress} \\`,
    `  --max_single ${maxSingle.toString()} \\`,
    `  --daily_limit ${dailyLimit.toString()} \\`,
    `  --expires_at ${input.expiresAtUnix} \\`,
    `  --allowed_recipients '${recipientsJson}'`,
  ].join("\n");

  return {
    ok: true,
    method: "authorize_delegate",
    contractId,
    args: [
      {
        name: "owner",
        sorobanType: "Address",
        displayValue: ownerAddress,
        xdrBase64: ownerScVal.toXDR("base64"),
      },
      {
        name: "delegate",
        sorobanType: "Address",
        displayValue: delegateAddress,
        xdrBase64: delegateScVal.toXDR("base64"),
      },
      {
        name: "max_single",
        sorobanType: "i128 (stroops)",
        displayValue: `${input.maxSingleUsdc.trim()} USDC (${maxSingle.toString()} stroops)`,
        xdrBase64: maxSingleScVal.toXDR("base64"),
      },
      {
        name: "daily_limit",
        sorobanType: "i128 (stroops)",
        displayValue: `${input.dailyLimitUsdc.trim()} USDC (${dailyLimit.toString()} stroops)`,
        xdrBase64: dailyLimitScVal.toXDR("base64"),
      },
      {
        name: "expires_at",
        sorobanType: "u64 (unix secs)",
        displayValue:
          input.expiresAtUnix === 0
            ? "0 (no automatic expiry)"
            : `${input.expiresAtUnix} (${new Date(input.expiresAtUnix * 1000).toISOString()})`,
        xdrBase64: expiresAtScVal.toXDR("base64"),
      },
      {
        name: "allowed_recipients",
        sorobanType: `Vec<Address> (${normalizedRecipients.length}/${MAX_DELEGATE_ALLOWED_RECIPIENTS})`,
        displayValue:
          normalizedRecipients.length === 0
            ? "[] (any recipient within caps)"
            : normalizedRecipients.join(", "),
        xdrBase64: recipientsScVal.toXDR("base64"),
      },
    ],
    operationXdrBase64: op.toXDR("base64"),
    cliCommand,
    invariants: [
      "owner.require_auth() — only the wallet owner can authorize or revoke a delegate",
      `max_single (${input.maxSingleUsdc.trim()} USDC) ≤ daily_limit (${input.dailyLimitUsdc.trim()} USDC) enforced on-chain`,
      `allowed_recipients (${normalizedRecipients.length}/${MAX_DELEGATE_ALLOWED_RECIPIENTS}) respects MAX_ALLOWED_RECIPIENTS = ${MAX_DELEGATE_ALLOWED_RECIPIENTS}`,
      input.expiresAtUnix > 0
        ? `expires_at > ledger.timestamp() auto-revokes delegate after ${new Date(input.expiresAtUnix * 1000).toISOString()}`
        : "expires_at = 0 remains active until owner calls revoke_delegate or freeze",
      "Delegate cannot modify SpendPolicy, raise limits, or unfreeze a frozen owner",
    ],
  };
}
