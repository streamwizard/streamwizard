import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { calculateJwkThumbprint, exportJWK, generateKeyPair, type JSONWebKeySet, type JWK } from "jose";
import { resetSigningKey, signNodeToken, verifyNodeToken, type NodeTokenInput } from "./index";
import {
  ADMIN_NODE_SCOPES,
  BROWSER_NODE_SCOPES,
  isAdminNodeScope,
  isUserNodeScope,
  NODE_TOKEN_SIGNERS,
  signerMay,
  USER_NODE_SCOPES,
  type NodeTokenSigner,
} from "./policy";

/** Every token our apps sign, by the app that signs it. */
const SIGNED_TODAY: [NodeTokenSigner, NodeTokenInput["role"], NodeTokenInput["scope"]][] = [
  ["web-admin", "admin", "admin:instances"],
  ["web-admin", "admin", "admin:ws-ticket"],
  ...BROWSER_NODE_SCOPES.map((scope) => ["web-streamwizard", "user", scope] as (typeof SIGNED_TODAY)[number]),
  ["rest-api", "user", "instances:control"],
  ["rest-api", "user", "instances:delete"],
  ["rest-api", "user", "obs:command"],
];

const REFUSED: typeof SIGNED_TODAY = [
  ["web-streamwizard", "admin", "admin:instances"],
  ["web-streamwizard", "admin", "instances:create"],
  ["web-streamwizard", "user", "admin:instances"],
  ["web-streamwizard", "user", "obs:command"],
  ["web-admin", "user", "instances:create"],
  ["web-admin", "admin", "instances:create"],
  ["web-admin", "admin", "files"],
  ["web-admin", "admin", "obs:command"],
  ["rest-api", "user", "instances:create"],
  ["rest-api", "user", "files"],
  ["rest-api", "user", "ws-ticket"],
  ["rest-api", "admin", "instances:delete"],
  ["rest-api", "admin", "obs:command"],
];

type Key = { signing: JWK; public: JWK & { kid: string } };
let key: Key;
const savedEnv = process.env.NODE_TOKEN_SIGNING_JWK;

beforeAll(async () => {
  const pair = await generateKeyPair("EdDSA", { crv: "Ed25519", extractable: true });
  const publicJwk = await exportJWK(pair.publicKey);
  const kid = await calculateJwkThumbprint(publicJwk);
  key = { signing: { ...(await exportJWK(pair.privateKey)), kid }, public: { ...publicJwk, kid, alg: "EdDSA" } };
});
beforeEach(() => resetSigningKey());
afterAll(() => {
  if (savedEnv === undefined) delete process.env.NODE_TOKEN_SIGNING_JWK;
  else process.env.NODE_TOKEN_SIGNING_JWK = savedEnv;
  resetSigningKey();
});

/** Signs with a signing key that names `svc`, or names nobody. */
function sign(role: NodeTokenInput["role"], scope: NodeTokenInput["scope"], svc?: unknown): Promise<string> {
  process.env.NODE_TOKEN_SIGNING_JWK = JSON.stringify({ ...key.signing, svc });
  return signNodeToken({ nodeId: "node-a", userId: "user-1", scope, role });
}

const jwksOf = (...svcs: unknown[]): JSONWebKeySet => ({
  keys: svcs.map((svc) => ({ ...key.public, ...(svc === undefined ? {} : { svc }) })),
});

test("user and admin scopes don't overlap", () => {
  expect(isUserNodeScope("files")).toBe(true);
  expect(isUserNodeScope("admin:instances")).toBe(false);
  expect(isAdminNodeScope("admin:instances")).toBe(true);
  expect(isAdminNodeScope("files")).toBe(false);
  expect(isUserNodeScope("anything")).toBe(false);
});

test("a browser can ask for every streamer scope but obs:command", () => {
  expect(USER_NODE_SCOPES.filter((scope) => !(BROWSER_NODE_SCOPES as readonly string[]).includes(scope))).toEqual([
    "obs:command",
  ]);
  expect(isUserNodeScope("obs:command")).toBe(true);
});

test("nobody may sign anything else: every signer, role and scope", () => {
  const allowed = NODE_TOKEN_SIGNERS.flatMap((signer) =>
    (["user", "admin"] as const).flatMap((role) =>
      [...USER_NODE_SCOPES, ...ADMIN_NODE_SCOPES]
        .filter((scope) => signerMay(signer, role, scope))
        .map((scope) => `${signer} ${role} ${scope}`),
    ),
  );
  expect(allowed.sort()).toEqual(SIGNED_TODAY.map((entry) => entry.join(" ")).sort());
});

describe("a key that names its signer", () => {
  test.each(SIGNED_TODAY)("%s signs and is accepted: %s %s", async (signer, role, scope) => {
    expect(signerMay(signer, role, scope)).toBe(true);
    const claims = await verifyNodeToken(await sign(role, scope, signer), jwksOf(signer), "node-a");
    expect(claims).toMatchObject({ role, scope, userId: "user-1" });
  });

  test.each(REFUSED)("%s doesn't sign, and is refused by the verifier: %s %s", async (signer, role, scope) => {
    await expect(sign(role, scope, signer)).rejects.toThrow("may not sign");
    resetSigningKey();
    // The verifier goes by the public key's svc, whatever the signing side did.
    await expect(verifyNodeToken(await sign(role, scope), jwksOf(signer), "node-a")).rejects.toThrow("may not sign");
  });
});

describe("a key without svc", () => {
  test.each([...SIGNED_TODAY, ...REFUSED])("keeps working as before: %s %s %s", async (_signer, role, scope) => {
    const claims = await verifyNodeToken(await sign(role, scope), jwksOf(undefined), "node-a");
    expect(claims).toMatchObject({ role, scope });
  });

  test("is refused by a verifier that asks for the signer, as the nodes do", async () => {
    const check = (svc: unknown) =>
      sign("user", "files").then((token) => verifyNodeToken(token, jwksOf(svc), "node-a", { requireSigner: true }));
    await expect(check(undefined)).rejects.toThrow("unknown signer");
    expect((await check("web-streamwizard")).userId).toBe("user-1");
  });

  test("still gets the scope and role checks", async () => {
    await expect(verifyNodeToken(await sign("user", "other" as never), jwksOf(undefined), "node-a")).rejects.toThrow("unknown scope");
    resetSigningKey();
    await expect(verifyNodeToken(await sign("owner" as never, "files"), jwksOf(undefined), "node-a")).rejects.toThrow("unknown role");
  });

  test("next to named keys doesn't loosen them", async () => {
    const other = { ...key.public, kid: "old-shared-key" };
    const jwks = { keys: [other, ...jwksOf("web-streamwizard").keys] };
    await expect(verifyNodeToken(await sign("admin", "admin:instances"), jwks, "node-a")).rejects.toThrow("may not sign");
  });
});

test("an unknown svc is refused on both sides", async () => {
  for (const svc of ["web-overlay", "toString", "", null]) {
    await expect(sign("user", "files", svc)).rejects.toThrow("unknown svc");
    resetSigningKey();
    await expect(verifyNodeToken(await sign("user", "files"), jwksOf(svc), "node-a")).rejects.toThrow("unknown signer");
    resetSigningKey();
  }
});

test("a kid that names two keys is refused", async () => {
  const token = await sign("user", "files");
  await expect(verifyNodeToken(token, jwksOf(undefined, "web-streamwizard"), "node-a")).rejects.toThrow();
  await expect(verifyNodeToken(token, jwksOf("web-streamwizard", "web-streamwizard"), "node-a")).rejects.toThrow();
});
