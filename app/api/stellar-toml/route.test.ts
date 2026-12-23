import assert from "node:assert/strict";
import { Networks } from "@stellar/stellar-sdk";
import { GET } from "./route";

const TESTNET_ISSUER = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
const MAINNET_ISSUER = "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN";

const ENV_KEYS = ["STELLAR_NETWORK", "STELLAR_USDC_ISSUER", "STELLAR_USDC_CODE"];
const originalEnv = new Map(ENV_KEYS.map((key) => [key, process.env[key]]));

function setEnv(values: Record<string, string>) {
  for (const key of ENV_KEYS) delete process.env[key];
  Object.assign(process.env, values);
}

/**
 * Minimal reader for the flat `key=value` TOML this route emits. Every line
 * must be a comment, blank, a table header, or an assignment — anything else
 * fails the test rather than being skipped.
 */
function parseToml(body: string) {
  const tables: Record<string, Record<string, string>[]> = { root: [{}] };
  let current = tables.root[0];
  for (const line of body.split("\n")) {
    if (!line || line.startsWith("#")) continue;
    const header = line.match(/^\[\[?([A-Z_]+)\]\]?$/);
    if (header) {
      current = {};
      (tables[header[1]] ??= []).push(current);
      continue;
    }
    const pair = line.match(/^([A-Za-z_]+)=("[^"\\]*"|true|false|\d+)$/);
    assert.ok(pair, `unparseable TOML line: ${line}`);
    assert.ok(!(pair[1] in current), `duplicate key: ${pair[1]}`);
    current[pair[1]] = pair[2].replace(/^"|"$/g, "");
  }
  return tables;
}

async function fetchToml() {
  const response = await GET();
  return { response, toml: parseToml(await response.text()) };
}

async function main() {
  // 1. Status and SEP-1 headers
  {
    setEnv({ STELLAR_USDC_ISSUER: TESTNET_ISSUER });
    const { response, toml } = await fetchToml();

    assert.equal(response.status, 200);
    assert.equal(response.headers.get("access-control-allow-origin"), "*");
    assert.match(response.headers.get("content-type") ?? "", /^text\/plain\b/);
    assert.equal(toml.root[0].VERSION, "2.0.0");
    assert.ok(toml.DOCUMENTATION?.[0].ORG_NAME);
  }

  // 2. Passphrase and USDC block follow STELLAR_NETWORK
  for (const { network, passphrase, issuer, status } of [
    { network: "TESTNET", passphrase: Networks.TESTNET, issuer: TESTNET_ISSUER, status: "test" },
    { network: "PUBLIC", passphrase: Networks.PUBLIC, issuer: MAINNET_ISSUER, status: "live" },
  ]) {
    setEnv({ STELLAR_NETWORK: network, STELLAR_USDC_ISSUER: issuer });
    const { toml } = await fetchToml();

    assert.equal(toml.root[0].NETWORK_PASSPHRASE, passphrase);
    assert.equal(toml.CURRENCIES?.length, 1);
    assert.equal(toml.CURRENCIES[0].code, "USDC");
    assert.equal(toml.CURRENCIES[0].issuer, issuer);
    assert.equal(toml.CURRENCIES[0].status, status);
    assert.equal(toml.CURRENCIES[0].anchor_asset, "USD");
  }

  // 3. A missing or malformed issuer is never replaced with a guess
  for (const env of [{}, { STELLAR_USDC_ISSUER: "not-an-account" }]) {
    setEnv(env as Record<string, string>);
    const { response, toml } = await fetchToml();

    assert.equal(response.status, 200);
    assert.equal(toml.CURRENCIES, undefined);
  }
}

main()
  .then(() => console.log("[test] stellar-toml SEP-1 checks passed"))
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => {
    for (const [key, value] of originalEnv) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
