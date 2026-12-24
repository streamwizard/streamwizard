import { describe, expect, test } from "bun:test";
import { createAnsweringClient, createTestClient, type TestRow } from "../../lib/test-client";
import {
  createPluginSession,
  endPluginSessionForInstance,
  getPluginInstanceByTokenHash,
  getPluginSessionByWireId,
  listActivePluginTokenHashes,
  listOpenPluginSessionNodeIds,
  renewPluginSessionForInstance,
} from "./plugin-sessions";

const HASH = "a".repeat(64);
const INSTANCE = "1a570000-0000-4000-8000-0000000000a1";
const USER = "0e0e0000-0000-4000-8000-0000000000a1";
const NODE = "aaaaaaaa-0000-4000-8000-0000000000d1";
const WIRE = "9f3c2a71e04b5d18";
const EXPIRES = "2026-11-27T11:00:00+00:00";

describe("getPluginInstanceByTokenHash", () => {
  test("looks the instance up by its token hash and never selects the hash", async () => {
    const row = { id: INSTANCE, user_id: USER, kind: "home", name: "PC", revoked_at: null };
    const { client, requests } = createAnsweringClient([{ data: [row] }]);
    expect(await getPluginInstanceByTokenHash(client, HASH)).toEqual(row);
    expect(requests[0]).toMatchObject({
      path: "obs_plugin_instances",
      params: { select: "id,user_id,kind,name,revoked_at", token_hash: `eq.${HASH}` },
    });
  });

  test("null for an unknown hash, and a failed read throws instead of looking unknown", async () => {
    expect(await getPluginInstanceByTokenHash(createAnsweringClient([{ data: [] }]).client, HASH)).toBeNull();
    const failing = createAnsweringClient([{ error: { code: "08006" } }]).client;
    await expect(getPluginInstanceByTokenHash(failing, HASH)).rejects.toMatchObject({ code: "08006" });
  });
});

describe("listActivePluginTokenHashes", () => {
  test("pages by id until a page isn't full, without the revoked ones", async () => {
    const page = Array.from({ length: 1000 }, (_, i) => ({ id: `id-${i}`, token_hash: HASH }));
    const last = [{ id: "id-1000", token_hash: HASH }];
    const { client, requests } = createAnsweringClient([{ data: page }, { data: last }]);
    expect(await listActivePluginTokenHashes(client)).toHaveLength(1001);
    expect(requests.map((r) => [r.params.revoked_at, r.params.id])).toEqual([
      ["is.null", undefined],
      ["is.null", "gt.id-999"],
    ]);
  });

  test("a failed page throws instead of answering a part", async () => {
    const page = Array.from({ length: 1000 }, (_, i) => ({ id: `id-${i}`, token_hash: HASH }));
    const { client } = createAnsweringClient([{ data: page }, { error: { code: "08006" } }]);
    await expect(listActivePluginTokenHashes(client)).rejects.toMatchObject({ code: "08006" });
  });
});

describe("getPluginSessionByWireId", () => {
  const session = { wire_id: WIRE, instance_id: INSTANCE, user_id: USER, expires_at: EXPIRES, ended_at: null, revoked_at: null };
  const read = async (revoked_at: string | null) => {
    const { client, requests } = createAnsweringClient([{ data: [{ ...session, obs_plugin_instances: { revoked_at } }] }]);
    return { found: await getPluginSessionByWireId(client, WIRE), request: requests[0]! };
  };

  test("reads the session by wire id and says whether its instance is revoked", async () => {
    const { found, request } = await read(null);
    expect(found).toEqual({ ...session, instance_revoked: false } as never);
    expect(request.path).toBe("plugin_sessions");
    expect(request.params.wire_id).toBe(`eq.${WIRE}`);
    expect((await read("2026-11-26T12:00:00+00:00")).found!.instance_revoked).toBe(true);
  });

  test("null for an unknown id; a failed read throws", async () => {
    expect(await getPluginSessionByWireId(createAnsweringClient([{ data: [] }]).client, WIRE)).toBeNull();
    const failing = createAnsweringClient([{ error: { code: "08006" } }]).client;
    await expect(getPluginSessionByWireId(failing, WIRE)).rejects.toMatchObject({ code: "08006" });
  });
});

describe("createPluginSession", () => {
  const insert = {
    instance_id: INSTANCE,
    token_hash: HASH,
    wire_id: WIRE,
    secret_ciphertext: "ct",
    secret_iv: "iv",
    secret_tag: "tag",
    protocol_version: 1,
    created_ip: "203.0.113.7",
    lifetime_s: 600,
    node_id: null,
    client_build: null,
  };
  const created = { wire_id: WIRE, expires_at: EXPIRES };

  test("calls create_plugin_session with the instance, its token hash and the lifetime", async () => {
    const { client, requests } = createAnsweringClient([{ data: [created] }]);
    expect(await createPluginSession(client, insert)).toEqual(created);
    expect(requests[0]).toMatchObject({ path: "rpc/create_plugin_session" });
    expect(requests[0]!.body).toEqual({
      p_instance_id: INSTANCE,
      p_token_hash: HASH,
      p_wire_id: WIRE,
      p_secret_ciphertext: "ct",
      p_secret_iv: "iv",
      p_secret_tag: "tag",
      p_protocol_version: 1,
      p_created_ip: "203.0.113.7",
      p_lifetime_s: 600,
    });
  });

  test("passes the node id and the plugin's build when there are any", async () => {
    const { client, requests } = createAnsweringClient([{ data: [created] }]);
    await createPluginSession(client, { ...insert, node_id: NODE, client_build: "1.2.3" });
    expect(requests[0]!.body).toMatchObject({ p_node_id: NODE, p_client_build: "1.2.3" });
  });

  test("null when the instance changed meanwhile, and says when the wire id is taken", async () => {
    expect(await createPluginSession(createAnsweringClient([{ data: [] }]).client, insert)).toBeNull();
    expect(await createPluginSession(createAnsweringClient([{ error: { code: "23505" } }]).client, insert)).toBe("wire_id_taken");
  });

  test("any other error throws with its code and nothing of the row", async () => {
    const error = { code: "23514", message: "violates check constraint", details: "Failing row contains (ct, iv, tag)" };
    const failed = await createPluginSession(createAnsweringClient([{ error }]).client, insert).catch((e: unknown) => e);
    expect(failed).toMatchObject({ code: "23514", message: "Database error 23514" });
    expect(failed).not.toHaveProperty("details");
  });
});

test("renewPluginSessionForInstance renews this instance's session only; null when there is nothing to renew", async () => {
  const { client, requests } = createAnsweringClient([{ data: [{ wire_id: WIRE, expires_at: EXPIRES }] }, { data: [] }]);
  expect(await renewPluginSessionForInstance(client, WIRE, INSTANCE, 600)).toEqual({ wire_id: WIRE, expires_at: EXPIRES });
  expect(requests[0]).toMatchObject({
    path: "rpc/renew_plugin_session",
    body: { p_wire_id: WIRE, p_instance_id: INSTANCE, p_lifetime_s: 600 },
  });
  expect(await renewPluginSessionForInstance(client, WIRE, INSTANCE, 600)).toBeNull();
});

test("endPluginSessionForInstance ends this instance's open session once; another instance's looks like a missing one", async () => {
  const sessions: TestRow[] = [{ id: "s1", wire_id: WIRE, instance_id: INSTANCE, ended_at: null }];
  const client = createTestClient({ plugin_sessions: sessions });
  expect(await endPluginSessionForInstance(client, WIRE, "another-instance")).toBeNull();
  expect(sessions[0]!.ended_at).toBeNull();
  expect(await endPluginSessionForInstance(client, WIRE, INSTANCE)).toEqual({ endedNow: true });
  const endedAt = sessions[0]!.ended_at;
  expect(endedAt).toBeString();
  expect(await endPluginSessionForInstance(client, WIRE, INSTANCE)).toEqual({ endedNow: false });
  expect(sessions[0]!.ended_at).toBe(endedAt);
});

test("listOpenPluginSessionNodeIds: only the nodes of the user's sessions that are still open", async () => {
  const past = new Date(Date.now() - 60_000).toISOString();
  const session = (node_id: string | null, extra: TestRow = {}): TestRow => ({
    user_id: USER,
    node_id,
    ended_at: null,
    revoked_at: null,
    expires_at: new Date(Date.now() + 60_000).toISOString(),
    ...extra,
  });
  const client = createTestClient({
    plugin_sessions: [
      session("n1"),
      session("n2"),
      session(null),
      session("ended", { ended_at: past }),
      session("revoked", { revoked_at: past }),
      session("expired", { expires_at: past }),
      session("other", { user_id: "someone-else" }),
    ],
  });
  expect(await listOpenPluginSessionNodeIds(client, USER)).toEqual(["n1", "n2"]);
});
