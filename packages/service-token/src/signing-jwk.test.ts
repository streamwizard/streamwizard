import { describe, expect, test } from "bun:test";
import { calculateJwkThumbprint, exportJWK, generateKeyPair } from "jose";
import { z } from "zod";
import { isServiceSigningJwk, parseServiceSigningJwk, serviceSigningJwkEnv } from "./signing-jwk";

async function signingJwk(extra: Record<string, unknown> = {}) {
  const { privateKey, publicKey } = await generateKeyPair("EdDSA", { crv: "Ed25519", extractable: true });
  const pub = await exportJWK(publicKey);
  const kid = await calculateJwkThumbprint(pub);
  return { priv: { ...(await exportJWK(privateKey)), kid, alg: "EdDSA", svc: "web-admin", ...extra }, pub: { ...pub, kid } };
}

describe("parseServiceSigningJwk", () => {
  test("accepts an Ed25519 private JWK with a kid and a known svc", async () => {
    const { priv } = await signingJwk();
    expect(parseServiceSigningJwk(JSON.stringify(priv))).toEqual(priv as never);
    expect(isServiceSigningJwk(JSON.stringify(priv))).toBe(true);
  });

  test("refuses a public key, an unknown or missing svc, a missing kid, and non-JSON", async () => {
    const { priv, pub } = await signingJwk();
    expect(isServiceSigningJwk(JSON.stringify({ ...pub, svc: "web-admin" }))).toBe(false);
    expect(isServiceSigningJwk(JSON.stringify({ ...priv, svc: "ws-server" }))).toBe(false);
    expect(isServiceSigningJwk(JSON.stringify({ ...priv, svc: undefined }))).toBe(false);
    expect(isServiceSigningJwk(JSON.stringify({ ...priv, kid: "" }))).toBe(false);
    expect(isServiceSigningJwk(JSON.stringify({ ...priv, crv: "P-256" }))).toBe(false);
    expect(isServiceSigningJwk("not json")).toBe(false);
    expect(isServiceSigningJwk("null")).toBe(false);
    expect(isServiceSigningJwk('"a string"')).toBe(false);
  });
});

describe("serviceSigningJwkEnv", () => {
  const parse = (environment: string | undefined, env: Record<string, string>) =>
    z.object({ WS_SERVICE_SIGNING_JWK: serviceSigningJwkEnv(environment) }).safeParse(env);

  test("a missing key only fails in production", () => {
    const production = parse("production", {});
    expect(production.success).toBe(false);
    expect(production.error?.issues[0]).toMatchObject({ path: ["WS_SERVICE_SIGNING_JWK"], message: "is required in production" });
    for (const environment of ["staging", "development", undefined]) {
      expect(parse(environment, {}).success).toBe(true);
    }
  });

  test("a good key passes and a malformed one fails, in every environment", async () => {
    const key = JSON.stringify((await signingJwk()).priv);
    for (const environment of ["production", "staging", "development"]) {
      expect(parse(environment, { WS_SERVICE_SIGNING_JWK: key }).data).toEqual({ WS_SERVICE_SIGNING_JWK: key });
      expect(parse(environment, { WS_SERVICE_SIGNING_JWK: "not a key" }).success).toBe(false);
    }
  });
});
