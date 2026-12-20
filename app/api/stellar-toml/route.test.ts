import assert from "node:assert/strict";
import { Networks } from "@stellar/stellar-sdk";
import { GET } from "./route";

const ENV_KEYS = [
  "STELLAR_NETWORK",
  "STELLAR_USDC_ISSUER",
  "STELLAR_USDC_CODE",
  "STELLAR_USDC_SAC_ADDRESS",
  "APP_BASE_URL",
] as const;

async function withEnv(
  overrides: Partial<Record<(typeof ENV_KEYS)[number], string | undefined>>,
  fn: () => Promise<void>,
) {
  const saved = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
  for (const [k, v] of Object.entries(overrides)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  try {
    await fn();
  } finally {
    for (const k of ENV_KEYS) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  }
}

async function run() {
  let passed = 0;

  // 1. Testnet default returns 200 OK, SEP-1 headers, Testnet passphrase, and Testnet Circle USDC issuer
  await withEnv(
    {
      STELLAR_NETWORK: undefined,
      STELLAR_USDC_ISSUER: undefined,
      STELLAR_USDC_CODE: undefined,
      STELLAR_USDC_SAC_ADDRESS: undefined,
      APP_BASE_URL: "https://tella.cash/",
    },
    async () => {
      const res = await GET();
      assert.equal(res.status, 200);
      assert.equal(res.headers.get("access-control-allow-origin"), "*");
      assert.ok(res.headers.get("content-type")?.startsWith("text/plain"));

      const toml = await res.text();
      assert.ok(toml.includes('VERSION="2.0.0"'));
      assert.ok(toml.includes(`NETWORK_PASSPHRASE="${Networks.TESTNET}"`));
      assert.ok(toml.includes('ORG_URL="https://tella.cash"'));
      assert.ok(toml.includes("[[CURRENCIES]]"));
      assert.ok(toml.includes('code="USDC"'));
      assert.ok(
        toml.includes(
          'issuer="GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5"',
        ),
      );
      assert.ok(
        toml.includes(
          'contract="CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA"',
        ),
      );
      passed += 1;
    },
  );

  // 2. PUBLIC network switches NETWORK_PASSPHRASE and Circle USDC issuer/SAC to Mainnet
  await withEnv(
    {
      STELLAR_NETWORK: "PUBLIC",
      STELLAR_USDC_ISSUER: undefined,
      STELLAR_USDC_CODE: undefined,
      STELLAR_USDC_SAC_ADDRESS: undefined,
    },
    async () => {
      const res = await GET();
      assert.equal(res.status, 200);
      assert.equal(res.headers.get("access-control-allow-origin"), "*");

      const toml = await res.text();
      assert.ok(toml.includes(`NETWORK_PASSPHRASE="${Networks.PUBLIC}"`));
      assert.ok(
        toml.includes(
          'issuer="GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN"',
        ),
      );
      assert.ok(
        toml.includes(
          'contract="CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75"',
        ),
      );
      passed += 1;
    },
  );

  // 3. Respects explicit STELLAR_USDC_ISSUER override when configured
  await withEnv(
    {
      STELLAR_NETWORK: "TESTNET",
      STELLAR_USDC_ISSUER: "GC4KBZJUQDIYHXU6X3TR5FURGOVZY67JWVH77A2SF3L5EEJ2GE3RQHOS",
    },
    async () => {
      const res = await GET();
      const toml = await res.text();
      assert.ok(
        toml.includes(
          'issuer="GC4KBZJUQDIYHXU6X3TR5FURGOVZY67JWVH77A2SF3L5EEJ2GE3RQHOS"',
        ),
      );
      passed += 1;
    },
  );

  console.log(`stellar-toml: ${passed}/${passed} passed`);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
