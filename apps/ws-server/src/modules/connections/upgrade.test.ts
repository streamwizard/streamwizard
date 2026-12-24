import { beforeAll, beforeEach, describe, expect, mock, setSystemTime, spyOn, test } from "bun:test";
import { calculateJwkThumbprint, exportJWK, generateKeyPair } from "jose";
import {
  createServiceAuth,
  resetSigningKey,
  signServiceToken,
  type ServiceAuth,
  type ServiceJwk,
  type ServiceName,
  type ServiceScope,
} from "@repo/service-token";

process.env.NODE_ENV = "development";
process.env.SUPABASE_URL ??= "http://127.0.0.1:54321";
process.env.SUPABASE_SECRET_KEY ??= "test-secret";

const calls = { getUser: 0, sceneLookup: 0 };

// The only tokens the Supabase stand-ins accept.
const GOOD_JWT = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJnb29kIn0.Z29vZA";
const SESSION_ID = "5e550000-0000-4000-8000-000000000001";
const SESSION_JWT = `eyJhbGciOiJIUzI1NiJ9.${Buffer.from(JSON.stringify({ sub: "good", session_id: SESSION_ID })).toString("base64url")}.Z29vZA`;
const GOOD_SCENE = "b".repeat(64);

mock.module("@repo/supabase", () => ({
  supabase: {
    auth: {
      getUser: (token: string) => {
        calls.getUser++;
        return Promise.resolve({ data: { user: token === GOOD_JWT || token === SESSION_JWT ? { id: "user-jwt" } : null } });
      },
    },
  },
}));
mock.module("@repo/supabase/queries/overlays/overlays", () => ({
  getOverlayRoom: (_db: unknown, token: string) => {
    calls.sceneLookup++;
    return Promise.resolve({ data: token === GOOD_SCENE ? { id: "scene", user_id: "user-scene", items: [] } : null });
  },
  selectOverlayRooms: () => Promise.resolve({ data: [] }),
}));

// The real verifier with test keys. Swappable, so a test can stand in for an
// environment without WS_SERVICE_JWKS. Bun shares module mocks across files,
// so the real exports stay in place.
const realServiceAuth = await import("@/middleware/service-auth");
const wsAuth = (jwks?: { keys: ServiceJwk[] }) => createServiceAuth({ audience: "ws-server", jwks });
let serviceAuth: ServiceAuth = wsAuth();
mock.module("@/middleware/service-auth", () => ({
  ...realServiceAuth,
  serviceAuthConfigured: (scope: ServiceScope) => serviceAuth.configured(scope),
  authorizeService: (header: string | null, scope: ServiceScope) => serviceAuth.authorize(header, scope),
}));

const ingestNodes = await import("@repo/supabase/queries/ingest/nodes");
const { handleUpgrade } = await import("./upgrade");

let upgraded: { data: Record<string, unknown> } | null = null;
const server = {
  upgrade: (_req: Request, opts: { data: Record<string, unknown> }) => {
    upgraded = opts;
    return true;
  },
  requestIP: () => ({ address: "10.0.0.1" }),
} as never;

function upgrade(role: string, token: string, ip: string) {
  const url = `http://ws.local/ws?role=${role}&token=${encodeURIComponent(token)}`;
  return handleUpgrade(new Request(url, { headers: { "cf-connecting-ip": ip } }), server);
}

const JWT = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ4In0.c2lnbmF0dXJl";
const SCENE = "a".repeat(64);

beforeEach(() => {
  calls.getUser = 0;
  calls.sceneLookup = 0;
  upgraded = null;
});

describe("anonymous upgrades", () => {
  for (const role of ["subscriber"]) {
    test(`${role}: a token of neither shape never reaches Supabase`, async () => {
      const res = await upgrade(role, "not-a-token", `shape-${role}`);
      expect(res?.status).toBe(401);
      expect(calls).toEqual({ getUser: 0, sceneLookup: 0 });
    });

    test(`${role}: a JWT-shaped token only asks GoTrue`, async () => {
      await upgrade(role, JWT, `jwt-${role}`);
      expect(calls).toEqual({ getUser: 1, sceneLookup: 0 });
    });

    test(`${role}: a 64-hex token only looks up the scene`, async () => {
      await upgrade(role, SCENE, `hex-${role}`);
      expect(calls).toEqual({ getUser: 0, sceneLookup: 1 });
    });

    test(`${role}: rate limited per IP`, async () => {
      const statuses: number[] = [];
      for (let i = 0; i < 25; i++) statuses.push((await upgrade(role, SCENE, `burst-${role}`))!.status);
      expect(statuses.slice(0, 20).every((s) => s === 401)).toBe(true);
      expect(statuses.slice(20).every((s) => s === 429)).toBe(true);
      expect(calls.sceneLookup).toBe(20);
    });
  }
});

describe("subscriber token in the Authorization header", () => {
  function subscribe(ip: string, authorization?: string, queryToken?: string) {
    const query = queryToken === undefined ? "" : `&token=${encodeURIComponent(queryToken)}`;
    const headers: Record<string, string> = { "cf-connecting-ip": ip };
    if (authorization !== undefined) headers.authorization = authorization;
    return handleUpgrade(new Request(`http://ws.local/ws?role=subscriber${query}`, { headers }), server);
  }

  test("without a header, ?token= still upgrades", async () => {
    expect(await subscribe("hdr-none", undefined, GOOD_JWT)).toBeUndefined();
    expect(upgraded?.data).toMatchObject({ userId: "user-jwt", credential: { kind: "session" } });
  });

  test("a JWT in the header upgrades without ?token=", async () => {
    expect(await subscribe("hdr-jwt", `Bearer ${GOOD_JWT}`)).toBeUndefined();
    expect(upgraded?.data).toMatchObject({ role: "subscriber", userId: "user-jwt", credential: { kind: "session" } });
  });

  test("the sign-in session of a JWT is kept, so signing out can end the socket", async () => {
    expect(await subscribe("hdr-session", `Bearer ${SESSION_JWT}`)).toBeUndefined();
    expect(upgraded?.data).toMatchObject({ credential: { kind: "session", sessionId: SESSION_ID } });
  });

  test("a scene token in the header upgrades", async () => {
    expect(await subscribe("hdr-scene", `bearer ${GOOD_SCENE}`)).toBeUndefined();
    // modules/revoke re-checks scene sockets with the stored token, so it must be the header's.
    expect(upgraded?.data).toMatchObject({ userId: "user-scene", credential: { kind: "scene", token: GOOD_SCENE } });
  });

  test("the header wins over ?token=", async () => {
    expect(await subscribe("hdr-wins", `Bearer ${GOOD_JWT}`, "not-a-token")).toBeUndefined();
    expect(upgraded?.data).toMatchObject({ userId: "user-jwt" });
    expect(calls).toEqual({ getUser: 1, sceneLookup: 0 });
  });

  for (const bad of ["Basic x", "Bearer", "Bearer ", `Bearer ${GOOD_JWT} extra`, `Token ${GOOD_JWT}`]) {
    test(`a malformed header (${JSON.stringify(bad).slice(0, 20)}) falls back to ?token=`, async () => {
      expect(await subscribe(`hdr-bad-q-${bad}`, bad, GOOD_SCENE)).toBeUndefined();
      expect(upgraded?.data).toMatchObject({ userId: "user-scene" });
    });

    test(`a malformed header (${JSON.stringify(bad).slice(0, 20)}) without ?token= is a missing token`, async () => {
      const res = await subscribe(`hdr-bad-${bad}`, bad);
      expect(res?.status).toBe(401);
      expect(await res?.text()).toBe("Unauthorized: missing token");
      expect(upgraded).toBeNull();
    });
  }

  test("an invalid token in the header is refused", async () => {
    for (const bad of [JWT, SCENE, "not-a-token"]) {
      const res = await subscribe("hdr-invalid", `Bearer ${bad}`, GOOD_SCENE);
      expect(res?.status).toBe(401);
      expect(await res?.text()).toBe("Unauthorized: invalid token");
    }
    expect(upgraded).toBeNull();
  });
});

describe("upgrades with a service token", () => {
  const signing = new Map<ServiceName, string>();
  const keys: ServiceJwk[] = [];

  beforeAll(async () => {
    for (const svc of ["web-admin", "rest-api", "obs-auto-switcher"] as ServiceName[]) {
      const { privateKey, publicKey } = await generateKeyPair("EdDSA", { crv: "Ed25519", extractable: true });
      const pub = await exportJWK(publicKey);
      const kid = await calculateJwkThumbprint(pub);
      signing.set(svc, JSON.stringify({ ...(await exportJWK(privateKey)), kid, alg: "EdDSA", svc }));
      keys.push({ ...pub, kid, alg: "EdDSA", svc });
    }
  });

  beforeEach(() => {
    serviceAuth = wsAuth({ keys });
  });

  async function token(svc: ServiceName, scope: ServiceScope, options?: Parameters<typeof signServiceToken>[1]) {
    process.env.WS_SERVICE_SIGNING_JWK = signing.get(svc)!;
    resetSigningKey();
    return signServiceToken(scope, options);
  }

  test("a web-admin monitor token in ?token= upgrades", async () => {
    const res = await upgrade("monitor", await token("web-admin", "monitor"), "monitor-ok");
    expect(res).toBeUndefined();
    expect(upgraded?.data).toMatchObject({ role: "monitor", userId: "_monitor", source: "web-admin" });
  });

  test("the token is also accepted in the Authorization header", async () => {
    const req = new Request("http://ws.local/ws?role=monitor", {
      headers: { authorization: `Bearer ${await token("web-admin", "monitor")}` },
    });
    expect(await handleUpgrade(req, server)).toBeUndefined();
    expect(upgraded?.data).toMatchObject({ role: "monitor" });
  });

  test("an expired token is refused", async () => {
    setSystemTime(new Date(Date.now() - 5 * 60_000));
    const old = await token("web-admin", "monitor");
    setSystemTime();
    expect((await upgrade("monitor", old, "monitor-expired"))?.status).toBe(401);
    expect(upgraded).toBeNull();
  });

  test("a web-admin token for another action is refused", async () => {
    expect((await upgrade("monitor", await token("web-admin", "broadcast"), "monitor-scope"))?.status).toBe(401);
    expect(upgraded).toBeNull();
  });

  test("a monitor token from a service without the monitor grant is refused", async () => {
    expect((await upgrade("monitor", await token("rest-api", "monitor"), "monitor-policy"))?.status).toBe(401);
    expect(upgraded).toBeNull();
  });

  test("garbage, a shared secret or no token is refused", async () => {
    for (const bad of ["not-a-token", JWT, "shared-monitor-secret"]) {
      expect((await upgrade("monitor", bad, "monitor-bad"))?.status).toBe(401);
    }
    const res = await handleUpgrade(new Request("http://ws.local/ws?role=monitor"), server);
    expect(res?.status).toBe(401);
    expect(upgraded).toBeNull();
  });

  test("an auto switcher in test mode is marked as such", async () => {
    const headers = { authorization: `Bearer ${await token("obs-auto-switcher", "consumer")}` };
    for (const [query, dryRun] of [["", false], ["&dry_run=1", true]] as const) {
      expect(await handleUpgrade(new Request(`http://ws.local/ws?role=consumer&types=a${query}`, { headers }), server)).toBeUndefined();
      expect(upgraded?.data).toMatchObject({ role: "consumer", source: "obs-auto-switcher", dryRun });
    }
  });

  test("an ingest node connects while it is linked, or when that can't be read", async () => {
    const node = "aaaaaaaa-0000-4000-8000-00000000000a";
    const linked = spyOn(ingestNodes, "selectLinkedIngestNodeIds");
    const headers = { authorization: `Bearer ${await token("rest-api", "ingest-node", { node })}` };
    const dial = () => handleUpgrade(new Request("http://ws.local/ws?role=ingest-node", { headers }), server);

    linked.mockResolvedValueOnce([]);
    expect((await dial())?.status).toBe(401);
    expect(upgraded).toBeNull();

    linked.mockResolvedValueOnce([node]);
    expect(await dial()).toBeUndefined();
    expect(upgraded?.data).toMatchObject({ role: "ingest-node", ingestNodeId: node });

    upgraded = null;
    linked.mockRejectedValueOnce(new Error("db down"));
    expect(await dial()).toBeUndefined();
    expect(upgraded).not.toBeNull();
    linked.mockRestore();
  });

  test("without service keys the monitor is not configured", async () => {
    serviceAuth = wsAuth();
    expect((await upgrade("monitor", await token("web-admin", "monitor"), "monitor-off"))?.status).toBe(404);
    expect(upgraded).toBeNull();
  });
});
