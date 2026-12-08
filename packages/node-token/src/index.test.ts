import { beforeAll, beforeEach, expect, test } from "bun:test";
import { calculateJwkThumbprint, createLocalJWKSet, decodeProtectedHeader, exportJWK, generateKeyPair, jwtVerify, type JSONWebKeySet, type JWK } from "jose";
import { isAdminNodeScope, isUserNodeScope, NODE_TOKEN_ISSUER, resetSigningKey, signerMay, signNodeToken, verifyNodeToken, type NodeTokenInput } from "./index";

let jwks: JSONWebKeySet;
let kid: string;
/** Signing JWKs (no svc: the signer-side check stays off) whose public halves in
 *  `jwks` name the signer, so verifyNodeToken applies the signer policy. */
const signing: Record<string, string> = {};

async function makeKey(svc?: string) {
  const { privateKey, publicKey } = await generateKeyPair("EdDSA", { crv: "Ed25519", extractable: true });
  const publicJwk = await exportJWK(publicKey);
  const keyKid = await calculateJwkThumbprint(publicJwk);
  return {
    signingJwk: JSON.stringify({ ...(await exportJWK(privateKey)), kid: keyKid }),
    publicJwk: { ...publicJwk, kid: keyKid, alg: "EdDSA", ...(svc ? { svc } : {}) },
  };
}

/** Signs with the given signer's key, then puts the default key back. */
async function signAs(signer: string, input: NodeTokenInput): Promise<string> {
  const saved = process.env.NODE_TOKEN_SIGNING_JWK;
  process.env.NODE_TOKEN_SIGNING_JWK = signing[signer];
  resetSigningKey();
  try {
    return await signNodeToken(input);
  } finally {
    process.env.NODE_TOKEN_SIGNING_JWK = saved;
    resetSigningKey();
  }
}

beforeAll(async () => {
  const keys = [];
  for (const svc of ["web-streamwizard", "web-admin", "rest-api", "none"]) {
    const key = await makeKey(svc === "none" ? undefined : svc);
    signing[svc] = key.signingJwk;
    keys.push(key.publicJwk);
  }
  process.env.NODE_TOKEN_SIGNING_JWK = signing["web-streamwizard"];
  kid = keys[0]!.kid;
  jwks = { keys };
});

beforeEach(() => resetSigningKey());

test("signs a token the node can verify, bound to that node", async () => {
  const token = await signNodeToken({ nodeId: "node-a", userId: "user-1", scope: "instances:control", instanceId: "i-42", role: "user" });

  const { payload } = await jwtVerify(token, createLocalJWKSet(jwks), {
    issuer: NODE_TOKEN_ISSUER,
    audience: "node-a",
    algorithms: ["EdDSA"],
  });
  expect(payload.sub).toBe("user-1");
  expect(payload.scope).toBe("instances:control");
  expect(payload.iid).toBe("i-42");
  expect(payload.role).toBe("user");
  expect(payload.exp! - payload.iat!).toBe(60);
  expect(typeof payload.jti).toBe("string");
  expect(decodeProtectedHeader(token).kid).toBe(kid);
});

test("another node rejects it", async () => {
  const token = await signNodeToken({ nodeId: "node-a", userId: "user-1", scope: "ws-ticket", instanceId: "i-42", role: "user" });
  await expect(
    jwtVerify(token, createLocalJWKSet(jwks), { issuer: NODE_TOKEN_ISSUER, audience: "node-b", algorithms: ["EdDSA"] }),
  ).rejects.toThrow();
});

test("an edited token fails the signature", async () => {
  const token = await signNodeToken({ nodeId: "node-a", userId: "user-1", scope: "files", instanceId: "i-42", role: "user" });
  const [header, , signature] = token.split(".");
  const forged = Buffer.from(
    JSON.stringify({ iss: NODE_TOKEN_ISSUER, aud: "node-b", sub: "user-1", scope: "files", iid: "i-42", role: "admin", exp: 9999999999 }),
  ).toString("base64url");
  await expect(
    jwtVerify(`${header}.${forged}.${signature}`, createLocalJWKSet(jwks), { audience: "node-b", algorithms: ["EdDSA"] }),
  ).rejects.toThrow();
});

test("node-wide scopes carry no iid", async () => {
  const token = await signNodeToken({ nodeId: "node-a", userId: "admin-1", scope: "admin:ws-ticket", role: "admin" });
  const { payload } = await jwtVerify(token, createLocalJWKSet(jwks), { audience: "node-a", algorithms: ["EdDSA"] });
  expect(payload.iid).toBeUndefined();
});

test("refuses to sign without a key", async () => {
  const saved = process.env.NODE_TOKEN_SIGNING_JWK;
  delete process.env.NODE_TOKEN_SIGNING_JWK;
  try {
    await expect(signNodeToken({ nodeId: "n", userId: "u", scope: "files", role: "user" })).rejects.toThrow("NODE_TOKEN_SIGNING_JWK is not set");
  } finally {
    process.env.NODE_TOKEN_SIGNING_JWK = saved;
  }
});

test("refuses a public key in place of the private one", async () => {
  const saved = process.env.NODE_TOKEN_SIGNING_JWK;
  process.env.NODE_TOKEN_SIGNING_JWK = JSON.stringify(jwks.keys[0]);
  try {
    await expect(signNodeToken({ nodeId: "n", userId: "u", scope: "files", role: "user" })).rejects.toThrow("Ed25519 private JWK");
  } finally {
    process.env.NODE_TOKEN_SIGNING_JWK = saved;
  }
});

test("user and admin scopes don't overlap", () => {
  expect(isUserNodeScope("files")).toBe(true);
  expect(isUserNodeScope("obs:command")).toBe(true);
  expect(isUserNodeScope("admin:instances")).toBe(false);
  expect(isAdminNodeScope("admin:instances")).toBe(true);
  expect(isAdminNodeScope("files")).toBe(false);
  expect(isUserNodeScope("anything")).toBe(false);
});

test("verifyNodeToken returns the claims for the node it names", async () => {
  const token = await signNodeToken({ nodeId: "node-a", userId: "user-1", scope: "instances:create", role: "user" });
  const claims = await verifyNodeToken(token, jwks, "node-a");
  expect(claims.userId).toBe("user-1");
  expect(claims.scope).toBe("instances:create");
  expect(claims.role).toBe("user");
  expect(claims.instanceId).toBeNull();
  expect(typeof claims.jti).toBe("string");
  expect(claims.expiresAt).toBeGreaterThan(Date.now() / 1000);
});

test("verifyNodeToken refuses a token for another node", async () => {
  const token = await signNodeToken({ nodeId: "node-a", userId: "user-1", scope: "instances:create", role: "user" });
  await expect(verifyNodeToken(token, jwks, "node-b")).rejects.toThrow();
});

test("verifyNodeToken refuses a token signed with another key", async () => {
  const other = await generateKeyPair("EdDSA", { crv: "Ed25519", extractable: true });
  const otherJwk = await exportJWK(other.publicKey);
  const token = await signNodeToken({ nodeId: "node-a", userId: "user-1", scope: "instances:create", role: "user" });
  await expect(verifyNodeToken(token, { keys: [{ ...otherJwk, kid, alg: "EdDSA", svc: "web-streamwizard" } as JWK] }, "node-a")).rejects.toThrow();
});

test("verifyNodeToken refuses an admin token from the web-streamwizard key", async () => {
  const token = await signAs("web-streamwizard", { nodeId: "node-a", userId: "u", scope: "admin:instances", role: "admin" });
  await expect(verifyNodeToken(token, jwks, "node-a")).rejects.toThrow("may not sign");
});

test("verifyNodeToken accepts an admin token from the web-admin key", async () => {
  const token = await signAs("web-admin", { nodeId: "node-a", userId: "admin-1", scope: "admin:ws-ticket", role: "admin" });
  expect((await verifyNodeToken(token, jwks, "node-a")).role).toBe("admin");
});

test("verifyNodeToken refuses a user token from the web-admin key", async () => {
  const token = await signAs("web-admin", { nodeId: "node-a", userId: "u", scope: "files", role: "user" });
  await expect(verifyNodeToken(token, jwks, "node-a")).rejects.toThrow("may not sign");
});

test("verifyNodeToken holds rest-api to instances:control", async () => {
  const ok = await signAs("rest-api", { nodeId: "node-a", userId: "u", scope: "instances:control", instanceId: "i-1", role: "user" });
  expect((await verifyNodeToken(ok, jwks, "node-a")).scope).toBe("instances:control");
  const bad = await signAs("rest-api", { nodeId: "node-a", userId: "u", scope: "instances:delete", instanceId: "i-1", role: "user" });
  await expect(verifyNodeToken(bad, jwks, "node-a")).rejects.toThrow("may not sign");
});

test("verifyNodeToken refuses a key that names no signer", async () => {
  const token = await signAs("none", { nodeId: "node-a", userId: "u", scope: "files", role: "user" });
  await expect(verifyNodeToken(token, jwks, "node-a")).rejects.toThrow("no known signer");
});

test("verifyNodeToken refuses a kid that names two keys", async () => {
  const token = await signAs("web-admin", { nodeId: "node-a", userId: "admin-1", scope: "admin:ws-ticket", role: "admin" });
  const adminKey = jwks.keys[1]!;
  // jose would still pick a key by signature; the policy lookup must not guess.
  await expect(verifyNodeToken(token, { keys: [adminKey, { ...adminKey }] }, "node-a")).rejects.toThrow();
});

test("verifyNodeToken refuses a token without a kid", async () => {
  const { SignJWT, importJWK } = await import("jose");
  const { kid: _kid, ...priv } = JSON.parse(signing["web-admin"]!);
  const token = await new SignJWT({ scope: "admin:ws-ticket", role: "admin" })
    .setProtectedHeader({ alg: "EdDSA" })
    .setIssuer(NODE_TOKEN_ISSUER).setAudience("node-a").setSubject("a").setIssuedAt().setExpirationTime("60s").setJti("j")
    .sign(await importJWK(priv, "EdDSA"));
  const { kid: _k, ...kidless } = jwks.keys[1]!;
  await expect(verifyNodeToken(token, { keys: [kidless] }, "node-a")).rejects.toThrow("exactly one key");
});

test("signNodeToken refuses what its key's svc may not sign", async () => {
  const saved = process.env.NODE_TOKEN_SIGNING_JWK;
  process.env.NODE_TOKEN_SIGNING_JWK = JSON.stringify({ ...JSON.parse(signing["web-streamwizard"]!), svc: "web-streamwizard" });
  try {
    await expect(signNodeToken({ nodeId: "n", userId: "u", scope: "admin:instances", role: "admin" })).rejects.toThrow("may not sign");
    await expect(signNodeToken({ nodeId: "n", userId: "u", scope: "files", role: "user" })).resolves.toBeString();
    resetSigningKey();
    process.env.NODE_TOKEN_SIGNING_JWK = JSON.stringify({ ...JSON.parse(signing["web-streamwizard"]!), svc: "nope" });
    await expect(signNodeToken({ nodeId: "n", userId: "u", scope: "files", role: "user" })).rejects.toThrow("unknown svc");
  } finally {
    process.env.NODE_TOKEN_SIGNING_JWK = saved;
  }
});

test("signerMay matches the policy table", () => {
  expect(signerMay("web-admin", "admin", "admin:instances")).toBe(true);
  expect(signerMay("web-admin", "admin", "files")).toBe(false);
  expect(signerMay("web-streamwizard", "user", "instances:create")).toBe(true);
  expect(signerMay("web-streamwizard", "admin", "instances:create")).toBe(false);
  expect(signerMay("rest-api", "user", "instances:control")).toBe(true);
  expect(signerMay("rest-api", "user", "instances:create")).toBe(false);
});
