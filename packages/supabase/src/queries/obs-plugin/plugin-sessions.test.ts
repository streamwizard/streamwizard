import { describe, expect, test } from "bun:test";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../types/supabase";
import { userHasActiveSubscription } from "../subscriptions/subscriptions";
import {
  createPluginSession,
  endPluginSessionForInstance,
  getPluginInstanceByTokenHash,
  getPluginSessionByWireId,
  listOpenPluginSessionNodeIds,
  renewPluginSessionForInstance,
} from "./plugin-sessions";

// What the plugin session queries ask PostgREST for and how they read its
// answer. rest-api's tests replace this whole module, so the filters, the
// instance embed and the error handling are checked here.

type Result = { data: unknown; error: { code: string; message?: string } | null };
type Call = { table?: string; rpc?: string; args?: unknown; select?: string; update?: unknown; filters: [string, string, unknown][] };

/** A PostgREST stand-in that records each query and answers with the next queued result. */
function fakeClient(results: Result[]) {
  const calls: Call[] = [];
  const next = (): Result => results.shift() ?? { data: null, error: null };
  const builder = (call: Call) => {
    const chain = {
      select(columns: string) {
        call.select = columns;
        return chain;
      },
      update(values: unknown) {
        call.update = values;
        return chain;
      },
      eq(column: string, value: unknown) {
        call.filters.push([column, "eq", value]);
        return chain;
      },
      is(column: string, value: unknown) {
        call.filters.push([column, "is", value]);
        return chain;
      },
      in(column: string, value: unknown) {
        call.filters.push([column, "in", value]);
        return chain;
      },
      gt(column: string, value: unknown) {
        call.filters.push([column, "gt", value]);
        return chain;
      },
      not(column: string, op: string, value: unknown) {
        call.filters.push([column, `not.${op}`, value]);
        return chain;
      },
      or(filter: string) {
        call.filters.push(["or", "or", filter]);
        return chain;
      },
      order: () => chain,
      limit: () => chain,
      maybeSingle: async () => next(),
      then: (resolve: (r: Result) => unknown) => Promise.resolve(next()).then(resolve),
    };
    return chain;
  };
  const client = {
    from(table: string) {
      const call: Call = { table, filters: [] };
      calls.push(call);
      return builder(call);
    },
    async rpc(name: string, args: unknown) {
      calls.push({ rpc: name, args, filters: [] });
      return next();
    },
  };
  return { client: client as unknown as SupabaseClient<Database>, calls };
}

const HASH = "a".repeat(64);
const INSTANCE = "1a570000-0000-4000-8000-0000000000a1";
const WIRE = "9f3c2a71e04b5d18";
const session = {
  wire_id: WIRE,
  instance_id: INSTANCE,
  user_id: "0e0e0000-0000-4000-8000-0000000000a1",
  secret_ciphertext: "ct",
  secret_iv: "iv",
  secret_tag: "tag",
  protocol_version: 1,
  created_at: "2026-11-26T11:00:00+00:00",
  expires_at: "2026-11-27T11:00:00+00:00",
  ended_at: null,
  revoked_at: null,
  node_id: null,
};

describe("getPluginInstanceByTokenHash", () => {
  test("looks the instance up by its token hash and never selects the hash", async () => {
    const row = { id: INSTANCE, user_id: session.user_id, kind: "home", name: "PC", revoked_at: null };
    const { client, calls } = fakeClient([{ data: row, error: null }]);
    expect(await getPluginInstanceByTokenHash(client, HASH)).toEqual(row);
    expect(calls).toEqual([
      { table: "obs_plugin_instances", select: "id, user_id, kind, name, revoked_at", filters: [["token_hash", "eq", HASH]] },
    ]);
  });

  test("null for an unknown hash, and a failed read throws instead of looking unknown", async () => {
    expect(await getPluginInstanceByTokenHash(fakeClient([{ data: null, error: null }]).client, HASH)).toBeNull();
    const failing = fakeClient([{ data: null, error: { code: "08006" } }]).client;
    await expect(getPluginInstanceByTokenHash(failing, HASH)).rejects.toEqual({ code: "08006" });
  });
});

describe("getPluginSessionByWireId", () => {
  const read = async (instance: unknown) =>
    getPluginSessionByWireId(fakeClient([{ data: { ...session, obs_plugin_instances: instance }, error: null }]).client, WIRE);

  test("reads the session by wire id with its instance's revoked_at", async () => {
    const { client, calls } = fakeClient([{ data: { ...session, obs_plugin_instances: { revoked_at: null } }, error: null }]);
    expect(await getPluginSessionByWireId(client, WIRE)).toEqual({ ...session, instance_revoked: false });
    expect(calls[0]!.table).toBe("plugin_sessions");
    expect(calls[0]!.select).toContain("obs_plugin_instances!inner(revoked_at)");
    expect(calls[0]!.filters).toEqual([["wire_id", "eq", WIRE]]);
  });

  test("instance_revoked: false only for an instance that is there and not revoked", async () => {
    expect((await read({ revoked_at: null }))!.instance_revoked).toBe(false);
    expect((await read([{ revoked_at: null }]))!.instance_revoked).toBe(false);
    expect((await read({ revoked_at: "2026-11-26T12:00:00+00:00" }))!.instance_revoked).toBe(true);
    expect((await read([{ revoked_at: "2026-11-26T12:00:00+00:00" }]))!.instance_revoked).toBe(true);
    expect((await read(null))!.instance_revoked).toBe(true);
    expect((await read([]))!.instance_revoked).toBe(true);
    expect((await read(undefined))!.instance_revoked).toBe(true);
  });

  test("null for an unknown id; a failed read throws", async () => {
    expect(await getPluginSessionByWireId(fakeClient([{ data: null, error: null }]).client, WIRE)).toBeNull();
    await expect(getPluginSessionByWireId(fakeClient([{ data: null, error: { code: "08006" } }]).client, WIRE)).rejects.toEqual({
      code: "08006",
    });
  });
});

describe("create, renew and end", () => {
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
  };

  test("create calls create_plugin_session with the instance, its token hash and the lifetime", async () => {
    const { client, calls } = fakeClient([{ data: [{ wire_id: WIRE, expires_at: session.expires_at }], error: null }]);
    expect(await createPluginSession(client, insert)).toEqual({ data: { wire_id: WIRE, expires_at: session.expires_at }, error: null });
    expect(calls).toEqual([
      {
        rpc: "create_plugin_session",
        args: {
          p_instance_id: INSTANCE,
          p_token_hash: HASH,
          p_wire_id: WIRE,
          p_secret_ciphertext: "ct",
          p_secret_iv: "iv",
          p_secret_tag: "tag",
          p_protocol_version: 1,
          p_created_ip: "203.0.113.7",
          p_lifetime_s: 600,
        },
        filters: [],
      },
    ]);
  });

  test("create passes the node id when the session has one (SWIRL-418)", async () => {
    const NODE = "aaaaaaaa-0000-4000-8000-0000000000d1";
    const { client, calls } = fakeClient([{ data: [{ wire_id: WIRE, expires_at: session.expires_at }], error: null }]);
    await createPluginSession(client, { ...insert, node_id: NODE });
    expect((calls[0]!.args as { p_node_id?: string }).p_node_id).toBe(NODE);
  });

  test("create: no row means refused, an error keeps its code only", async () => {
    expect(await createPluginSession(fakeClient([{ data: [], error: null }]).client, insert)).toEqual({ data: null, error: null });
    const failed = fakeClient([{ data: null, error: { code: "23505", message: "Key (wire_id)=(9f3c2a71e04b5d18) already exists" } }]).client;
    expect(await createPluginSession(failed, insert)).toEqual({ data: null, error: { code: "23505" } });
  });

  test("renew calls renew_plugin_session for this instance only", async () => {
    const { client, calls } = fakeClient([{ data: [], error: null }]);
    expect(await renewPluginSessionForInstance(client, WIRE, INSTANCE, 600)).toEqual({ data: null, error: null });
    expect(calls).toEqual([
      { rpc: "renew_plugin_session", args: { p_wire_id: WIRE, p_instance_id: INSTANCE, p_lifetime_s: 600 }, filters: [] },
    ]);
  });

  test("end closes an open session of this instance only; already ended is not an error; unknown is null", async () => {
    const ended = fakeClient([{ data: [{ id: "s1" }], error: null }]);
    expect(await endPluginSessionForInstance(ended.client, WIRE, INSTANCE)).toEqual({ endedNow: true });
    expect(ended.calls[0]!.filters).toEqual([
      ["wire_id", "eq", WIRE],
      ["instance_id", "eq", INSTANCE],
      ["ended_at", "is", null],
    ]);

    const again = fakeClient([{ data: [], error: null }, { data: { id: "s1" }, error: null }]);
    expect(await endPluginSessionForInstance(again.client, WIRE, INSTANCE)).toEqual({ endedNow: false });
    expect(again.calls[1]!.filters).toEqual([
      ["wire_id", "eq", WIRE],
      ["instance_id", "eq", INSTANCE],
    ]);

    const unknown = fakeClient([{ data: [], error: null }, { data: null, error: null }]);
    expect(await endPluginSessionForInstance(unknown.client, WIRE, INSTANCE)).toBeNull();
    await expect(endPluginSessionForInstance(fakeClient([{ data: null, error: { code: "08006" } }]).client, WIRE, INSTANCE)).rejects.toEqual({
      code: "08006",
    });
  });
});

describe("userHasActiveSubscription", () => {
  test("true with a plan, false without, and a failed read throws instead of reading as no plan", async () => {
    expect(await userHasActiveSubscription(fakeClient([{ data: { id: "sub-1" }, error: null }]).client, session.user_id, "cloud_obs")).toBe(true);
    expect(await userHasActiveSubscription(fakeClient([{ data: null, error: null }]).client, session.user_id, "cloud_obs")).toBe(false);
    await expect(
      userHasActiveSubscription(fakeClient([{ data: null, error: { code: "08006" } }]).client, session.user_id, "cloud_obs"),
    ).rejects.toEqual({ code: "08006" });
  });

  test("asks for an active or trialing plan of the product whose period is not over", async () => {
    const { client, calls } = fakeClient([{ data: null, error: null }]);
    await userHasActiveSubscription(client, session.user_id, "cloud_obs");
    expect(calls[0]!.table).toBe("user_subscriptions");
    expect(calls[0]!.filters.slice(0, 3)).toEqual([
      ["user_id", "eq", session.user_id],
      ["plans.product_id", "eq", "cloud_obs"],
      ["status", "in", ["active", "trialing"]],
    ]);
    expect(calls[0]!.filters[3]![1]).toBe("or");
  });
});

describe("listOpenPluginSessionNodeIds (SWIRL-418)", () => {
  test("the user's open, unexpired, bound sessions' nodes; a failed read throws", async () => {
    const { client, calls } = fakeClient([{ data: [{ node_id: "n1" }, { node_id: "n2" }], error: null }]);
    expect(await listOpenPluginSessionNodeIds(client, session.user_id)).toEqual(["n1", "n2"]);
    expect(calls[0]!.table).toBe("plugin_sessions");
    expect(calls[0]!.filters.map(([c, op]) => `${c} ${op}`)).toEqual([
      "user_id eq",
      "ended_at is",
      "revoked_at is",
      "expires_at gt",
      "node_id not.is",
    ]);
    await expect(listOpenPluginSessionNodeIds(fakeClient([{ data: null, error: { code: "08006" } }]).client, "u")).rejects.toEqual({
      code: "08006",
    });
  });
});
