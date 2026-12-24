import { beforeAll, beforeEach, expect, test } from "bun:test";
import { calculateJwkThumbprint, exportJWK, generateKeyPair } from "jose";
import { resetSigningKey, signNodeToken } from "@repo/node-token";
import { checkInstanceCreateToken, resetInstanceCreateTokenState } from "@/modules/obs-nodes/instances/instance-create-token";
import type { NodeTokenJwks } from "@/lib/node-token-jwks";

let jwks: NodeTokenJwks;

beforeAll(async () => {
  const { privateKey, publicKey } = await generateKeyPair("EdDSA", { crv: "Ed25519", extractable: true });
  const publicJwk = await exportJWK(publicKey);
  const kid = await calculateJwkThumbprint(publicJwk);
  process.env.NODE_TOKEN_SIGNING_JWK = JSON.stringify({ ...(await exportJWK(privateKey)), kid });
  jwks = { keys: [{ kty: "OKP", crv: "Ed25519", x: publicJwk.x!, kid, alg: "EdDSA", svc: "web-streamwizard" }] };
});

beforeEach(() => {
  resetSigningKey();
  resetInstanceCreateTokenState();
});

const createToken = (overrides: Partial<Parameters<typeof signNodeToken>[0]> = {}) =>
  signNodeToken({ nodeId: "node-a", userId: "user-1", scope: "instances:create", role: "user", ...overrides });

/** The same public key, listed as another signer's (or nobody's). */
const signedBy = (svc: NodeTokenJwks["keys"][number]["svc"]) => ({ keys: jwks.keys.map((key) => ({ ...key, svc })) });

const check = (token: string | undefined, extra: Partial<Parameters<typeof checkInstanceCreateToken>[0]> = {}) =>
  checkInstanceCreateToken({ token, nodeId: "node-a", userId: "user-1", jwks, ...extra });

test("accepts the user's own create token for this node", async () => {
  expect(await check(await createToken())).toEqual({ ok: true });
});

test("a key without svc works as before; another signer's key can't create", async () => {
  expect(await check(await createToken(), { jwks: signedBy(undefined) })).toEqual({ ok: true });
  for (const svc of ["web-admin", "rest-api"] as const) {
    expect(await check(await createToken(), { jwks: signedBy(svc) })).toMatchObject({ ok: false, status: 401 });
  }
});

test("refuses a token for another user", async () => {
  expect(await check(await createToken({ userId: "user-2" }))).toMatchObject({ ok: false, status: 403 });
});

test("refuses a token for another node", async () => {
  expect(await check(await createToken({ nodeId: "node-b" }))).toMatchObject({ ok: false, status: 401 });
});

test("refuses a token with another scope", async () => {
  expect(await check(await createToken({ scope: "instances:control", instanceId: "i-1" }))).toMatchObject({ ok: false, status: 403 });
});

test("refuses an admin token", async () => {
  // From a key without svc: web-admin's own key can't sign a create token at all.
  expect(await check(await createToken({ role: "admin" }), { jwks: signedBy(undefined) })).toMatchObject({ ok: false, status: 403 });
  expect(await check(await createToken({ role: "admin" }), { jwks: signedBy("web-admin") })).toMatchObject({ ok: false, status: 401 });
});

test("a token creates one row only", async () => {
  const token = await createToken();
  expect(await check(token)).toEqual({ ok: true });
  expect(await check(token)).toMatchObject({ ok: false, status: 401 });
});

test("refuses garbage", async () => {
  expect(await check("not-a-jwt")).toMatchObject({ ok: false, status: 401 });
});

test("a missing token is always refused", async () => {
  expect(await check(undefined)).toMatchObject({ ok: false, status: 401 });
});

test("a sent token can't be checked without keys", async () => {
  expect(await check(await createToken(), { jwks: null })).toMatchObject({ ok: false, status: 503 });
});
