import { afterAll, beforeAll, beforeEach, describe, expect, it, mock, setSystemTime, spyOn } from "bun:test";
import { randomBytes } from "crypto";
import { Hono } from "hono";

// What a node asks about its running sessions: GET /sessions/:id every minute
// (a 404 with `revoked: true` ends the stream, any other failure lets it go
// on), what rest-api reports when a session can't open, and
// POST /me/sessions/end-open when the node starts.

mock.module("@repo/supabase", () => ({ supabase: {} }));
mock.module("@/env", () => ({ env: { NODE_TOKEN_PUBLIC_JWKS: undefined, WS_SERVER_URL: "ws://ws.test" } }));

const nodeQueries = await import("@repo/supabase/queries/ingest/nodes");
const ingestQueries = await import("@repo/supabase/queries/ingest/ingest");
const sessionQueries = await import("@repo/supabase/queries/ingest/node-sessions");
const sentry = await import("@repo/sentry");
const wsServer = await import("@/lib/ws-server");
const access = await import("@/modules/live-sessions/access");

const NODE = "aaaaaaaa-0000-4000-8000-000000000011";
const NODE_KEY = `ingest-recheck-node-${randomBytes(8).toString("hex")}`;
const SESSION = "5e550000-0000-4000-8000-000000000011";
const USER = "0e0e0000-0000-4000-8000-000000000011";
/** A key id of its own per test: reports are throttled per key. */
const newKeyId = () => crypto.randomUUID();

let app: Hono;
let resetKeyFailures: () => void;
let nodeByKey: ReturnType<typeof spyOn<typeof nodeQueries, "lookupIngestNodeByApiKeyHash">>;
let valid: ReturnType<typeof spyOn<typeof sessionQueries, "getValidIngestSession">>;
let endOpen: ReturnType<typeof spyOn<typeof sessionQueries, "endOpenIngestSessionsForNode">>;
let outputKeys: ReturnType<typeof spyOn<typeof ingestQueries, "getOutputKeysForKey">>;
let endOne: ReturnType<typeof spyOn<typeof ingestQueries, "endIngestSession">>;
let insert: ReturnType<typeof spyOn<typeof ingestQueries, "insertIngestSession">>;
let owner: ReturnType<typeof spyOn<typeof ingestQueries, "getStreamKeyOwner">>;
let mayKeep: ReturnType<typeof spyOn<typeof access, "accountMayKeepSessions">>;
let report: ReturnType<typeof spyOn<typeof sentry, "reportError">>;
let wsEnd: ReturnType<typeof spyOn<typeof wsServer, "endIngestSessionOnWsServer">>;
let broadcast: ReturnType<typeof spyOn<typeof wsServer, "postInternalBroadcast">>;

beforeAll(async () => {
  nodeByKey = spyOn(nodeQueries, "lookupIngestNodeByApiKeyHash").mockResolvedValue(NODE);
  spyOn(ingestQueries, "touchStreamKey").mockResolvedValue(undefined);
  spyOn(wsServer, "registerIngestSessionOnWs").mockResolvedValue(undefined);
  valid = spyOn(sessionQueries, "getValidIngestSession");
  endOpen = spyOn(sessionQueries, "endOpenIngestSessionsForNode");
  outputKeys = spyOn(ingestQueries, "getOutputKeysForKey");
  endOne = spyOn(ingestQueries, "endIngestSession");
  insert = spyOn(ingestQueries, "insertIngestSession");
  owner = spyOn(ingestQueries, "getStreamKeyOwner");
  mayKeep = spyOn(access, "accountMayKeepSessions");
  spyOn(access, "accountMayOpenSession").mockResolvedValue(true);
  report = spyOn(sentry, "reportError");
  wsEnd = spyOn(wsServer, "endIngestSessionOnWsServer");
  broadcast = spyOn(wsServer, "postInternalBroadcast");

  const { ingestNodeRoutes } = await import("@/modules/ingest-nodes/routes");
  ({ resetKeyFailures } = await import("./sessions"));
  app = new Hono();
  app.route("/api/ingest-nodes", ingestNodeRoutes);
});
afterAll(() => mock.restore());

beforeEach(() => {
  resetKeyFailures();
  mayKeep.mockReset().mockResolvedValue(true);
  report.mockReset().mockReturnValue(undefined);
  wsEnd.mockReset().mockResolvedValue(undefined);
  broadcast.mockReset().mockResolvedValue(undefined);
  endOne.mockReset().mockResolvedValue({ user_id: USER, firstReport: true });
  outputKeys.mockReset().mockResolvedValue({ data: [{ output_key: "out-1" }, { output_key: "out-2" }], error: null });
  valid.mockReset();
  endOpen.mockReset();
  insert.mockReset().mockResolvedValue({ data: { id: SESSION }, error: null } as never);
  owner.mockReset();
});

const call = (method: string, path: string, body?: unknown, key: string | null = NODE_KEY) =>
  app.request(`/api/ingest-nodes${path}`, {
    method,
    headers: { "Content-Type": "application/json", ...(key ? { Authorization: `Bearer ${key}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

describe("GET /sessions/:id", () => {
  it("answers a valid session with its current output keys and passphrase, and only those", async () => {
    const keyId = newKeyId();
    valid.mockResolvedValue({ user_id: USER, key_id: keyId, srt_passphrase: null });
    const res = await call("GET", `/sessions/${SESSION}`);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual({ output_keys: ["out-1", "out-2"], srt_passphrase: null });
    // The calling node, and the product a session needs to open.
    expect(valid.mock.calls[0]!.slice(1)).toEqual([SESSION, NODE, "cloud_obs"]);
    expect(outputKeys.mock.calls[0]![1]).toBe(keyId);
  });

  it("answers the key's passphrase as it is now", async () => {
    valid.mockResolvedValue({ user_id: USER, key_id: newKeyId(), srt_passphrase: "Changed-pass-456" });
    expect(await (await call("GET", `/sessions/${SESSION}`)).json()).toMatchObject({ srt_passphrase: "Changed-pass-456" });
  });

  it("a passphrase that can't be read is a 500, never a session without one", async () => {
    valid.mockRejectedValue(new Error("Token encryption key k9 is not configured"));
    const res = await call("GET", `/sessions/${SESSION}`);
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "Could not check the session" });
  });

  it("more than 100 checks at once get a 429 with Retry-After, before the database is asked", async () => {
    valid.mockResolvedValue({ user_id: USER, key_id: newKeyId(), srt_passphrase: null });
    const answers = await Promise.all(Array.from({ length: 130 }, () => call("GET", `/sessions/${SESSION}`)));
    const refused = answers.filter((res) => res.status === 429);
    expect(refused.length).toBeGreaterThan(0);
    expect(refused[0]!.headers.get("retry-after")).toBe("1");
    expect(await refused[0]!.json()).toEqual({ error: "Too many requests" });
    expect(valid).toHaveBeenCalledTimes(130 - refused.length);
  });

  it("answers revoked when the session is no longer valid", async () => {
    valid.mockResolvedValue(null);
    const res = await call("GET", `/sessions/${SESSION}`);
    expect(res.status).toBe(404);
    expect(await res.json()).toMatchObject({ revoked: true });
  });

  it("answers revoked for an account that may not stream any more, also while its key is still on", async () => {
    valid.mockResolvedValue({ user_id: USER, key_id: newKeyId(), srt_passphrase: null });
    mayKeep.mockResolvedValue(false);
    const res = await call("GET", `/sessions/${SESSION}`);
    expect(res.status).toBe(404);
    expect(await res.json()).toMatchObject({ revoked: true });
    expect(mayKeep.mock.calls).toEqual([[USER]]);
  });

  it("an account that can't be read is a 500, never revoked", async () => {
    valid.mockResolvedValue({ user_id: USER, key_id: newKeyId(), srt_passphrase: null });
    mayKeep.mockRejectedValue(new Error("recheck ban read refused"));
    const res = await call("GET", `/sessions/${SESSION}`);
    expect(res.status).toBe(500);
    expect(await res.json()).not.toHaveProperty("revoked");
  });

  it("a failed session lookup is a 500, never revoked", async () => {
    valid.mockRejectedValue(new Error("recheck lookup refused"));
    const res = await call("GET", `/sessions/${SESSION}`);
    expect(res.status).toBe(500);
    expect(await res.json()).not.toHaveProperty("revoked");
    // Every session asks again each minute: one report, not one per check.
    await call("GET", `/sessions/${SESSION}`);
    expect(report).toHaveBeenCalledTimes(1);
  });

  it("output keys that can't be read are a 500, never an empty list", async () => {
    valid.mockResolvedValue({ user_id: USER, key_id: newKeyId(), srt_passphrase: null });
    outputKeys.mockResolvedValue({ data: null, error: new Error("no key for this id") });
    const res = await call("GET", `/sessions/${SESSION}`);
    expect(res.status).toBe(500);
    expect(await res.json()).not.toHaveProperty("output_keys");
    expect(report).toHaveBeenCalledTimes(1);
  });

  it("an id that isn't a UUID is a plain 404: it names no session of ours", async () => {
    const res = await call("GET", "/sessions/not-a-uuid");
    expect(res.status).toBe(404);
    expect(await res.json()).not.toHaveProperty("revoked");
    expect(valid).not.toHaveBeenCalled();
  });

  it("needs a node API key", async () => {
    expect((await call("GET", `/sessions/${SESSION}`, undefined, null)).status).toBe(401);
    expect(valid).not.toHaveBeenCalled();
  });
});

describe("POST /sessions that can't open", () => {
  const open = () => call("POST", "/sessions", { protocol: "srt", stream_key: "good-key" });
  /** The owner of a key of its own. */
  function ownKey() {
    const keyId = newKeyId();
    owner.mockResolvedValue({ user_id: USER, key_id: keyId, label: "Camera 1", key_prefix: "good-key", srt_passphrase: null });
    return keyId;
  }

  it("reports output keys that can't be read with the key and user, once while the encoder retries", async () => {
    const keyId = ownKey();
    const error = new Error("no key for this id");
    outputKeys.mockResolvedValue({ data: null, error });
    expect((await open()).status).toBe(500);
    expect((await open()).status).toBe(500);
    expect(report.mock.calls).toEqual([
      [error, "ingest-nodes.open-session", { nodeId: NODE, sessionId: SESSION, userId: USER, keyId }],
    ]);
    // Neither attempt leaves an open session behind.
    expect(endOne.mock.calls.map((args) => args[1])).toEqual([SESSION, SESSION]);
  });

  it("reports a session row that can't be written", async () => {
    const keyId = ownKey();
    const error = { message: "insert refused" };
    insert.mockResolvedValue({ data: null, error } as never);
    expect((await open()).status).toBe(500);
    expect(report.mock.calls).toEqual([[error, "ingest-nodes.open-session", { nodeId: NODE, userId: USER, keyId }]]);
  });

  it("reports a session that stays open because ending it failed", async () => {
    const keyId = ownKey();
    outputKeys.mockResolvedValue({ data: null, error: new Error("no key for this id") });
    const error = new Error("update refused");
    endOne.mockRejectedValue(error);
    expect((await open()).status).toBe(500);
    expect(report).toHaveBeenCalledTimes(2);
    expect(report).toHaveBeenCalledWith(error, "ingest-nodes.open-session", {
      nodeId: NODE,
      sessionId: SESSION,
      userId: USER,
      keyId,
    });
  });
});

describe("POST /me/sessions/end-open", () => {
  it("ends what the node still had open and tells ws-server and the auto switcher", async () => {
    const other = { id: "5e550000-0000-4000-8000-000000000012", user_id: "0e0e0000-0000-4000-8000-000000000012" };
    endOpen.mockResolvedValue([{ id: SESSION, user_id: USER }, other]);
    const res = await call("POST", "/me/sessions/end-open", {});
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ended: 2 });
    expect(endOpen.mock.calls[0]![1]).toBe(NODE);
    expect(wsEnd.mock.calls).toEqual([[SESSION], [other.id]]);
    expect(broadcast.mock.calls).toEqual([
      [USER, "streamwizard.ingest_session_ended", { session_id: SESSION, node_id: NODE }],
      [other.user_id, "streamwizard.ingest_session_ended", { session_id: other.id, node_id: NODE }],
    ]);
  });

  it("only ends sessions from before the node asked, however long the call waited", async () => {
    const asked = new Date("2026-12-01T10:00:00.000Z");
    const waited = Promise.withResolvers<string>();
    nodeByKey.mockReturnValueOnce(waited.promise);
    endOpen.mockResolvedValue([]);
    setSystemTime(asked);
    try {
      const answer = call("POST", "/me/sessions/end-open", {}, `${NODE_KEY}-not-cached`);
      setSystemTime(new Date(asked.getTime() + 8000));
      waited.resolve(NODE);
      expect((await answer).status).toBe(200);
    } finally {
      setSystemTime();
    }
    expect(endOpen.mock.calls[0]!.slice(1)).toEqual([NODE, asked]);
  });

  it("answers 0 when nothing was open", async () => {
    endOpen.mockResolvedValue([]);
    expect(await (await call("POST", "/me/sessions/end-open", {})).json()).toEqual({ ended: 0 });
    expect(broadcast).not.toHaveBeenCalled();
  });

  it("a database error is a 500, so the node tries again", async () => {
    endOpen.mockRejectedValue(new Error("end-open refused"));
    expect((await call("POST", "/me/sessions/end-open", {})).status).toBe(500);
  });

  it("needs a node API key", async () => {
    expect((await call("POST", "/me/sessions/end-open", {}, null)).status).toBe(401);
    expect(endOpen).not.toHaveBeenCalled();
  });
});
