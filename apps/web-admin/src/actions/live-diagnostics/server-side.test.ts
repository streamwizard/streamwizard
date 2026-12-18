import { afterAll, beforeEach, describe, expect, mock, test } from "bun:test";

// SWIRL-498: the "Server side" actions end to end with every store faked.
// The fake database answers every select with the whole row, secrets
// included, so a field that is passed on instead of picked shows up here.
// Module mocks are pass-throughs or neutral by default: bun shares them
// across test files.

const USER = "4f1b6a52-6a43-4b8e-9d0e-000000000001";
const NODE = "aaaaaaaa-0000-4000-8000-000000000001";
const INSTANCE = "cccccccc-0000-4000-8000-000000000003";
const LIVE = "dddddddd-0000-4000-8000-000000000004";
const INGEST = "eeeeeeee-0000-4000-8000-000000000005";
const KEY = "ffffffff-0000-4000-8000-000000000006";
const REF = "SWD-7K3M-Q9XA";
const T = Date.UTC(2026, 11, 18, 12);
const iso = (ms: number) => new Date(ms).toISOString();

// Every secret the stores hold. None may reach the section or a download.
const STREAM_KEY = "9f8e7d6c5b4a39281706f5e4d3c2b1a09f8e7d6c5b4a39281706f5e4d3c2b1a0";
const SESSION_SECRET = "c2VjcmV0LXNlc3Npb24tdmFsdWUtdGhhdC1pcy1sb25n";
const OBS_PASSWORD_CIPHER = "obs-ws-password-ciphertext-value";
const PASSPHRASE = "hunter2-passphrase-value";
const BEARER = "eyJhbGciOiJFZERTQSJ9.eyJzdWIiOiJ1c2VyIn0.c2lnbmF0dXJl";
const PHONE_IP = "203.0.113.9";
const PHONE_IP6 = "2001:db8:85a3:0:0:8a2e:370:7334";
const SECRETS = [STREAM_KEY, SESSION_SECRET, OBS_PASSWORD_CIPHER, PASSPHRASE, BEARER, "Bearer ", PHONE_IP, PHONE_IP6, "srt://", "node-tok"];
const BANNED_COLUMNS = /secret_|stream_key\b|_ciphertext|remote_ip|created_ip|output_key/;

const tables: Record<string, Record<string, unknown>[]> = {
  live_diagnostics: [{ user_id: USER, created_at: iso(T), files: [{ name: "a", from_ms: T - 60_000, to_ms: T }], note: STREAM_KEY }],
  live_sessions: [
    {
      id: LIVE,
      key_id: KEY,
      node_id: NODE,
      created_at: iso(T - 120_000),
      expires_at: iso(T + 3_600_000),
      ended_at: iso(T),
      revoked_at: null,
      latency_ms: 2000,
      wire_id: "0123456789abcdef",
      secret_ciphertext: SESSION_SECRET,
      secret_iv: SESSION_SECRET,
      secret_tag: SESSION_SECRET,
      created_ip: PHONE_IP,
    },
  ],
  ingest_sessions: [
    { id: INGEST, live_session_id: LIVE, node_id: NODE, protocol: "swl", started_at: iso(T - 100_000), ended_at: null, last_bitrate_kbps: 4000, remote_ip: PHONE_IP },
    { id: "eeeeeeee-0000-4000-8000-000000000007", live_session_id: LIVE, node_id: NODE, protocol: "swl", started_at: iso(T - 50_000), ended_at: null, last_bitrate_kbps: null, remote_ip: PHONE_IP6 },
  ],
  ingest_stream_keys: [{ id: KEY, label: `Cam ${STREAM_KEY}`, stream_key: STREAM_KEY }],
  obs_instances: [{ id: INSTANCE, node_id: NODE, user_id: USER, obs_ws_password_ciphertext: OBS_PASSWORD_CIPHER }],
  obs_nodes: [{ id: NODE, api_url: "https://node.test/" }],
  integrations_twitch: [{ twitch_user_id: "1234" }],
  stream_events: [{ created_at: iso(T - 10_000), event_data: { from_scene: "Live", to_scene: "BRB", reason: "auto_fallback", detail: `kbps low ${BEARER}` } }],
};
let selects: string[] = [];
let reads = 0;

function fakeClient() {
  return {
    from(table: string) {
      reads++;
      const rows = tables[table] ?? [];
      const q: Record<string, unknown> = {};
      for (const m of ["eq", "lte", "gte", "or", "order", "limit", "in"]) q[m] = () => q;
      q.select = (cols: string) => {
        selects.push(`${table}: ${cols}`);
        return q;
      };
      q.maybeSingle = async () => ({ data: rows[0] ?? null, error: null });
      q.then = (ok: (v: unknown) => unknown, fail: (e: unknown) => unknown) => Promise.resolve({ data: rows, error: null }).then(ok, fail);
      return q;
    },
  };
}

let admin = true;
const realAssertAdmin = await import("@/lib/auth/assert-admin");
mock.module("@/lib/auth/assert-admin", () => ({
  ...realAssertAdmin,
  assertAdmin: async () => {
    if (!admin) throw new Error("Not authorized");
    return "admin-user";
  },
}));
const envState: { LOKI_URL?: string } = {};
mock.module("@/lib/env", () => ({ env: envState }));
const realAdmin = await import("@repo/supabase/next/admin");
mock.module("@repo/supabase/next/admin", () => ({ ...realAdmin, createAdminClient: () => fakeClient(), supabaseAdmin: {} }));
let signed: unknown[][] = [];
const realSign = await import("@/lib/nodes/admin-node-token");
let fakeSign = true;
mock.module("@/lib/nodes/admin-node-token", () => ({
  signAdminNodeToken: async (...args: Parameters<typeof realSign.signAdminNodeToken>) => {
    if (!fakeSign) return realSign.signAdminNodeToken(...args);
    signed.push(args);
    return "node-tok";
  },
}));

// Influx: what the readers would hand back, secrets and addresses in the free text.
let decisions: unknown[] = [];
const realMetrics = await import("@repo/metrics");
mock.module("@repo/metrics", () => ({
  ...realMetrics,
  queryLiveIngestWindows: async () => [{ time: iso(T - 60_000), kbps: 4000, rtt_ms: 40, links_alive: 2 }],
  queryLiveObsOutputWindows: async () => [{ time: iso(T - 60_000), dropped_frames: 3, congestion_max: 0.2 }],
  queryLiveFeedStates: async () => [
    { time: iso(T - 90_000), state: "live" },
    { time: iso(T - 80_000), state: "degraded" },
  ],
  queryLiveSwitchDecisions: async () => decisions,
  queryLiveObsInstanceEvents: async () => [{ time: iso(T - 70_000), event: "crash", reason: `exit from ${PHONE_IP}` }],
  queryLiveApiErrors: async () => [{ time: iso(T - 65_000), action: "renew", reason: "rate_limited", status: 429 }],
}));

// The node (list + file) and Loki.
let fetched: string[] = [];
const OBS_LOG = [
  "10:00:00.000: [obs-websocket] client connected",
  `10:00:01.000: Stream started srt://ingest.test:7000?streamid=#!::r=x,m=request&passphrase=${PASSPHRASE}`,
  `10:00:02.000: Authorization: Bearer ${BEARER} from ${PHONE_IP}`,
  `10:00:03.000: key ${STREAM_KEY}`,
].join("\n");
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: string | URL) => {
  const url = String(input);
  fetched.push(url);
  if (url.startsWith("https://node.test/admin/instances/")) {
    if (url.endsWith("/obs-logs")) {
      return Response.json({
        files: [
          { name: "2026-12-18 11-50-00.txt", size_bytes: 1234, modified_ms: T },
          { name: "2026-12-17 08-00-00.txt", size_bytes: 99, modified_ms: T - 86_400_000 },
        ],
      });
    }
    return new Response(OBS_LOG, { headers: { "content-type": "text/plain" } });
  }
  if (url.startsWith("http://loki.test/")) {
    return Response.json({
      data: {
        result: [
          {
            stream: { service: "rest-api" },
            values: [[`${T - 30_000}000000`, `user=${USER} Authorization: Bearer ${BEARER} ip=${PHONE_IP} key=${STREAM_KEY} secret=${SESSION_SECRET}`]],
          },
          { stream: { service: "ingest" }, values: [[`${T - 20_000}000000`, `session ${LIVE} peer [${PHONE_IP6}]:5000`]] },
        ],
      },
    });
  }
  return new Response("unexpected", { status: 500 });
}) as typeof fetch;

afterAll(() => {
  globalThis.fetch = realFetch;
  fakeSign = false;
  admin = true;
});

const { downloadObsLogAction, getServerSideAction } = await import("./server-side");

beforeEach(() => {
  admin = true;
  envState.LOKI_URL = "http://loki.test";
  selects = [];
  reads = 0;
  signed = [];
  fetched = [];
  decisions = [{ time: iso(T - 40_000), outcome: "failed", reason: "low_bitrate", fromScene: "Live", toScene: "BRB", detail: null, error: `Bearer ${BEARER}`, sessionId: null }];
});

const noSecret = (text: string) => {
  for (const secret of SECRETS) expect(text).not.toContain(secret);
};

describe("getServerSideAction", () => {
  test("no secret and no IP anywhere in the section", async () => {
    const res = await getServerSideAction(REF);
    expect(res.error).toBeNull();
    const data = res.data!;
    noSecret(JSON.stringify(data));
    for (const s of selects) expect(s).not.toMatch(BANNED_COLUMNS);

    // ...and everything it should show is there.
    expect(data.sessions).toEqual([
      { id: LIVE, keyLabel: "Cam <redacted>", nodeId: NODE, createdAt: iso(T - 120_000), endedAt: iso(T), endKind: "ended", latencyMs: 2000 },
    ]);
    expect(data.ingest).toHaveLength(1);
    expect(data.obsOutput).toHaveLength(1);
    const titles = data.events.map((e) => e.title);
    expect(titles).toEqual(
      expect.arrayContaining(["Session started", "Connected", "Reconnected", "Feed degraded", "Switch failed: Live to BRB", "Cloud OBS crash", "API call failed: renew"]),
    );
    expect(data.failedEventSources).toEqual([]);
    expect(data.obsLogs).toEqual([{ name: "2026-12-18 11-50-00.txt", size_bytes: 1234, modified_ms: T }]);
    expect(data.logs).toHaveLength(2);
    expect(signed).toEqual([["admin-user", NODE, "admin:instances", INSTANCE]]);
  });

  test("the Loki download text is built from redacted lines", async () => {
    const { logText } = await import("@/components/live-diagnostics/server-side-lists");
    const data = (await getServerSideAction(REF)).data!;
    const text = logText(data.logs as never);
    expect(text).toContain(`user=${USER}`);
    expect(text).toContain(LIVE);
    noSecret(text);
  });

  test("without decision points the event log's switches are shown, redacted", async () => {
    decisions = [];
    const data = (await getServerSideAction(REF)).data!;
    expect(data.events.map((e) => e.title)).toContain("Switch: Live to BRB");
    noSecret(JSON.stringify(data));
  });

  test("no LOKI_URL: logs are not configured and Loki is never asked", async () => {
    delete envState.LOKI_URL;
    const data = (await getServerSideAction(REF)).data!;
    expect(data.logs).toBe("not_configured");
    expect(fetched.some((u) => u.includes("loki"))).toBe(false);
  });

  test("a failing source leaves the rest", async () => {
    envState.LOKI_URL = "http://down.test";
    const data = (await getServerSideAction(REF)).data!;
    expect(data.logs).toBeNull();
    expect(data.sessions).not.toBeNull();
  });

  test("not an admin, or not a ref: nothing is read", async () => {
    admin = false;
    expect(await getServerSideAction(REF)).toEqual({ data: null, error: "Forbidden" });
    admin = true;
    expect((await getServerSideAction("SWD-x' or 1=1")).data).toBeNull();
    expect(reads).toBe(0);
  });
});

describe("downloadObsLogAction", () => {
  test("the node's file, redacted again, from the bundle user's instance", async () => {
    const res = await downloadObsLogAction({ ref: REF, name: "2026-12-18 11-50-00.txt" });
    expect(res.error).toBeNull();
    expect(fetched).toEqual([`https://node.test/admin/instances/${INSTANCE}/obs-logs/2026-12-18%2011-50-00.txt`]);
    expect(res.data).toContain("[obs-websocket] client connected");
    noSecret(res.data!);
    expect(signed).toEqual([["admin-user", NODE, "admin:instances", INSTANCE]]);
  });

  test("a bad name never reaches the node", async () => {
    for (const name of ["../../etc/passwd", "a/b.txt", "..\\x.txt", "log.txt.gz", "x".repeat(101) + ".txt", "%2e%2e.txt"]) {
      expect(await downloadObsLogAction({ ref: REF, name })).toEqual({ data: null, error: expect.any(String) });
    }
    expect(fetched).toEqual([]);
  });

  test("admin only", async () => {
    admin = false;
    expect(await downloadObsLogAction({ ref: REF, name: "2026-12-18 11-50-00.txt" })).toEqual({ data: null, error: "Forbidden" });
    expect(fetched).toEqual([]);
  });
});
