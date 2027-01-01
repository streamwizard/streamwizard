import { describe, expect, test } from "bun:test";
import { createAnsweringClient, createTestClient, type TestRow } from "../../lib/test-client";
import {
  createLiveSession,
  endLiveSessionForUser,
  getLiveSessionByWireId,
  listOpenLiveSessionNodeIds,
  renewLiveSessionForUser,
} from "./live-sessions";

const WIRE = "9f3c2a71e04b5d18";
const USER = "0e0e0000-0000-4000-8000-0000000000a1";
const NODE = "aaaaaaaa-0000-4000-8000-0000000000d1";
const HASH = "a".repeat(64);

const insert = {
  user_id: USER,
  key_id: "4e440000-0000-4000-8000-0000000000a1",
  stream_key_hash: HASH,
  wire_id: WIRE,
  secret_ciphertext: "ct",
  secret_iv: "iv",
  secret_tag: "tag",
  protocol_version: 1,
  created_ip: null,
  lifetime_s: 600,
  latency_ms: 2000,
  latency_max_ms: null,
  node_id: null,
  stream_id: null,
  recovering: false,
};
const created = { wire_id: WIRE, expires_at: "2026-12-09T10:00:00+00:00", latency_ms: 2000, latency_max_ms: null };

describe("createLiveSession", () => {
  const send = async (extra: Partial<typeof insert> | { node_id: string } | { latency_max_ms: number } | { stream_id: string } = {}) => {
    const { client, requests } = createAnsweringClient([{ data: [created] }]);
    expect(await createLiveSession(client, { ...insert, ...extra })).toEqual(created);
    expect(requests).toHaveLength(1);
    expect(requests[0]!.path).toBe("rpc/create_live_session");
    return requests[0]!.body as Record<string, unknown>;
  };

  test("sends the key's hash, and no node, ceiling or stream when there is none", async () => {
    expect(await send()).toEqual({
      p_user_id: USER,
      p_key_id: insert.key_id,
      p_stream_key_hash: HASH,
      p_wire_id: WIRE,
      p_secret_ciphertext: "ct",
      p_secret_iv: "iv",
      p_secret_tag: "tag",
      p_protocol_version: 1,
      p_created_ip: null,
      p_lifetime_s: 600,
      p_latency_ms: 2000,
      p_recovering: false,
    });
  });

  test("passes the node id as p_node_id and the ceiling as p_latency_max_ms", async () => {
    expect((await send({ node_id: NODE })).p_node_id).toBe(NODE);
    expect((await send({ latency_max_ms: 8000 })).p_latency_max_ms).toBe(8000);
  });

  test("passes the phone's stream id, and says when another stream is live", async () => {
    expect((await send({ stream_id: NODE })).p_stream_id).toBe(NODE);
    const { client, requests } = createAnsweringClient([{ error: { code: "LS409" } }]);
    expect(await createLiveSession(client, { ...insert, stream_id: NODE, recovering: true })).toBe("live_elsewhere");
    expect(requests[0]!.body).toMatchObject({ p_stream_id: NODE, p_recovering: true });
  });

  test("null when the key changed meanwhile, and says when the wire id is taken", async () => {
    expect(await createLiveSession(createAnsweringClient([{ data: [] }]).client, insert)).toBeNull();
    expect(await createLiveSession(createAnsweringClient([{ error: { code: "23505" } }]).client, insert)).toBe("wire_id_taken");
  });

  test("any other error throws with its code and nothing of the row", async () => {
    const error = { code: "23514", message: "new row violates check constraint", details: "Failing row contains (ct, iv, tag)" };
    const failed = await createLiveSession(createAnsweringClient([{ error }]).client, insert).catch((e: unknown) => e);
    expect(failed).toBeInstanceOf(Error);
    expect(failed).toMatchObject({ code: "23514", message: "Database error 23514" });
    expect(failed).not.toHaveProperty("details");
  });
});

describe("renewLiveSessionForUser", () => {
  test("renews through renew_live_session for this user; null when there is nothing to renew", async () => {
    const row = { wire_id: WIRE, expires_at: created.expires_at };
    const { client, requests } = createAnsweringClient([{ data: [row] }, { data: [] }]);
    expect(await renewLiveSessionForUser(client, WIRE, USER, 600)).toEqual(row);
    expect(requests[0]).toMatchObject({
      path: "rpc/renew_live_session",
      body: { p_wire_id: WIRE, p_user_id: USER, p_lifetime_s: 600 },
    });
    expect(await renewLiveSessionForUser(client, WIRE, USER, 600)).toBeNull();
  });
});

describe("endLiveSessionForUser", () => {
  test("ends the user's open session once; someone else's looks like a missing one", async () => {
    const sessions: TestRow[] = [{ id: "s1", wire_id: WIRE, user_id: USER, ended_at: null }];
    const client = createTestClient({ live_sessions: sessions });
    expect(await endLiveSessionForUser(client, WIRE, "someone-else")).toBeNull();
    expect(sessions[0]!.ended_at).toBeNull();

    expect(await endLiveSessionForUser(client, WIRE, USER)).toEqual({ endedNow: true });
    const endedAt = sessions[0]!.ended_at;
    expect(endedAt).toBeString();
    expect(await endLiveSessionForUser(client, WIRE, USER)).toEqual({ endedNow: false });
    expect(sessions[0]!.ended_at).toBe(endedAt);
  });
});

describe("getLiveSessionByWireId", () => {
  test("the session with its key's state, never the key or its hash", async () => {
    const session = { id: "s1", wire_id: WIRE, user_id: USER, revoked_at: "2026-12-09T10:00:00+00:00" };
    const key = { is_active: false, label: "Camera 1", stream_key_prefix: "aaaaaaaa", outage_degraded_ms: 700, outage_down_ms: null, outage_back_ms: null };
    const { client, requests } = createAnsweringClient([{ data: [{ ...session, ingest_stream_keys: key }] }]);
    expect(await getLiveSessionByWireId(client, WIRE)).toEqual({
      ...session,
      key_is_active: false,
      key_label: "Camera 1",
      key_prefix: "aaaaaaaa",
      outage_degraded_ms: 700,
      outage_down_ms: null,
      outage_back_ms: null,
    } as never);
    expect(requests[0]!.params.wire_id).toBe(`eq.${WIRE}`);
    expect(requests[0]!.params.select).not.toMatch(/\bstream_key\b|stream_key_hash/);
  });
});

describe("listOpenLiveSessionNodeIds", () => {
  test("only the nodes of the user's sessions that are still open", async () => {
    const session = (node_id: string | null, extra: TestRow = {}): TestRow => ({
      user_id: USER,
      node_id,
      ended_at: null,
      revoked_at: null,
      expires_at: new Date(Date.now() + 60_000).toISOString(),
      ...extra,
    });
    const past = new Date(Date.now() - 60_000).toISOString();
    const client = createTestClient({
      live_sessions: [
        session("n1"),
        session("n2"),
        session(null),
        session("ended", { ended_at: past }),
        session("revoked", { revoked_at: past }),
        session("expired", { expires_at: past }),
        session("other", { user_id: "someone-else" }),
      ],
    });
    expect(await listOpenLiveSessionNodeIds(client, USER)).toEqual(["n1", "n2"]);
  });
});
