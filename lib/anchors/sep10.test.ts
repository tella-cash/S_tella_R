/**
 * SEP-1 discovery, SEP-10 verification/signing, and SEP-24 withdrawal adapter tests.
 * Runner-free — run with `pnpm test`. Exits non-zero on any failure.
 */

import {
  Account,
  BASE_FEE,
  Keypair,
  Networks,
  Operation,
  TransactionBuilder,
  WebAuth,
} from "@stellar/stellar-sdk";
import { encryptSecretKey } from "@/lib/wallet/secret-envelope";
import {
  AnchorError,
  STELLAR_TOML_MAX_SIZE,
  authenticateSep10,
  discoverAnchorToml,
  parseStellarToml,
  verifyAndSignSep10Challenge,
} from "./sep10";
import {
  assertSep24WithdrawSupported,
  createSep24WithdrawalSession,
  extractAnchorPayoutInstruction,
  getSep24Fee,
  getSep24Transaction,
} from "./sep24";

function makeJwt(expOffsetSeconds = 3600): string {
  const header = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url");
  const payload = Buffer.from(
    JSON.stringify({
      sub: "GCLIENT",
      exp: Math.floor(Date.now() / 1000) + expOffsetSeconds,
    }),
  ).toString("base64url");
  return `${header}.${payload}.sig`;
}

function makeSampleToml({
  network = Networks.TESTNET,
  signingKey,
  webAuthEndpoint = "https://auth.anchor.example.com/auth",
  transferServerSep24 = "https://api.anchor.example.com/sep24",
}: {
  network?: string;
  signingKey: string;
  webAuthEndpoint?: string;
  transferServerSep24?: string;
}): string {
  return [
    "# Anchor SEP-1 config",
    `VERSION = "2.0.0"`,
    `NETWORK_PASSPHRASE = "${network}"`,
    `WEB_AUTH_ENDPOINT = '${webAuthEndpoint}' # inline comment`,
    `TRANSFER_SERVER_SEP0024 = "${transferServerSep24}"`,
    `SIGNING_KEY = "${signingKey}"`,
    `ACCOUNTS = [`,
    `  "${signingKey}",`,
    `]`,
    "",
    "[DOCUMENTATION]",
    `ORG_NAME = "Test Anchor"`,
    `WEB_AUTH_ENDPOINT = "https://shadowed.invalid/should-not-override"`,
    "",
    "[[CURRENCIES]]",
    `code = "USDC"`,
  ].join("\n");
}

async function run() {
  let passed = 0;
  const failures: string[] = [];

  async function check(name: string, fn: () => Promise<boolean> | boolean) {
    try {
      const ok = await fn();
      if (ok) passed++;
      else failures.push(`  ✗ ${name}`);
    } catch (err) {
      failures.push(`  ✗ ${name} threw: ${(err as Error).message}`);
    }
  }

  async function expectsAnchorError(
    fn: () => Promise<unknown>,
    expectedCode?: AnchorError["code"],
  ): Promise<boolean> {
    try {
      await fn();
      return false;
    } catch (err) {
      if (!(err instanceof AnchorError)) return false;
      return expectedCode ? err.code === expectedCode : true;
    }
  }

  const serverKp = Keypair.random();
  const clientKp = Keypair.random();
  const otherServerKp = Keypair.random();
  const anchorDomain = "anchor.example.com";
  const webAuthHost = "auth.anchor.example.com";

  /* ---------- SEP-1 parseStellarToml & discoverAnchorToml ---------- */

  await check("parseStellarToml parses top-level endpoints and ignores nested sections", () => {
    const parsed = parseStellarToml(
      makeSampleToml({ signingKey: serverKp.publicKey() }),
    );
    return (
      parsed.WEB_AUTH_ENDPOINT === "https://auth.anchor.example.com/auth" &&
      parsed.TRANSFER_SERVER_SEP0024 === "https://api.anchor.example.com/sep24" &&
      parsed.SIGNING_KEY === serverKp.publicKey() &&
      parsed.NETWORK_PASSPHRASE === Networks.TESTNET
    );
  });

  await check("discoverAnchorToml discovers endpoints and SIGNING_KEY dynamically", async () => {
    let seenUrl = "";
    const fakeFetch: typeof fetch = async (input) => {
      seenUrl = String(input);
      return new Response(makeSampleToml({ signingKey: serverKp.publicKey() }), {
        status: 200,
      });
    };
    const cfg = await discoverAnchorToml({
      anchorDomain,
      expectedNetworkPassphrase: Networks.TESTNET,
      fetchImpl: fakeFetch,
    });
    return (
      seenUrl === "https://anchor.example.com/.well-known/stellar.toml" &&
      cfg.webAuthEndpoint === "https://auth.anchor.example.com/auth" &&
      cfg.transferServerSep24 === "https://api.anchor.example.com/sep24" &&
      cfg.signingKey === serverKp.publicKey()
    );
  });

  await check("discoverAnchorToml rejects invalid domain before fetching", async () => {
    let fetched = false;
    const ok = await expectsAnchorError(
      () =>
        discoverAnchorToml({
          anchorDomain: "https://anchor.example.com/evil",
          expectedNetworkPassphrase: Networks.TESTNET,
          fetchImpl: async () => {
            fetched = true;
            return new Response("", { status: 200 });
          },
        }),
      "INVALID_DOMAIN",
    );
    return ok && !fetched;
  });

  await check("discoverAnchorToml rejects NETWORK_PASSPHRASE mismatch", async () => {
    return expectsAnchorError(
      () =>
        discoverAnchorToml({
          anchorDomain,
          expectedNetworkPassphrase: Networks.PUBLIC,
          fetchImpl: async () =>
            new Response(
              makeSampleToml({
                network: Networks.TESTNET,
                signingKey: serverKp.publicKey(),
              }),
              { status: 200 },
            ),
        }),
      "NETWORK_MISMATCH",
    );
  });

  await check("discoverAnchorToml rejects HTTP endpoints unless allowHttp is true", async () => {
    return expectsAnchorError(
      () =>
        discoverAnchorToml({
          anchorDomain,
          expectedNetworkPassphrase: Networks.TESTNET,
          fetchImpl: async () =>
            new Response(
              makeSampleToml({
                signingKey: serverKp.publicKey(),
                webAuthEndpoint: "http://auth.anchor.example.com/auth",
              }),
              { status: 200 },
            ),
        }),
      "TOML_INVALID",
    );
  });

  await check("discoverAnchorToml rejects oversized stellar.toml", async () => {
    return expectsAnchorError(
      () =>
        discoverAnchorToml({
          anchorDomain,
          expectedNetworkPassphrase: Networks.TESTNET,
          fetchImpl: async () =>
            new Response("A".repeat(STELLAR_TOML_MAX_SIZE + 1), { status: 200 }),
        }),
      "TOML_TOO_LARGE",
    );
  });

  /* ---------- SEP-10 Challenge Verification ---------- */

  await check("verifyAndSignSep10Challenge verifies and signs valid challenge", async () => {
    const challengeXdr = WebAuth.buildChallengeTx(
      serverKp,
      clientKp.publicKey(),
      anchorDomain,
      300,
      Networks.TESTNET,
      webAuthHost,
    );
    const signedXdr = await verifyAndSignSep10Challenge({
      challengeXdr,
      serverSigningKey: serverKp.publicKey(),
      clientAccountId: clientKp.publicKey(),
      homeDomain: anchorDomain,
      webAuthDomain: webAuthHost,
      networkPassphrase: Networks.TESTNET,
      clientKeypair: clientKp,
    });
    const verifiedSigners = WebAuth.verifyChallengeTxSigners(
      signedXdr,
      serverKp.publicKey(),
      Networks.TESTNET,
      [clientKp.publicKey()],
      anchorDomain,
      webAuthHost,
    );
    return verifiedSigners.length === 1 && verifiedSigners[0] === clientKp.publicKey();
  });

  await check("verifyAndSignSep10Challenge supports envelope-encrypted secretCiphertext", async () => {
    const prevKey = process.env.STELLAR_WALLET_MASTER_KEY_V1;
    process.env.STELLAR_WALLET_MASTER_KEY_V1 = Buffer.alloc(32, 7).toString("base64");
    try {
      const ciphertext = encryptSecretKey(clientKp.secret());
      const challengeXdr = WebAuth.buildChallengeTx(
        serverKp,
        clientKp.publicKey(),
        anchorDomain,
        300,
        Networks.TESTNET,
        webAuthHost,
      );
      const signedXdr = await verifyAndSignSep10Challenge({
        challengeXdr,
        serverSigningKey: serverKp.publicKey(),
        clientAccountId: clientKp.publicKey(),
        homeDomain: anchorDomain,
        webAuthDomain: webAuthHost,
        networkPassphrase: Networks.TESTNET,
        secretCiphertext: ciphertext,
      });
      const verifiedSigners = WebAuth.verifyChallengeTxSigners(
        signedXdr,
        serverKp.publicKey(),
        Networks.TESTNET,
        [clientKp.publicKey()],
        anchorDomain,
        webAuthHost,
      );
      return verifiedSigners[0] === clientKp.publicKey();
    } finally {
      if (prevKey === undefined) delete process.env.STELLAR_WALLET_MASTER_KEY_V1;
      else process.env.STELLAR_WALLET_MASTER_KEY_V1 = prevKey;
    }
  });

  await check("rejects challenge built for wrong network passphrase without signing", async () => {
    let signed = false;
    const challengeXdr = WebAuth.buildChallengeTx(
      serverKp,
      clientKp.publicKey(),
      anchorDomain,
      300,
      Networks.PUBLIC,
      webAuthHost,
    );
    const ok = await expectsAnchorError(
      () =>
        verifyAndSignSep10Challenge({
          challengeXdr,
          serverSigningKey: serverKp.publicKey(),
          clientAccountId: clientKp.publicKey(),
          homeDomain: anchorDomain,
          webAuthDomain: webAuthHost,
          networkPassphrase: Networks.TESTNET,
          signChallenge: () => {
            signed = true;
          },
        }),
      "INVALID_CHALLENGE",
    );
    return ok && !signed;
  });

  await check("rejects challenge with mismatched manageData home domain without signing", async () => {
    let signed = false;
    const challengeXdr = WebAuth.buildChallengeTx(
      serverKp,
      clientKp.publicKey(),
      "evil-phishing.example.com",
      300,
      Networks.TESTNET,
      webAuthHost,
    );
    const ok = await expectsAnchorError(
      () =>
        verifyAndSignSep10Challenge({
          challengeXdr,
          serverSigningKey: serverKp.publicKey(),
          clientAccountId: clientKp.publicKey(),
          homeDomain: anchorDomain,
          webAuthDomain: webAuthHost,
          networkPassphrase: Networks.TESTNET,
          signChallenge: () => {
            signed = true;
          },
        }),
      "INVALID_CHALLENGE",
    );
    return ok && !signed;
  });

  await check("rejects challenge with mismatched web_auth_domain without signing", async () => {
    let signed = false;
    const challengeXdr = WebAuth.buildChallengeTx(
      serverKp,
      clientKp.publicKey(),
      anchorDomain,
      300,
      Networks.TESTNET,
      "rogue.anchor.example.com",
    );
    const ok = await expectsAnchorError(
      () =>
        verifyAndSignSep10Challenge({
          challengeXdr,
          serverSigningKey: serverKp.publicKey(),
          clientAccountId: clientKp.publicKey(),
          homeDomain: anchorDomain,
          webAuthDomain: webAuthHost,
          networkPassphrase: Networks.TESTNET,
          signChallenge: () => {
            signed = true;
          },
        }),
      "INVALID_CHALLENGE",
    );
    return ok && !signed;
  });

  await check("rejects challenge signed by untrusted server keypair", async () => {
    let signed = false;
    const challengeXdr = WebAuth.buildChallengeTx(
      otherServerKp,
      clientKp.publicKey(),
      anchorDomain,
      300,
      Networks.TESTNET,
      webAuthHost,
    );
    const ok = await expectsAnchorError(
      () =>
        verifyAndSignSep10Challenge({
          challengeXdr,
          serverSigningKey: serverKp.publicKey(),
          clientAccountId: clientKp.publicKey(),
          homeDomain: anchorDomain,
          webAuthDomain: webAuthHost,
          networkPassphrase: Networks.TESTNET,
          signChallenge: () => {
            signed = true;
          },
        }),
      "INVALID_CHALLENGE",
    );
    return ok && !signed;
  });

  await check("rejects challenge for a different clientAccountID", async () => {
    const otherClient = Keypair.random();
    const challengeXdr = WebAuth.buildChallengeTx(
      serverKp,
      otherClient.publicKey(),
      anchorDomain,
      300,
      Networks.TESTNET,
      webAuthHost,
    );
    return expectsAnchorError(
      () =>
        verifyAndSignSep10Challenge({
          challengeXdr,
          serverSigningKey: serverKp.publicKey(),
          clientAccountId: clientKp.publicKey(),
          homeDomain: anchorDomain,
          webAuthDomain: webAuthHost,
          networkPassphrase: Networks.TESTNET,
          clientKeypair: clientKp,
        }),
      "INVALID_CHALLENGE",
    );
  });

  await check("rejects challenge carrying non-zero sequence number", async () => {
    const forgedAccount = new Account(serverKp.publicKey(), "42");
    const forgedTx = new TransactionBuilder(forgedAccount, {
      fee: BASE_FEE,
      networkPassphrase: Networks.TESTNET,
      timebounds: {
        minTime: Math.floor(Date.now() / 1000),
        maxTime: Math.floor(Date.now() / 1000) + 300,
      },
    })
      .addOperation(
        Operation.manageData({
          name: `${anchorDomain} auth`,
          value: Buffer.alloc(48, 1).toString("base64"),
          source: clientKp.publicKey(),
        }),
      )
      .build();
    forgedTx.sign(serverKp);
    return expectsAnchorError(
      () =>
        verifyAndSignSep10Challenge({
          challengeXdr: forgedTx.toEnvelope().toXDR("base64"),
          serverSigningKey: serverKp.publicKey(),
          clientAccountId: clientKp.publicKey(),
          homeDomain: anchorDomain,
          webAuthDomain: webAuthHost,
          networkPassphrase: Networks.TESTNET,
          clientKeypair: clientKp,
        }),
      "INVALID_CHALLENGE",
    );
  });

  /* ---------- Full SEP-10 Auth + SEP-24 Off-Ramp Flow ---------- */

  await check("authenticateSep10 completes SEP-1 -> GET /auth -> verify/sign -> POST /auth", async () => {
    const jwt = makeJwt(3600);
    const challengeXdr = WebAuth.buildChallengeTx(
      serverKp,
      clientKp.publicKey(),
      anchorDomain,
      300,
      Networks.TESTNET,
      webAuthHost,
    );

    const fakeFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      if (url === "https://anchor.example.com/.well-known/stellar.toml") {
        return new Response(makeSampleToml({ signingKey: serverKp.publicKey() }), {
          status: 200,
        });
      }
      if (url.startsWith("https://auth.anchor.example.com/auth?")) {
        return new Response(
          JSON.stringify({
            transaction: challengeXdr,
            network_passphrase: Networks.TESTNET,
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url === "https://auth.anchor.example.com/auth" && init?.method === "POST") {
        const body = JSON.parse(String(init.body)) as { transaction: string };
        WebAuth.verifyChallengeTxSigners(
          body.transaction,
          serverKp.publicKey(),
          Networks.TESTNET,
          [clientKp.publicKey()],
          anchorDomain,
          webAuthHost,
        );
        return new Response(JSON.stringify({ token: jwt }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response("Not Found", { status: 404 });
    };

    const res = await authenticateSep10({
      anchorDomain,
      clientKeypair: clientKp,
      networkPassphrase: Networks.TESTNET,
      fetchImpl: fakeFetch,
    });
    return (
      res.token === jwt &&
      res.expiresAt !== null &&
      res.anchorConfig.transferServerSep24 === "https://api.anchor.example.com/sep24"
    );
  });

  await check("authenticateSep10 rejects expired JWT from anchor", async () => {
    const expiredJwt = makeJwt(-60);
    const challengeXdr = WebAuth.buildChallengeTx(
      serverKp,
      clientKp.publicKey(),
      anchorDomain,
      300,
      Networks.TESTNET,
      webAuthHost,
    );
    const fakeFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      if (url.endsWith("/stellar.toml")) {
        return new Response(makeSampleToml({ signingKey: serverKp.publicKey() }), { status: 200 });
      }
      if (url.includes("/auth?")) {
        return new Response(JSON.stringify({ transaction: challengeXdr }), { status: 200 });
      }
      if (init?.method === "POST") {
        return new Response(JSON.stringify({ token: expiredJwt }), { status: 200 });
      }
      return new Response("Not Found", { status: 404 });
    };
    return expectsAnchorError(
      () =>
        authenticateSep10({
          anchorDomain,
          clientKeypair: clientKp,
          networkPassphrase: Networks.TESTNET,
          fetchImpl: fakeFetch,
        }),
      "AUTH_SUBMIT_FAILED",
    );
  });

  await check("createSep24WithdrawalSession returns live interactive URL using SEP-10 JWT", async () => {
    const jwt = makeJwt(3600);
    const challengeXdr = WebAuth.buildChallengeTx(
      serverKp,
      clientKp.publicKey(),
      anchorDomain,
      300,
      Networks.TESTNET,
      webAuthHost,
    );
    let seenWithdrawAuth = "";
    let seenWithdrawBody: Record<string, unknown> = {};

    const fakeFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      if (url.endsWith("/stellar.toml")) {
        return new Response(makeSampleToml({ signingKey: serverKp.publicKey() }), { status: 200 });
      }
      if (url.includes("/auth?")) {
        return new Response(JSON.stringify({ transaction: challengeXdr }), { status: 200 });
      }
      if (url === "https://auth.anchor.example.com/auth" && init?.method === "POST") {
        return new Response(JSON.stringify({ token: jwt }), { status: 200 });
      }
      if (url === "https://api.anchor.example.com/sep24/info") {
        return new Response(
          JSON.stringify({
            withdraw: {
              USDC: {
                enabled: true,
                min_amount: 5,
                max_amount: 5000,
                fee_percent: 0.5,
              },
            },
          }),
          { status: 200 },
        );
      }
      if (
        url === "https://api.anchor.example.com/sep24/transactions/withdraw/interactive" &&
        init?.method === "POST"
      ) {
        seenWithdrawAuth = (init.headers as Record<string, string>).Authorization ?? "";
        seenWithdrawBody = JSON.parse(String(init.body)) as Record<string, unknown>;
        return new Response(
          JSON.stringify({
            type: "interactive_customer_info_needed",
            url: "https://anchor.example.com/sep24/ui?tx=wd-123",
            id: "wd-123",
          }),
          { status: 200 },
        );
      }
      return new Response("Not Found", { status: 404 });
    };

    const session = await createSep24WithdrawalSession({
      anchorDomain,
      assetCode: "USDC",
      amount: "25",
      clientKeypair: clientKp,
      networkPassphrase: Networks.TESTNET,
      fetchImpl: fakeFetch,
    });

    return (
      session.transactionId === "wd-123" &&
      session.interactiveUrl === "https://anchor.example.com/sep24/ui?tx=wd-123" &&
      session.assetInfo.min_amount === 5 &&
      seenWithdrawAuth === `Bearer ${jwt}` &&
      seenWithdrawBody.asset_code === "USDC" &&
      seenWithdrawBody.amount === "25" &&
      seenWithdrawBody.account === clientKp.publicKey()
    );
  });

  await check("assertSep24WithdrawSupported fails closed when asset disabled or out of bounds", () => {
    const info = {
      withdraw: {
        USDC: { enabled: true, min_amount: 10, max_amount: 1000 },
        EURC: { enabled: false },
      },
    };
    let threwDisabled = false;
    let threwMin = false;
    let threwMax = false;
    try {
      assertSep24WithdrawSupported(info, "EURC", 50);
    } catch {
      threwDisabled = true;
    }
    try {
      assertSep24WithdrawSupported(info, "USDC", 5);
    } catch {
      threwMin = true;
    }
    try {
      assertSep24WithdrawSupported(info, "USDC", 2000);
    } catch {
      threwMax = true;
    }
    return threwDisabled && threwMin && threwMax;
  });

  await check("getSep24Fee queries live /fee endpoint", async () => {
    let seenUrl = "";
    const feeRes = await getSep24Fee({
      transferServerSep24: "https://api.anchor.example.com/sep24",
      operation: "withdraw",
      assetCode: "USDC",
      amount: "100",
      type: "bank_account",
      fetchImpl: async (input) => {
        seenUrl = String(input);
        return new Response(JSON.stringify({ fee: 1.25 }), { status: 200 });
      },
    });
    return (
      feeRes.fee === 1.25 &&
      seenUrl.includes("operation=withdraw") &&
      seenUrl.includes("asset_code=USDC") &&
      seenUrl.includes("amount=100") &&
      seenUrl.includes("type=bank_account")
    );
  });

  await check("getSep24Transaction + extractAnchorPayoutInstruction reads live payout details", async () => {
    const anchorVault = Keypair.random().publicKey();
    const tx = await getSep24Transaction({
      transferServerSep24: "https://api.anchor.example.com/sep24",
      token: makeJwt(3600),
      id: "wd-123",
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            transaction: {
              id: "wd-123",
              kind: "withdrawal",
              status: "pending_user_transfer_start",
              amount_in: "25.00",
              amount_in_asset: "stellar:USDC:GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN",
              amount_out: "41250.00",
              amount_out_asset: "iso4217:NGN",
              amount_fee: "0.50",
              withdraw_anchor_account: anchorVault,
              withdraw_memo: "987654321",
              withdraw_memo_type: "id",
            },
          }),
          { status: 200 },
        ),
    });

    const payout = extractAnchorPayoutInstruction(tx);
    return (
      payout.transactionId === "wd-123" &&
      payout.destinationAddress === anchorVault &&
      payout.memo === "987654321" &&
      payout.memoType === "id" &&
      payout.amountOut === "41250.00" &&
      payout.amountOutAsset === "iso4217:NGN"
    );
  });

  await check("extractAnchorPayoutInstruction fails closed on missing memo_type or invalid address", () => {
    let threwInvalidAddress = false;
    let threwMemoMismatch = false;

    try {
      extractAnchorPayoutInstruction({
        id: "wd-bad-1",
        kind: "withdrawal",
        status: "pending_user_transfer_start",
        withdraw_anchor_account: "NOT_A_STELLAR_KEY",
      });
    } catch {
      threwInvalidAddress = true;
    }

    try {
      extractAnchorPayoutInstruction({
        id: "wd-bad-2",
        kind: "withdrawal",
        status: "pending_user_transfer_start",
        withdraw_anchor_account: Keypair.random().publicKey(),
        withdraw_memo: "12345",
      });
    } catch {
      threwMemoMismatch = true;
    }

    return threwInvalidAddress && threwMemoMismatch;
  });

  const total = passed + failures.length;
  console.log(`sep10: ${passed}/${total} passed`);
  if (failures.length) {
    console.error("\nFailures:\n" + failures.join("\n"));
    process.exit(1);
  }
}

run();
