import { beforeAll, beforeEach, expect, mock, test } from "bun:test";
import { Hono } from "hono";
import { calculateJwkThumbprint, exportJWK, generateKeyPair, SignJWT, type JWK } from "jose";
import type { Node } from "@/types";

// SWIRL-431: the command route is for the auto-switcher's command key only. The
// command-auth middleware still lets an obs:command node token through (for the
// ws-ticket route), so the command route itself must refuse it, and never let it
// fall through to the key's wider allowlist.

process.env.S3_ENDPOINT ??= "http://127.0.0.1:1";
process.env.NODE_ID ??= "node-a";
process.env.REST_API_URL ??= "http://127.0.0.1:1";
process.env.NODE_API_KEY ??= "test";

let publicJwk: JWK;
let privateKey: CryptoKey;
const node = () => ({ id: "node-a", node_token_jwks: { keys: [publicJwk] } }) as Node;
mock.module("@/services/cache/node-cache", () => ({
  getCachedNode: async () => node(),
  refreshNode: async () => node(),
}));
// Signer policy is not under test here; obs.node-token.test.ts uses the real one.
mock.module("@/services/auth/node-token-policy", () => ({ signerAllows: () => true, NODE_TOKEN_POLICY: {} }));

let lookups = 0;
const unused = () => {
  throw new Error("not stubbed");
};
mock.module("@/clients/streamwizard-api/instances", () => ({
  getInstanceByIdAdmin: async () => {
    lookups++;
    return { id: "inst-1", user_id: "user-1", status: "running", container_name: "obs-x" };
  },
  listUserInstances: unused,
  listNodeInstances: unused,
  getInstanceById: unused,
  insertInstance: unused,
  updateInstance: unused,
  updateInstanceByContainerId: unused,
  deleteInstance: unused,
  countActiveInstances: unused,
  listUnentitledInstanceIds: unused,
}));
mock.module("@/clients/streamwizard-api/users", () => ({ isAdmin: unused, canInteractCloudObs: unused, getStreamKey: unused }));
mock.module("@/clients/streamwizard-api/nodes", () => ({ getNode: unused, postReconcileReport: unused }));
mock.module("@/clients/streamwizard-api/subscriptions", () => ({ getSubscriptionLimits: unused }));

const COMMAND_KEY = "good-command-key";
mock.module("@/services/auth/command-key", () => ({
  verifyCommandKey: async (token: string) => token === COMMAND_KEY,
  hasCommandKey: () => true,
  loadCommandKeyHash: async () => {},
  startCommandKeyRefresh: () => {},
}));

let connects = 0;
let obsCalls: string[] = [];
mock.module("obs-websocket-js", () => ({
  default: class {
    async connect() {
      connects++;
    }
    async call(request: string) {
      obsCalls.push(request);
      return {};
    }
    async disconnect() {}
    once() {}
  },
}));
mock.module("@/clients/docker", () => ({
  instanceTarget: (name: string, port: number) => `${name}:${port}`,
  OBS_WS_PORT_INTERNAL: 4455,
}));
mock.module("@/services/cache/instance-secrets-cache", () => ({
  getInstanceSecrets: async () => ({ obs_ws_password: "pw", vnc_password: "vnc" }),
}));

const { default: obs } = await import("./obs");
const { resetNodeTokenState } = await import("@/services/auth/node-token");

const app = new Hono();
app.route("/obs", obs);

function sign() {
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({ scope: "obs:command", role: "user", iid: "inst-1" })
    .setProtectedHeader({ alg: "EdDSA", kid: publicJwk.kid })
    .setIssuer("streamwizard-node-token")
    .setAudience("node-a")
    .setSubject("user-1")
    .setIssuedAt(now)
    .setExpirationTime(now + 60)
    .sign(privateKey);
}

function call(bearer: string, requests: string[]) {
  return app.request("/obs/instances/inst-1/command", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${bearer}` },
    body: JSON.stringify({ commands: requests.map((request) => ({ request })) }),
  });
}

beforeAll(async () => {
  const kp = await generateKeyPair("EdDSA", { crv: "Ed25519", extractable: true });
  privateKey = kp.privateKey;
  const jwk = await exportJWK(kp.publicKey);
  publicJwk = { ...jwk, kid: await calculateJwkThumbprint(jwk), alg: "EdDSA" };
});

beforeEach(() => {
  lookups = 0;
  connects = 0;
  obsCalls = [];
  resetNodeTokenState();
});

test("token caller on the command route: 403, even for a key-allowlisted request", async () => {
  for (const requests of [["StopStream"], ["GetSceneList"], ["SetCurrentProgramScene"]]) {
    const res = await call(await sign(), requests);
    expect(res.status).toBe(403);
  }
  expect(lookups).toBe(0);
  expect(connects).toBe(0);
  expect(obsCalls).toEqual([]);
});

test("command key: StopStream still allowed", async () => {
  const res = await call(COMMAND_KEY, ["StopStream"]);
  expect(res.status).toBe(200);
  expect(obsCalls).toEqual(["StopStream"]);
});

test("command key: a request outside the key allowlist is 400", async () => {
  expect((await call(COMMAND_KEY, ["SetProfileParameter"])).status).toBe(400);
  expect(obsCalls).toEqual([]);
});
