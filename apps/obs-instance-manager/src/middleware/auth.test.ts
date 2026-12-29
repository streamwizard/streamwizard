import { beforeAll, beforeEach, describe, expect, it, mock } from "bun:test";
import { Hono } from "hono";
import { calculateJwkThumbprint, exportJWK, generateKeyPair, SignJWT, type JWK } from "jose";
import type { AppVariables, Node } from "@/types";

process.env.NODE_ID ??= "node-a";

const ISSUER = "streamwizard-node-token";

interface TestKey {
  privateKey: CryptoKey;
  publicJwk: JWK;
}

// svc: the signer the key belongs to (@repo/node-token/policy); null = no svc member.
async function makeKey(svc: string | null = "web-streamwizard"): Promise<TestKey> {
  const { privateKey, publicKey } = await generateKeyPair("EdDSA", { crv: "Ed25519", extractable: true });
  const jwk = await exportJWK(publicKey);
  const publicJwk: JWK = { ...jwk, kid: await calculateJwkThumbprint(jwk), alg: "EdDSA" };
  return { privateKey, publicJwk: svc ? ({ ...publicJwk, svc } as JWK) : publicJwk };
}

let keyA: TestKey;
let keyB: TestKey;
let keyAdmin: TestKey;
let keyRest: TestKey;
let keyNoSvc: TestKey;
let liveKeys: JWK[] = [];
let cachedKeys: JWK[] = [];
let refreshCalls = 0;

function node(keys: JWK[]): Node {
  return { id: "node-a", node_token_jwks: keys.length ? { keys } : null } as Node;
}

// The node row is the only source of public keys, so mocking the cache is
// mocking the key delivery: getCachedNode is the warm copy, refreshNode the
// live /me read a rotation needs.
mock.module("@/services/cache/node-cache", () => ({
  getCachedNode: async () => node(cachedKeys),
  refreshNode: async () => {
    refreshCalls++;
    cachedKeys = liveKeys;
    return node(liveKeys);
  },
}));

const { authMiddleware } = await import("./auth");
const { requireScope } = await import("./scope");
const { resetNodeTokenState } = await import("@/services/auth/node-token");

const app = new Hono<{ Variables: AppVariables }>();
app.use("*", authMiddleware);
app.post("/instances/:id/start", requireScope("instances:control"), (c) =>
  c.json({ userId: c.get("userId"), scope: c.get("nodeToken")?.scope ?? null }),
);
app.get("/instances", requireScope("instances:read"), (c) => c.json({ ok: true }));
app.delete("/instances/:id", requireScope("instances:delete"), (c) => c.json({ ok: true }));
app.get("/admin/instances", requireScope("admin:instances"), (c) => c.json({ ok: true }));

// A route reached without a node token (e.g. mounted before authMiddleware).
const noToken = new Hono<{ Variables: AppVariables }>();
noToken.use("*", async (c, next) => {
  c.set("userId", "user-1");
  await next();
});
noToken.post("/instances/:id/start", requireScope("instances:control"), (c) => c.json({ ok: true }));

interface Claims {
  aud?: string;
  scope?: string;
  iid?: string;
  role?: string;
  sub?: string;
  iatOffset?: number;
  exp?: number;
}

function sign(key: TestKey, claims: Claims = {}): Promise<string> {
  const now = Math.floor(Date.now() / 1000) + (claims.iatOffset ?? 0);
  const body: Record<string, unknown> = { scope: claims.scope ?? "instances:control", role: claims.role ?? "user" };
  if (claims.iid !== "") body.iid = claims.iid ?? "i-42";
  return new SignJWT(body)
    .setProtectedHeader({ alg: "EdDSA", kid: key.publicJwk.kid })
    .setIssuer(ISSUER)
    .setAudience(claims.aud ?? "node-a")
    .setJti(crypto.randomUUID())
    .setSubject(claims.sub ?? "user-1")
    .setIssuedAt(now)
    .setExpirationTime(claims.exp ?? now + 60)
    .sign(key.privateKey);
}

function call(token: string, path = "/instances/i-42/start", method = "POST", target = app) {
  return target.request(path, { method, headers: { Authorization: `Bearer ${token}` } });
}

beforeAll(async () => {
  keyA = await makeKey();
  keyB = await makeKey();
  keyAdmin = await makeKey("web-admin");
  keyRest = await makeKey("rest-api");
  keyNoSvc = await makeKey(null);
});

beforeEach(() => {
  liveKeys = [keyA.publicJwk, keyAdmin.publicJwk, keyRest.publicJwk, keyNoSvc.publicJwk];
  cachedKeys = [...liveKeys];
  refreshCalls = 0;
  resetNodeTokenState();
});

describe("node tokens", () => {
  it("accepts a token for this node, this action and this instance", async () => {
    const res = await call(await sign(keyA));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ userId: "user-1", scope: "instances:control" });
  });

  it("rejects a token made for another node", async () => {
    expect((await call(await sign(keyA, { aud: "node-b" }))).status).toBe(401);
  });

  it("rejects a token signed by a key this node doesn't know", async () => {
    expect((await call(await sign(keyB))).status).toBe(401);
  });

  it("rejects an edited token", async () => {
    const [header, , signature] = (await sign(keyA, { aud: "node-b" })).split(".");
    const now = Math.floor(Date.now() / 1000);
    const forged = Buffer.from(
      JSON.stringify({ iss: ISSUER, aud: "node-a", sub: "user-1", scope: "instances:control", iid: "i-42", role: "user", iat: now, exp: now + 60 }),
    ).toString("base64url");
    expect((await call(`${header}.${forged}.${signature}`)).status).toBe(401);
  });

  it("rejects an HS256 token keyed with the public key (alg confusion)", async () => {
    const now = Math.floor(Date.now() / 1000);
    const token = await new SignJWT({ scope: "instances:control", role: "user", iid: "i-42" })
      .setProtectedHeader({ alg: "HS256", kid: keyA.publicJwk.kid })
      .setIssuer(ISSUER)
      .setAudience("node-a")
      .setJti(crypto.randomUUID())
      .setSubject("user-1")
      .setIssuedAt(now)
      .setExpirationTime(now + 60)
      .sign(new TextEncoder().encode(keyA.publicJwk.x));
    expect((await call(token)).status).toBe(401);
  });

  it("rejects a token older than a minute, even with a later exp", async () => {
    const now = Math.floor(Date.now() / 1000);
    expect((await call(await sign(keyA, { iatOffset: -120, exp: now + 3600 }))).status).toBe(401);
  });

  it("rejects an expired token", async () => {
    const now = Math.floor(Date.now() / 1000);
    expect((await call(await sign(keyA, { iatOffset: -90, exp: now - 30 }))).status).toBe(401);
  });

  it("rejects unknown scopes and roles", async () => {
    expect((await call(await sign(keyA, { scope: "everything" }))).status).toBe(401);
    expect((await call(await sign(keyA, { role: "owner" }))).status).toBe(401);
  });

  it("refuses a token for a different action", async () => {
    expect((await call(await sign(keyA, { scope: "files" }))).status).toBe(403);
    expect((await call(await sign(keyAdmin, { scope: "admin:instances", role: "admin" }))).status).toBe(403);
  });

  it("refuses a token for a different instance, or for none", async () => {
    expect((await call(await sign(keyA, { iid: "i-77" }))).status).toBe(403);
    expect((await call(await sign(keyA, { iid: "" }))).status).toBe(403);
  });

  it("allows node-wide routes without an instance", async () => {
    const res = await call(await sign(keyA, { scope: "instances:read", iid: "" }), "/instances", "GET");
    expect(res.status).toBe(200);
  });

  it("picks up a rotated key with one refresh", async () => {
    liveKeys = [...liveKeys, keyB.publicJwk];
    expect((await call(await sign(keyB))).status).toBe(200);
    expect(refreshCalls).toBe(1);
    // Now cached: no further refresh.
    expect((await call(await sign(keyB))).status).toBe(200);
    expect(refreshCalls).toBe(1);
  });

  it("rate-limits refreshes for unknown keys", async () => {
    const stranger = await makeKey();
    expect((await call(await sign(stranger))).status).toBe(401);
    expect((await call(await sign(stranger))).status).toBe(401);
    expect(refreshCalls).toBe(1);
  });

  it("refuses roles and scopes the signing key's service may not issue", async () => {
    // web-streamwizard may not sign admin tokens.
    expect((await call(await sign(keyA, { role: "admin" }))).status).toBe(401);
    // rest-api controls instances and deletes them when an account is deleted
    // (@repo/node-token/teardown). It never creates one or reads files.
    expect((await call(await sign(keyRest))).status).toBe(200);
    expect((await call(await sign(keyA, { scope: "instances:delete" }), "/instances/i-42", "DELETE")).status).toBe(200);
    expect((await call(await sign(keyRest, { scope: "instances:delete" }), "/instances/i-42", "DELETE")).status).toBe(200);
    expect((await call(await sign(keyRest, { scope: "instances:create" }), "/instances", "POST")).status).toBe(401);
    expect((await call(await sign(keyRest, { scope: "files" }), "/instances/i-42/files", "GET")).status).toBe(401);
    expect((await call(await sign(keyRest, { scope: "instances:delete", role: "admin" }), "/instances/i-42", "DELETE")).status).toBe(401);
    // A key without svc signs nothing.
    expect((await call(await sign(keyNoSvc))).status).toBe(401);
  });

  it("refuses a token whose kid is missing or matches more than one key", async () => {
    // A second key under keyA's kid claiming to be web-admin must not lend its svc.
    const twin = { ...keyAdmin.publicJwk, kid: keyA.publicJwk.kid };
    cachedKeys = [...cachedKeys, twin];
    expect((await call(await sign(keyA))).status).toBe(401);
    cachedKeys = liveKeys;

    const now = Math.floor(Date.now() / 1000);
    const noKid = await new SignJWT({ scope: "instances:control", role: "user", iid: "i-42" })
      .setProtectedHeader({ alg: "EdDSA" })
      .setIssuer(ISSUER)
      .setAudience("node-a")
      .setJti(crypto.randomUUID())
      .setSubject("user-1")
      .setIssuedAt(now)
      .setExpirationTime(now + 60)
      .sign(keyA.privateKey);
    expect((await call(noKid)).status).toBe(401);
  });

  it("accepts admin scopes from the web-admin key", async () => {
    const token = await sign(keyAdmin, { scope: "admin:instances", role: "admin", iid: "" });
    expect((await call(token, "/admin/instances", "GET")).status).toBe(200);
    expect((await call(await sign(keyAdmin, { scope: "instances:control" }))).status).toBe(401);
  });

  it("rejects every node token until keys are provisioned", async () => {
    liveKeys = [];
    cachedKeys = [];
    expect((await call(await sign(keyA))).status).toBe(401);
  });
});

describe("Supabase session JWT", () => {
  it("is refused: only node tokens are accepted", async () => {
    const sessionLike = `${Buffer.from(JSON.stringify({ alg: "ES256", typ: "JWT" })).toString("base64url")}.${Buffer.from(
      JSON.stringify({ iss: "http://127.0.0.1:1/auth/v1", sub: "user-1", role: "authenticated", aud: "authenticated" }),
    ).toString("base64url")}.sig`;
    const res = await call(sessionLike);
    expect(res.status).toBe(401);
  });

  it("requireScope refuses a request with no node token instead of letting it through", async () => {
    const res = await noToken.request("/instances/i-42/start", { method: "POST" });
    expect(res.status).toBe(401);
  });
});

