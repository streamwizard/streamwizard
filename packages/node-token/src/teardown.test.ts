import { beforeAll, beforeEach, expect, test } from "bun:test";
import { calculateJwkThumbprint, createLocalJWKSet, exportJWK, generateKeyPair, jwtVerify, type JSONWebKeySet } from "jose";
import { NODE_TOKEN_ISSUER, resetSigningKey } from "./index";
import { destroyInstancesOnNodes } from "./teardown";

let jwks: JSONWebKeySet;
let savedKey: string;

beforeAll(async () => {
  const { privateKey, publicKey } = await generateKeyPair("EdDSA", { crv: "Ed25519", extractable: true });
  const publicJwk = await exportJWK(publicKey);
  const kid = await calculateJwkThumbprint(publicJwk);
  savedKey = JSON.stringify({ ...(await exportJWK(privateKey)), kid });
  jwks = { keys: [{ ...publicJwk, kid, alg: "EdDSA" }] };
});

beforeEach(() => {
  process.env.NODE_TOKEN_SIGNING_JWK = savedKey;
  resetSigningKey();
});

type Call = { url: string; method?: string; auth: string | null };

function fakeFetch(statuses: number[]) {
  const calls: Call[] = [];
  const impl = (async (input: string | URL | Request, init?: RequestInit) => {
    calls.push({
      url: String(input),
      method: init?.method,
      auth: new Headers(init?.headers).get("Authorization"),
    });
    const status = statuses[Math.min(calls.length - 1, statuses.length - 1)] ?? 200;
    return new Response(null, { status });
  }) as typeof fetch;
  return { calls, impl };
}

const instance = { id: "inst-1", nodeId: "node-a", apiUrl: "https://node-a.example/" };

test("sends DELETE with an instances:delete token for that instance and node", async () => {
  const { calls, impl } = fakeFetch([200]);
  const failures = await destroyInstancesOnNodes([instance], "user-1", { fetch: impl });

  expect(failures).toEqual([]);
  expect(calls).toHaveLength(1);
  expect(calls[0]!.url).toBe("https://node-a.example/instances/inst-1");
  expect(calls[0]!.method).toBe("DELETE");
  const token = calls[0]!.auth!.replace("Bearer ", "");
  const { payload } = await jwtVerify(token, createLocalJWKSet(jwks), { issuer: NODE_TOKEN_ISSUER, audience: "node-a" });
  expect(payload.sub).toBe("user-1");
  expect(payload.scope).toBe("instances:delete");
  expect(payload.iid).toBe("inst-1");
  expect(payload.role).toBe("user");
});

test("on behalf of an admin, uses the node's admin route with an admin:instances token in the admin's name", async () => {
  const { calls, impl } = fakeFetch([200]);
  const failures = await destroyInstancesOnNodes([instance], "user-1", { fetch: impl, adminUserId: "admin-1" });

  expect(failures).toEqual([]);
  expect(calls[0]!.url).toBe("https://node-a.example/admin/instances/inst-1");
  const token = calls[0]!.auth!.replace("Bearer ", "");
  const { payload } = await jwtVerify(token, createLocalJWKSet(jwks), { issuer: NODE_TOKEN_ISSUER, audience: "node-a" });
  expect(payload.sub).toBe("admin-1");
  expect(payload.scope).toBe("admin:instances");
  expect(payload.iid).toBe("inst-1");
  expect(payload.role).toBe("admin");
});

test("a 404 counts as already gone", async () => {
  const { impl } = fakeFetch([404]);
  expect(await destroyInstancesOnNodes([instance], "user-1", { fetch: impl })).toEqual([]);
});

test("retries a 5xx once, then reports it", async () => {
  const { calls, impl } = fakeFetch([500, 502]);
  const failures = await destroyInstancesOnNodes([instance], "user-1", { fetch: impl });
  expect(calls).toHaveLength(2);
  expect(failures).toEqual([{ instanceId: "inst-1", reason: "node answered 502" }]);
});

test("a 5xx followed by success is not a failure", async () => {
  const { calls, impl } = fakeFetch([503, 200]);
  expect(await destroyInstancesOnNodes([instance], "user-1", { fetch: impl })).toEqual([]);
  expect(calls).toHaveLength(2);
});

test("a 4xx is not retried", async () => {
  const { calls, impl } = fakeFetch([401]);
  const failures = await destroyInstancesOnNodes([instance], "user-1", { fetch: impl });
  expect(calls).toHaveLength(1);
  expect(failures[0]!.reason).toBe("node answered 401");
});

test("an instance whose node has no api_url is reported without a request", async () => {
  const { calls, impl } = fakeFetch([200]);
  const failures = await destroyInstancesOnNodes([{ ...instance, apiUrl: null }], "user-1", { fetch: impl });
  expect(calls).toHaveLength(0);
  expect(failures).toEqual([{ instanceId: "inst-1", reason: "node has no api_url" }]);
});

test("without a signing key nothing is sent and the failure is reported, not thrown", async () => {
  delete process.env.NODE_TOKEN_SIGNING_JWK;
  resetSigningKey();
  const { calls, impl } = fakeFetch([200]);
  const failures = await destroyInstancesOnNodes([instance], "user-1", { fetch: impl });
  expect(calls).toHaveLength(0);
  expect(failures).toHaveLength(1);
  expect(failures[0]!.reason).toContain("NODE_TOKEN_SIGNING_JWK");
});
