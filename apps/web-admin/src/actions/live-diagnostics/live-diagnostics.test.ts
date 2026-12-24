import { afterAll, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import type { LiveDiagnosticsBundle } from "@repo/supabase/queries/live/diagnostics";
import { keepAdminLog } from "@/lib/admin-log/test-admin-log";

// What staff can open of a bundle, with every store faked. The fake database
// answers every select with the whole row, secrets included, so a field that is
// passed on instead of picked shows up here.

const USER = "4f1b6a52-6a43-4b8e-9d0e-000000000001";
const OTHER_USER = "4f1b6a52-6a43-4b8e-9d0e-000000000002";
const ADMIN = "9d0e6a52-6a43-4b8e-9d0e-000000000009";
const NODE = "aaaaaaaa-0000-4000-8000-000000000001";
const INSTANCE = "cccccccc-0000-4000-8000-000000000003";
const LIVE = "dddddddd-0000-4000-8000-000000000004";
const INGEST = "eeeeeeee-0000-4000-8000-000000000005";
const KEY = "ffffffff-0000-4000-8000-000000000006";
const REF = "SWD-7K3M-Q9XA";
const OTHER_REF = "SWD-0000-0001";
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
  live_diagnostics: [
    { ref: REF, user_id: USER, created_at: iso(T), files: [{ name: "app-log.txt.gz", from_ms: T - 60_000, to_ms: T }], note: STREAM_KEY },
    { ref: OTHER_REF, user_id: OTHER_USER, created_at: iso(T), files: [{ name: "crashes.txt.gz", from_ms: null, to_ms: null }], note: null },
  ],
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
/** Tables whose reads fail, and Influx readers that throw. */
const failTables = new Set<string>();
const failing = new Set<string>();

/** Storage: the stored (gzip) objects by path, and every path read or linked. */
let objects: Record<string, Uint8Array<ArrayBuffer>> = {};
let opened: string[] = [];

function fakeClient() {
  return {
    storage: {
      from: (bucket: string) => ({
        download: async (path: string) => {
          opened.push(`${bucket}/${path}`);
          const body = objects[path];
          return body ? { data: new Blob([body]), error: null } : { data: null, error: new Error("Object not found") };
        },
        createSignedUrl: async (path: string, seconds: number, { download }: { download: string }) => {
          opened.push(`${bucket}/${path}`);
          return { data: { signedUrl: `https://storage.test/${path}?for=${seconds}&as=${download}` }, error: null };
        },
      }),
    },
    from(table: string) {
      reads++;
      let rows = tables[table] ?? [];
      const q: Record<string, unknown> = {};
      for (const m of ["lte", "gte", "or", "order", "limit", "in"]) q[m] = () => q;
      q.eq = (column: string, value: unknown) => {
        rows = rows.filter((row) => !(column in row) || row[column] === value);
        return q;
      };
      q.select = (cols: string) => {
        selects.push(`${table}: ${cols}`);
        return q;
      };
      const error = failTables.has(table) ? new Error(`${table} down`) : null;
      q.maybeSingle = async () => ({ data: error ? null : (rows[0] ?? null), error });
      q.then = (ok: (v: unknown) => unknown, fail: (e: unknown) => unknown) => Promise.resolve({ data: error ? null : rows, error }).then(ok, fail);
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
    return ADMIN;
  },
}));
const envState: { LOKI_URL?: string } = {};
mock.module("@/lib/env", () => ({ env: envState }));
const realAdmin = await import("@repo/supabase/next/admin");
mock.module("@repo/supabase/next/admin", () => ({ ...realAdmin, createAdminClient: () => fakeClient(), supabaseAdmin: {} }));
let signed: unknown[] = [];
const signToken = spyOn(await import("@repo/node-token"), "signNodeToken").mockImplementation(async (token) => {
  signed.push(token);
  return "node-tok";
});
/** The one token a node gets for this bundle. */
const NODE_TOKEN = { userId: ADMIN, nodeId: NODE, scope: "admin:instances", instanceId: INSTANCE, role: "admin" };
const report = spyOn(await import("@repo/sentry"), "reportError").mockImplementation(() => {});
const { rows: logRows, insert: insertLogRow } = await keepAdminLog();
/** A row of the admin log about the bundle's user. */
const logRow = (action: string, target: string, result = "done") => ({
  actor_user_id: ADMIN,
  action: `live-diagnostics.${action}`,
  subject_user_id: USER,
  target,
  result,
});

// Influx: what the readers would hand back, secrets and addresses in the free text.
let decisions: unknown[] = [];
const realMetrics = await import("@repo/metrics");
const influx = <T>(name: string, value: () => T) => async () => {
  if (failing.has(name)) throw new Error(`${name} timed out`);
  return value();
};
mock.module("@repo/metrics", () => ({
  ...realMetrics,
  queryLiveIngestWindows: influx("ingest", () => [{ time: iso(T - 60_000), kbps: 4000, rtt_ms: 40, loss_pct: 1.5, links_alive: 2 }]),
  queryLiveObsOutputWindows: influx("obs-output", () => [{ time: iso(T - 60_000), dropped_frames: 3, congestion_max: 0.2 }]),
  queryLiveFeedStates: influx("feed", () => [
    { time: iso(T - 90_000), state: "live" },
    { time: iso(T - 80_000), state: "degraded" },
    { time: iso(T - 75_000), state: "recovering" },
  ]),
  queryLiveSwitchDecisions: influx("decisions", () => decisions),
  queryLiveObsInstanceEvents: influx("obs-events", () => [{ time: iso(T - 70_000), event: "crash", reason: `exit from ${PHONE_IP}` }]),
  queryLiveApiErrors: influx("api-errors", () => [{ time: iso(T - 65_000), action: "renew", reason: "rate_limited", status: 429 }]),
}));

// The node (list + file) and Loki.
let fetched: string[] = [];
const OBS_LOG = [
  "10:00:00.000: [obs-websocket] client connected",
  `10:00:01.000: Stream started srt://ingest.test:7000?streamid=#!::r=x,m=request&passphrase=${PASSPHRASE}`,
  `10:00:02.000: Authorization: Bearer ${BEARER} from ${PHONE_IP}`,
  `10:00:03.000: key ${STREAM_KEY}`,
].join("\n");
const obsLog = () => new Response(OBS_LOG, { headers: { "content-type": "text/plain" } });
const obsLogList = () =>
  Response.json({
    files: [
      { name: "2026-12-18 11-50-00.txt", size_bytes: 1234, modified_ms: T },
      { name: "2026-12-17 08-00-00.txt", size_bytes: 99, modified_ms: T - 86_400_000 },
    ],
  });
let nodeFile = obsLog;
let nodeList = obsLogList;
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: string | URL) => {
  const url = String(input);
  fetched.push(url);
  if (url.startsWith("https://node.test/admin/instances/")) {
    return url.endsWith("/obs-logs") ? nodeList() : nodeFile();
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
  signToken.mockRestore();
  report.mockRestore();
});

const { downloadBundleFileAction, viewBundleFileAction } = await import("./files");
const { downloadObsLogAction, getServerLogsAction, viewObsLogAction } = await import("./server-logs");
const { loadServerSide } = await import("@/lib/live-diagnostics/server-side");

const ctx = () => ({ userId: ADMIN, adminClient: fakeClient() as never });

/**
 * The whole server side as the bundle page gets it: the core on the page (after
 * the page's admin check), the logs from the action when the Server logs tab
 * opens. The action's admin and ref checks come first.
 */
async function getServerSideAction(ref: string) {
  const logs = await getServerLogsAction(ref);
  if (!logs.data) return { data: null, error: logs.error };
  const core = await loadServerSide(ctx(), tables.live_diagnostics![0] as unknown as LiveDiagnosticsBundle);
  return { data: { ...core, ...logs.data }, error: null };
}
const { fetchObsLog, MAX_LOG_BYTES } = await import("@/lib/live-diagnostics/obs-logs");
const { MAX_LINE } = await import("@/lib/live-diagnostics/view-text");
const { LINE_CUT } = await import("@repo/schemas/redact");

beforeEach(() => {
  admin = true;
  envState.LOKI_URL = "http://loki.test";
  selects = [];
  reads = 0;
  signed = [];
  fetched = [];
  opened = [];
  report.mockClear();
  objects = { [APP_LOG_PATH]: Bun.gzipSync(new TextEncoder().encode(APP_LOG)) };
  failTables.clear();
  failing.clear();
  nodeFile = obsLog;
  nodeList = obsLogList;
  decisions = [{ time: iso(T - 40_000), outcome: "failed", reason: "low_bitrate", fromScene: "Live", toScene: "BRB", detail: null, error: `Bearer ${BEARER}`, sessionId: null }];
});

const APP_LOG_PATH = `${USER}/${REF}/app-log.txt.gz`;
// Phone log lines that slipped past the phone's own redaction.
const APP_LOG = [
  "12:00:00.000 I Live: connected over 2 links",
  `12:00:01.000 W Net: Authorization: Bearer ${BEARER}`,
  `12:00:02.000 W Net: token ${BEARER}`,
  `12:00:03.000 I Srt: srt://ingest.test:7000?streamid=${STREAM_KEY}`,
  `12:00:04.000 I Key: ${STREAM_KEY}`,
  "12:00:05.000 I Live: done",
].join("\n");
const TAIL_MARKER = /^# showing the last 2 MiB of \d+\.\d MiB; download for all of it$/;

const noSecret = (text: string) => {
  for (const secret of SECRETS) expect(text).not.toContain(secret);
};

describe("server side: page core and getServerLogsAction", () => {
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
    expect(signed).toEqual([NODE_TOKEN]);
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

  test("a node without the log routes: not available, not a failure", async () => {
    nodeList = () => new Response("404 Not Found", { status: 404 });
    const data = (await getServerSideAction(REF)).data!;
    expect(data.obsLogs).toBe("not_available");
    expect(data.logs).toHaveLength(2);
    expect(report).not.toHaveBeenCalled();
  });

  test("a node or a Loki that answers something else is named in the error, never quoted", async () => {
    nodeList = () => new Response(`<html>${STREAM_KEY}</html>`);
    expect((await getServerSideAction(REF)).data!.obsLogs).toBeNull();
    nodeList = () => Response.json({ files: [{ name: STREAM_KEY }] });
    expect((await getServerSideAction(REF)).data!.obsLogs).toBeNull();
    const reported = report.mock.calls.map(([error, tag]) => [(error as Error).message, tag]);
    expect(reported).toEqual([
      ["answer isn't JSON", "live-diagnostics.obs-logs"],
      ["answer has another shape than expected", "live-diagnostics.obs-logs"],
    ]);
    expect(report.mock.calls.every(([error]) => (error as Error).cause === undefined)).toBe(true);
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
    expect(signed).toEqual([NODE_TOKEN]);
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

describe("a failing source leaves the rest", () => {
  test("Influx readers that throw: their part is null or named, the rest shows", async () => {
    for (const name of ["ingest", "obs-output", "feed", "decisions", "obs-events", "api-errors"]) failing.add(name);
    const data = (await getServerSideAction(REF)).data!;
    expect(data.ingest).toBeNull();
    expect(data.obsOutput).toBeNull();
    expect(data.failedEventSources.sort()).toEqual(["API errors", "Feed state", "OBS events", "Scene switches"]);
    expect(data.sessions).toHaveLength(1);
    expect(data.events.map((e) => e.title)).toContain("Session started");
    expect(Array.isArray(data.logs)).toBe(true);
  });

  test("Supabase session reads that fail: sessions null, Influx and logs still there", async () => {
    failTables.add("ingest_sessions");
    const data = (await getServerSideAction(REF)).data!;
    expect(data.sessions).toBeNull();
    expect(data.failedEventSources).toEqual(["Sessions"]);
    expect(data.ingest).toHaveLength(1);
    expect(Array.isArray(data.obsLogs)).toBe(true);
  });

  test("the scene-switch fallback failing is named, not fatal", async () => {
    decisions = [];
    failTables.add("stream_events");
    const data = (await getServerSideAction(REF)).data!;
    expect(data.failedEventSources).toEqual(["Scene switches"]);
    expect(data.events.some((e) => e.kind === "switch")).toBe(false);
    expect(data.sessions).toHaveLength(1);
  });

  test("an instance read error is a node failure, not \"no Cloud OBS\"", async () => {
    failTables.add("obs_instances");
    expect((await getServerSideAction(REF)).data!.obsLogs).toBeNull();
    failTables.clear();
    failTables.add("obs_nodes");
    expect((await getServerSideAction(REF)).data!.obsLogs).toBeNull();
  });

  test("feed states: degraded and down are problems, live and recovering are not", async () => {
    const feed = (await getServerSideAction(REF)).data!.events.filter((e) => e.kind === "feed");
    expect(feed.map((e) => [e.title, e.problem])).toEqual([
      ["Feed live", false],
      ["Feed degraded", true],
      ["Feed recovering", false],
    ]);
  });
});

describe("OBS log size and time caps", () => {
  test("a streamed log over the cap (no Content-Length) is refused and the stream cancelled", async () => {
    let cancelled = false;
    let sent = 0;
    const chunk = new TextEncoder().encode(`${"x".repeat(1023)}\n`.repeat(1024));
    nodeFile = () =>
      new Response(
        new ReadableStream<Uint8Array>({
          pull(c) {
            sent += chunk.byteLength;
            c.enqueue(chunk);
          },
          cancel() {
            cancelled = true;
          },
        }),
      );
    const res = await downloadObsLogAction({ ref: REF, name: "2026-12-18 11-50-00.txt" });
    expect(res.data).toBeNull();
    expect(cancelled).toBe(true);
    expect(sent).toBeLessThanOrEqual(MAX_LOG_BYTES + 2 * chunk.byteLength);
  });

  test("a long OBS line is cut before it is redacted", async () => {
    nodeFile = () => new Response(`ok\n${"word ".repeat(20_000)}${STREAM_KEY}\nend`);
    const text = (await downloadObsLogAction({ ref: REF, name: "2026-12-18 11-50-00.txt" })).data!;
    const lines = text.split("\n");
    expect(lines[1]!.length).toBeLessThanOrEqual(MAX_LINE + LINE_CUT.length);
    expect(lines[1]!.endsWith(LINE_CUT)).toBe(true);
    expect(lines[2]).toBe("end");
    noSecret(text);
  });

  test("a node that doesn't answer is given up on after the timeout", async () => {
    const saved = globalThis.fetch;
    globalThis.fetch = ((_url: string, init?: RequestInit) =>
      new Promise((_resolve, reject) => init?.signal?.addEventListener("abort", () => reject(init.signal!.reason)))) as unknown as typeof fetch;
    try {
      const t0 = performance.now();
      await expect(fetchObsLog(ctx(), USER, "2026-12-18 11-50-00.txt", 30)).rejects.toThrow();
      expect(performance.now() - t0).toBeLessThan(1000);
    } finally {
      globalThis.fetch = saved;
    }
  });
});


describe("viewBundleFileAction", () => {
  const view = (name = "app-log.txt.gz") => viewBundleFileAction({ ref: REF, name });

  test("the bundle user's file, inflated, every line redacted again", async () => {
    const res = await view();
    expect(res.error).toBeNull();
    expect(opened).toEqual([`live-diagnostics/${APP_LOG_PATH}`]);
    const lines = res.data!.split("\n");
    expect(lines).toHaveLength(6);
    expect(lines[0]).toBe("12:00:00.000 I Live: connected over 2 links");
    expect(lines[5]).toBe("12:00:05.000 I Live: done");
    noSecret(res.data!);
  });

  test("admin only: nothing is read", async () => {
    admin = false;
    expect(await view()).toEqual({ data: null, error: "Forbidden" });
    expect(reads).toBe(0);
    expect(opened).toEqual([]);
  });

  test("a name the bundle doesn't list, or a path, is never read", async () => {
    objects[`${OTHER_USER}/${OTHER_REF}/crashes.txt.gz`] = objects[APP_LOG_PATH]!;
    const otherUsersFile = `../../${OTHER_USER}/${OTHER_REF}/crashes.txt.gz`;
    for (const name of ["crash.txt.gz", "crashes.txt.gz", "a", otherUsersFile, "../app-log.txt.gz", "app-log.txt.gz/../a", "%2e%2e/app-log.txt.gz", "APP-LOG.TXT.GZ"]) {
      expect(await view(name)).toEqual({ data: null, error: expect.any(String) });
      expect(await downloadBundleFileAction({ ref: REF, name })).toEqual({ data: null, error: expect.any(String) });
    }
    for (const ref of ["SWD-x/../y", `${REF}/..`, "SWD-ZZZZ-ZZZZ"]) {
      expect(await viewBundleFileAction({ ref, name: "app-log.txt.gz" })).toEqual({ data: null, error: expect.any(String) });
    }
    expect(opened).toEqual([]);
  });

  test("a file over 2 MiB: its last 2 MiB from a line start, after the marker, still redacted", async () => {
    const line = (i: number) => `${String(i).padStart(8, "0")} I Live: ${i % 7 === 0 ? `Bearer ${BEARER}` : "frame sent ok"} ${"z".repeat(60)}`;
    const big = Array.from({ length: 40_000 }, (_, i) => line(i)).join("\n");
    objects[APP_LOG_PATH] = Bun.gzipSync(new TextEncoder().encode(big));
    const lines = (await view()).data!.split("\n");
    expect(lines[0]).toMatch(TAIL_MARKER);
    expect(lines[1]).toMatch(/^\d{8} I Live: /);
    expect(lines.at(-1)).toBe(line(39_999));
    noSecret(lines.join("\n"));
  });

  test("a file that inflates past the cap is refused, not inflated whole", async () => {
    const member = Bun.gzipSync(new Uint8Array(16 * 1024 * 1024));
    objects[APP_LOG_PATH] = new Uint8Array(await new Blob(Array(5).fill(member)).arrayBuffer());
    expect(await view()).toEqual({ data: null, error: "That file is too large to show. Download it instead." });
  });

  test("a missing object is an error, not empty text", async () => {
    delete objects[APP_LOG_PATH];
    expect((await view()).data).toBeNull();
  });
});

describe("downloadBundleFileAction", () => {
  test("a link of 5 minutes to the file of the bundle's user", async () => {
    expect(await downloadBundleFileAction({ ref: REF, name: "app-log.txt.gz" })).toEqual({
      data: `https://storage.test/${APP_LOG_PATH}?for=300&as=app-log.txt.gz`,
      error: null,
    });
    expect(opened).toEqual([`live-diagnostics/${APP_LOG_PATH}`]);
  });

  test("admin only: nothing is read or linked", async () => {
    admin = false;
    expect(await downloadBundleFileAction({ ref: REF, name: "app-log.txt.gz" })).toEqual({ data: null, error: "Forbidden" });
    expect(reads).toBe(0);
    expect(opened).toEqual([]);
  });
});

describe("the admin log", () => {
  const OBS_FILE = { ref: REF, name: "2026-12-18 11-50-00.txt" };
  const FILE = { ref: REF, name: "app-log.txt.gz" };
  const OPENS = [
    ["read-file", `${REF}/app-log.txt.gz`, () => viewBundleFileAction(FILE)],
    ["download-file", `${REF}/app-log.txt.gz`, () => downloadBundleFileAction(FILE)],
    ["read-obs-log", `${REF}/2026-12-18_11-50-00.txt`, () => viewObsLogAction(OBS_FILE)],
    ["download-obs-log", `${REF}/2026-12-18_11-50-00.txt`, () => downloadObsLogAction(OBS_FILE)],
  ] as const;

  test.each(OPENS)("%s adds a row each time: who, whose, which", async (action, target, open) => {
    expect((await open()).error).toBeNull();
    await open();
    // The table takes these characters for a target (admin_actions).
    expect(target).toMatch(/^[A-Za-z0-9_.:/-]{1,200}$/);
    expect(logRows).toEqual([logRow(action, target), logRow(action, target)]);
  });

  test.each(OPENS)("%s gives nothing when the row can't be written", async (_action, _target, open) => {
    insertLogRow.mockRejectedValueOnce(new Error("no such table"));
    expect(await open()).toEqual({ data: null, error: expect.stringContaining("nothing was opened") });
  });

  test("the server logs come with one row an hour per bundle", async () => {
    insertLogRow.mockRejectedValueOnce(new Error("no such table"));
    const fresh = tables.live_diagnostics![0]!;
    tables.live_diagnostics!.push({ ...fresh, ref: "SWD-0000-0002" });
    expect(await getServerLogsAction("SWD-0000-0002")).toEqual({ data: null, error: expect.stringContaining("nothing was opened") });
    expect((await getServerLogsAction("SWD-0000-0002")).error).toBeNull();
    await getServerLogsAction("SWD-0000-0002");
    tables.live_diagnostics!.pop();
    expect(logRows).toEqual([logRow("read-server-logs", "SWD-0000-0002")]);
  });

  test("a file that can't be read is a failed row", async () => {
    delete objects[APP_LOG_PATH];
    await viewBundleFileAction(FILE);
    expect(logRows).toEqual([logRow("read-file", `${REF}/app-log.txt.gz`, "failed")]);
  });
});

describe("viewObsLogAction", () => {
  test("the node's file through the download path, redacted", async () => {
    const res = await viewObsLogAction({ ref: REF, name: "2026-12-18 11-50-00.txt" });
    expect(fetched).toEqual([`https://node.test/admin/instances/${INSTANCE}/obs-logs/2026-12-18%2011-50-00.txt`]);
    expect(signed).toEqual([NODE_TOKEN]);
    expect(res.data).toContain("[obs-websocket] client connected");
    noSecret(res.data!);
  });

  test("a log over 2 MiB: the marker, then its last 2 MiB from a line start", async () => {
    nodeFile = () => new Response(Array.from({ length: 50_000 }, (_, i) => `10:00:00.000: line ${i} ${"y".repeat(50)}`).join("\n"));
    const lines = (await viewObsLogAction({ ref: REF, name: "2026-12-18 11-50-00.txt" })).data!.split("\n");
    expect(lines[0]).toMatch(/^# showing the last 2 MiB of the \d+\.\d MiB fetched$/);
    expect(lines[1]).toMatch(/^10:00:00\.000: line \d+ y+$/);
    expect(lines.at(-1)).toStartWith("10:00:00.000: line 49999 ");
  });

  test("admin only, and a bad name never reaches the node", async () => {
    admin = false;
    expect(await viewObsLogAction({ ref: REF, name: "2026-12-18 11-50-00.txt" })).toEqual({ data: null, error: "Forbidden" });
    admin = true;
    expect((await viewObsLogAction({ ref: REF, name: "../../etc/passwd" })).data).toBeNull();
    expect(fetched).toEqual([]);
  });
});
