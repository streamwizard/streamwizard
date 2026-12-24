import { afterAll, beforeAll, beforeEach, expect, mock, setSystemTime, test } from "bun:test";
import { resetSigningKey, verifyNodeToken } from "@repo/node-token";
import { exportJWK, generateKeyPair } from "jose";
import { instance, reports, resetCloudObs, USER } from "./cloud-obs.fixture";

mock.module("@repo/supabase", () => ({ supabase: {} }));
const { callNode, cloudObsDeps } = await import("./cloud-obs-node");
const access = await import("./access");

// One call over a real connection, to a node that checks the token as a real
// one does. rest-api has a key of its own, and with another app's key or none
// it can't do these.

async function keyPair(svc: string) {
  const { privateKey, publicKey } = await generateKeyPair("EdDSA", { crv: "Ed25519", extractable: true });
  const name = { kid: `key-of-${svc}`, svc };
  return {
    private: JSON.stringify({ ...(await exportJWK(privateKey)), ...name }),
    public: { ...(await exportJWK(publicKey)), ...name },
  };
}

const NODE_ID = "aaaaaaaa-0000-4000-8000-000000000001";
const INSTANCE_ID = "bbbbbbbb-0000-4000-8000-000000000001";
const before = process.env.NODE_TOKEN_SIGNING_JWK;
let own: Awaited<ReturnType<typeof keyPair>>;
let node: ReturnType<typeof Bun.serve>;
let calls = 0;
/** Runs when the node gets a call. */
let onCall: (() => void) | undefined;

beforeAll(async () => {
  setSystemTime();
  own = await keyPair("rest-api");
  node = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: async (request) => {
      calls++;
      onCall?.();
      const token = request.headers.get("Authorization")?.replace("Bearer ", "") ?? "";
      const { userId, scope, instanceId, role } = await verifyNodeToken(token, { keys: [own.public] }, NODE_ID);
      const { pathname } = new URL(request.url);
      return Response.json({ method: request.method, pathname, userId, scope, instanceId, role });
    },
    error: () => Response.json({ error: "Unauthorized" }, { status: 401 }),
  });
});
afterAll(() => {
  void node.stop(true);
  if (before === undefined) delete process.env.NODE_TOKEN_SIGNING_JWK;
  else process.env.NODE_TOKEN_SIGNING_JWK = before;
  resetSigningKey();
});
beforeEach(() => {
  resetCloudObs();
  calls = 0;
  onCall = undefined;
});

const signWith = (jwk: string | undefined) => {
  if (jwk === undefined) delete process.env.NODE_TOKEN_SIGNING_JWK;
  else process.env.NODE_TOKEN_SIGNING_JWK = jwk;
  resetSigningKey();
};
const post = (scope: "instances:control" | "obs:command", signal = AbortSignal.timeout(5000)) =>
  callNode(cloudObsDeps, {
    instance: instance(INSTANCE_ID, "running", { nodeId: NODE_ID, apiUrl: `http://127.0.0.1:${node.port}` }),
    userId: USER,
    scope,
    path: `/some/${scope}`,
    signal,
    read: ({ status, body, retryAfter }) => (status === 200 ? { body, retryAfter } : null),
  });

test.each(["instances:control", "obs:command"] as const)("a node takes rest-api's own token for %s", async (scope) => {
  signWith(own.private);
  expect(await post(scope)).toEqual({
    ok: true,
    result: {
      body: { method: "POST", pathname: `/some/${scope}`, userId: USER, scope, instanceId: INSTANCE_ID, role: "user" },
      retryAfter: null,
    },
  });
});

test("without rest-api's key the node isn't asked", async () => {
  for (const key of [undefined, "not a key", (await keyPair("web-admin")).private]) {
    signWith(key);
    expect(await post("obs:command")).toEqual({ ok: false, reason: "not_configured" });
  }
  // The website's key can start an instance, but not steer its OBS.
  signWith((await keyPair("web-streamwizard")).private);
  expect(await post("obs:command")).toEqual({ ok: false, reason: "not_configured" });
  expect(calls).toBe(0);
});

test("gives up when the caller does, without a report", async () => {
  signWith(own.private);
  const caller = new AbortController();
  onCall = () => caller.abort();
  expect(await post("obs:command", caller.signal)).toEqual({ ok: false, reason: "gave_up" });
  expect(calls).toBe(1);
  expect(reports).toEqual([]);
});

test("a caller that gave up before the node was asked is told that it wasn't", async () => {
  signWith(own.private);
  expect(await post("obs:command", AbortSignal.abort())).toEqual({ ok: false, reason: "unreachable" });
  expect(calls).toBe(0);
  expect(reports).toEqual([]);
});

test("a failed payment stops starting a Cloud OBS, not controlling one that runs", () => {
  expect(cloudObsDeps.hasAccess).toBe(access.accountHasLiveAccess);
  expect(cloudObsDeps.mayControl).toBe(access.accountMayKeepSessions);
});
