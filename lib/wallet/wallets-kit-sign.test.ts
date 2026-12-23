/**
 * wallets-kit signing tests (#101). Runner-free — run with `pnpm test`.
 * Exits non-zero on any failure. Wallet APIs are stubbed on globalThis.window.
 */

import {
  PUBLIC_PASSPHRASE,
  TESTNET_PASSPHRASE,
  WalletSignError,
  isUserRejection,
  normalizeSignedXdr,
  signTransactionXdr,
  toWalletSignError,
} from "./wallets-kit";

const XDR = "AAAAAgAAAAB...unsigned";
const SIGNED = "AAAAAgAAAAB...signed";
const g = globalThis as unknown as { window?: Record<string, unknown> };

async function withWindow<T>(win: Record<string, unknown>, fn: () => Promise<T>): Promise<T> {
  const prev = g.window;
  g.window = win;
  try {
    return await fn();
  } finally {
    if (prev === undefined) delete g.window;
    else g.window = prev;
  }
}

async function rejectsWith(p: Promise<unknown>, code: string): Promise<WalletSignError | null> {
  try {
    await p;
    return null;
  } catch (err) {
    return err instanceof WalletSignError && err.code === code ? err : null;
  }
}

type Check = [string, () => Promise<boolean> | boolean];

const CHECKS: Check[] = [
  ["normalizes Varial v2 objects, legacy strings and snap variants", () =>
    normalizeSignedXdr({ signedTxXdr: SIGNED }) === SIGNED &&
    normalizeSignedXdr(` ${SIGNED} `) === SIGNED &&
    normalizeSignedXdr({ signedXdr: SIGNED }) === SIGNED &&
    normalizeSignedXdr({ xdr: SIGNED }) === SIGNED],
  ["an error field or a missing XDR throws", () => {
    const throws = (v: unknown) => {
      try {
        normalizeSignedXdr(v);
        return false;
      } catch {
        return true;
      }
    };
    return throws({ signedTxXdr: "", error: "User declined access" }) &&
      throws({ error: { message: "bad" } }) && throws("") && throws(null) && throws({});
  }],
  ["recognises rejections from each wallet", () =>
    isUserRejection({ code: 4001, message: "x" }) &&
    isUserRejection(new Error("User declined access")) &&
    isUserRejection(new Error("Request rejected by user")) &&
    isUserRejection("Transaction cancelled") &&
    !isUserRejection(new Error("tx_bad_seq")) &&
    !isUserRejection(undefined)],
  ["rejection gets a friendly message naming the wallet", () => {
    const e = toWalletSignError("varial", new Error("User declined access"));
    return e.code === "rejected" && e.message.includes("Varial") && e.message.includes("Nothing was submitted");
  }],
  ["Varial: passes XDR, passphrase and address and returns the v2 signedTxXdr", async () => {
    const calls: unknown[] = [];
    const out = await withWindow(
      { freighterApi: { signTransaction: async (x: string, o: unknown) => (calls.push([x, o]), { signedTxXdr: SIGNED }) } },
      () => signTransactionXdr("varial", XDR, TESTNET_PASSPHRASE, { address: "GABC" }),
    );
    return out === SIGNED &&
      JSON.stringify(calls) === JSON.stringify([[XDR, { networkPassphrase: TESTNET_PASSPHRASE, address: "GABC" }]]);
  }],
  ["Varial: an error field in the response surfaces as rejected", async () =>
    Boolean(await withWindow(
      { varial: { signTransaction: async () => ({ signedTxXdr: "", error: "User declined access" }) } },
      () => rejectsWith(signTransactionXdr("varial", XDR, TESTNET_PASSPHRASE), "rejected"),
    ))],
  ["MetaMask: invokes the snap with the mapped network and maps code 4001 to rejected", async () => {
    const requests: Array<{ method: string; params?: unknown }> = [];
    const ok = await withWindow(
      { ethereum: { request: async (a: { method: string; params?: unknown }) => (requests.push(a), { signedTxXdr: SIGNED }) } },
      () => signTransactionXdr("metamask-stellar", XDR, PUBLIC_PASSPHRASE),
    );
    const params = requests[0]?.params as { request: { method: string; params: { network: string; transaction: string } } };
    const rejected = await withWindow(
      { ethereum: { request: async () => { throw Object.assign(new Error("denied"), { code: 4001 }); } } },
      () => rejectsWith(signTransactionXdr("metamask-stellar", XDR, TESTNET_PASSPHRASE), "rejected"),
    );
    return ok === SIGNED && requests[0]?.method === "wallet_invokeSnap" &&
      params.request.method === "signTransaction" && params.request.params.network === "mainnet" &&
      params.request.params.transaction === XDR && Boolean(rejected);
  }],
  ["LOBSTR: returns its legacy string response", async () =>
    (await withWindow({ lobstrSigner: { signTransaction: async () => SIGNED } }, () =>
      signTransactionXdr("lobstr", XDR, TESTNET_PASSPHRASE),
    )) === SIGNED],
  ["missing wallets are unavailable, passkey demo is unsupported, empty XDR fails", async () =>
    Boolean(await withWindow({}, () => rejectsWith(signTransactionXdr("varial", XDR, TESTNET_PASSPHRASE), "unavailable"))) &&
    Boolean(await withWindow({}, () => rejectsWith(signTransactionXdr("metamask-stellar", XDR, TESTNET_PASSPHRASE), "unavailable"))) &&
    Boolean(await withWindow({}, () => rejectsWith(signTransactionXdr("lobstr", XDR, TESTNET_PASSPHRASE), "unavailable"))) &&
    Boolean(await rejectsWith(signTransactionXdr("passkey-demo", XDR, TESTNET_PASSPHRASE), "unsupported")) &&
    Boolean(await rejectsWith(signTransactionXdr("varial", "  ", TESTNET_PASSPHRASE), "failed"))],
  ["other wallet failures are wrapped as failed with the wallet's detail", async () => {
    const e = await withWindow({ lobstrSigner: { signTransaction: async () => { throw new Error("tx_bad_seq"); } } }, () =>
      rejectsWith(signTransactionXdr("lobstr", XDR, TESTNET_PASSPHRASE), "failed"),
    );
    return Boolean(e?.message.includes("tx_bad_seq"));
  }],
];

(async () => {
  let passed = 0;
  const failures: string[] = [];
  for (const [name, check] of CHECKS) {
    try {
      if (await check()) passed++;
      else failures.push(`  ✗ ${name}`);
    } catch (err) {
      failures.push(`  ✗ ${name} threw: ${(err as Error).message}`);
    }
  }
  console.log(`wallets-kit: ${passed}/${CHECKS.length} passed`);
  if (failures.length) {
    console.error("\nFailures:\n" + failures.join("\n"));
    process.exit(1);
  }
})();
