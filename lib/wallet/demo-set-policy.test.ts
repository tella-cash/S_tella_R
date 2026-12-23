/**
 * /demo wallet-signed set_policy tests (#102). Run with `pnpm test`. Exits
 * non-zero on failure.
 */

import {
  Account,
  Address,
  Asset,
  Contract,
  Keypair,
  Networks,
  Operation,
  TransactionBuilder,
  nativeToScVal,
  scValToNative,
  type Transaction,
  type xdr,
} from "@stellar/stellar-sdk";
import {
  MAX_HOLD_DURATION_SECS,
  buildDemoSetPolicyTx,
  parseDemoSetPolicyInput,
  parseSignedDemoSetPolicy,
  type DemoSetPolicyInput,
} from "./demo-set-policy";

const CONTRACT = "CCLQQY5T4EL4X63EBIYVU72Q4XW2WDNZGCVIUQW6PKPSNHDMU6YLGW4L";
const OTHER_CONTRACT = "CCNCWOFBLTFJALKCOLFWH2QHHQL7XH7FOVXQ7HGDWCE4L7WKZRUN3ATO";
const wallet = Keypair.random();
const owner = wallet.publicKey();

const FORM = {
  walletAddress: owner as unknown,
  maxSingleUsdc: "50" as unknown,
  dailyLimitUsdc: "200.5" as unknown,
  holdThresholdUsdc: "100" as unknown,
  holdDurationSecs: "86400" as unknown,
};

function input(): DemoSetPolicyInput {
  const parsed = parseDemoSetPolicyInput(FORM);
  if (!parsed.ok) throw new Error(parsed.error);
  return parsed.value;
}

const rejectsForm = (overrides: Partial<typeof FORM>) =>
  !parseDemoSetPolicyInput({ ...FORM, ...overrides }).ok;

const account = () => new Account(owner, "1");

function signed(tx: Transaction): string {
  tx.sign(wallet);
  return tx.toXDR();
}

function withOps(ops: xdr.Operation[], passphrase: string = Networks.TESTNET): string {
  const builder = new TransactionBuilder(account(), { fee: "100", networkPassphrase: passphrase });
  for (const op of ops) builder.addOperation(op);
  return signed(builder.setTimeout(180).build());
}

const policyCall = (contractId: string, method: string, policyOwner: string) =>
  new Contract(contractId).call(
    method,
    new Address(policyOwner).toScVal(),
    nativeToScVal(BigInt(1), { type: "i128" }),
    nativeToScVal(BigInt(1), { type: "i128" }),
    nativeToScVal(BigInt(0), { type: "i128" }),
    nativeToScVal(BigInt(0), { type: "u64" }),
    nativeToScVal(null),
  );

const refuses = (xdrText: string) => !parseSignedDemoSetPolicy(xdrText, CONTRACT).ok;

type Check = [string, () => boolean];

const CHECKS: Check[] = [
  [
    "form amounts become stroops",
    () => {
      const v = input();
      return (
        v.maxSingle === BigInt(500_000_000) &&
        v.dailyLimit === BigInt(2_005_000_000) &&
        v.holdThreshold === BigInt(1_000_000_000) &&
        v.holdDurationSecs === BigInt(86_400)
      );
    },
  ],
  ["zero caps are allowed", () => !rejectsForm({ maxSingleUsdc: "0", dailyLimitUsdc: 0 })],
  ["invalid owner is rejected", () => rejectsForm({ walletAddress: "GABC" })],
  ["missing owner is rejected", () => rejectsForm({ walletAddress: undefined })],
  ["negative amount is rejected", () => rejectsForm({ maxSingleUsdc: "-1" })],
  ["more than 7 decimals is rejected", () => rejectsForm({ dailyLimitUsdc: "1.00000001" })],
  ["empty amount is rejected", () => rejectsForm({ holdThresholdUsdc: "" })],
  ["amount above i128 is rejected", () => rejectsForm({ maxSingleUsdc: "9".repeat(40) })],
  ["empty hold duration is rejected", () => rejectsForm({ holdDurationSecs: " " })],
  ["missing hold duration is rejected", () => rejectsForm({ holdDurationSecs: null })],
  ["fractional hold duration is rejected", () => rejectsForm({ holdDurationSecs: "1.5" })],
  [
    "hold duration is capped like the contract",
    () =>
      !rejectsForm({ holdDurationSecs: MAX_HOLD_DURATION_SECS }) &&
      rejectsForm({ holdDurationSecs: MAX_HOLD_DURATION_SECS + 1 }),
  ],
  [
    "a hold threshold needs a duration",
    () =>
      rejectsForm({ holdDurationSecs: "0" }) &&
      !rejectsForm({ holdDurationSecs: "0", holdThresholdUsdc: "0" }),
  ],
  [
    "builds set_policy with the contract's argument order and types",
    () => {
      const tx = buildDemoSetPolicyTx(account(), CONTRACT, input());
      const op = tx.operations[0];
      if (op.type !== "invokeHostFunction" || op.func.type !== "hostFunctionTypeInvokeContract") {
        return false;
      }
      const { args } = op.func.invokeContract;
      const kinds = args.map((a) => a.type);
      return (
        tx.source === owner &&
        kinds.join() === "scvAddress,scvI128,scvI128,scvI128,scvU64,scvVoid" &&
        args.map((a) => String(scValToNative(a))).join() ===
          [owner, "500000000", "2005000000", "1000000000", "86400", "null"].join()
      );
    },
  ],
  [
    "accepts the signed transaction it built",
    () => !refuses(signed(buildDemoSetPolicyTx(account(), CONTRACT, input()))),
  ],
  [
    "refuses an unsigned transaction",
    () => refuses(buildDemoSetPolicyTx(account(), CONTRACT, input()).toXDR()),
  ],
  [
    "refuses a signature from another key",
    () => {
      const tx = buildDemoSetPolicyTx(account(), CONTRACT, input());
      tx.sign(Keypair.random());
      return refuses(tx.toXDR());
    },
  ],
  ["refuses garbage", () => refuses("not-xdr") && refuses("")],
  ["refuses another contract", () => refuses(withOps([policyCall(OTHER_CONTRACT, "set_policy", owner)]))],
  ["refuses another method", () => refuses(withOps([policyCall(CONTRACT, "set_guardian", owner)]))],
  [
    "refuses a policy owner other than the signer",
    () => refuses(withOps([policyCall(CONTRACT, "set_policy", Keypair.random().publicKey())])),
  ],
  [
    "refuses a payment",
    () =>
      refuses(
        withOps([Operation.payment({ destination: owner, asset: Asset.native(), amount: "1" })]),
      ),
  ],
  [
    "refuses a second operation",
    () =>
      refuses(
        withOps([
          Operation.payment({ destination: owner, asset: Asset.native(), amount: "1" }),
          Operation.payment({ destination: owner, asset: Asset.native(), amount: "1" }),
        ]),
      ),
  ],
  [
    "refuses a fee-bump envelope",
    () => {
      const inner = buildDemoSetPolicyTx(account(), CONTRACT, input());
      inner.sign(wallet);
      const bump = TransactionBuilder.buildFeeBumpTransaction(wallet, "200000", inner, Networks.TESTNET);
      bump.sign(wallet);
      return refuses(bump.toXDR());
    },
  ],
  [
    "refuses a transaction signed for another network",
    () => refuses(withOps([policyCall(CONTRACT, "set_policy", owner)], Networks.PUBLIC)),
  ],
];

let passed = 0;
const failures: string[] = [];

for (const [name, fn] of CHECKS) {
  if (fn()) passed++;
  else failures.push(`  ✗ ${name}`);
}

console.log(`demo-set-policy: ${passed}/${CHECKS.length} passed`);
if (failures.length) {
  console.error("\nFailures:\n" + failures.join("\n"));
  process.exit(1);
}
