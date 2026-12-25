import { describe, expect, test } from "bun:test";
import { createAnsweringClient, createTestClient } from "../../lib/test-client";
import { createHomePluginInstance, listPluginInstancesOfUser, revokePluginInstance } from "./home-instances";

const USER = "0e0e0000-0000-4000-8000-0000000000a1";
const INSTANCE = "1a570000-0000-4000-8000-0000000000a1";
const HASH = "a".repeat(64);

describe("createHomePluginInstance", () => {
  const instance = { userId: USER, name: "Studio PC", tokenHash: HASH };

  test("stores a home instance of the user with the token's hash, and returns its id", async () => {
    const { client, requests } = createAnsweringClient([{ data: { id: INSTANCE } }]);
    expect(await createHomePluginInstance(client, instance)).toBe(INSTANCE);
    expect(requests).toEqual([
      {
        method: "POST",
        path: "obs_plugin_instances",
        params: { select: "id" },
        body: { user_id: USER, kind: "home", name: "Studio PC", token_hash: HASH },
      },
    ]);
  });

  test("an error throws with its code and nothing of the row", async () => {
    const error = {
      code: "23505",
      message: "duplicate key value",
      details: `Key (token_hash)=(${HASH}) already exists.`,
    };
    const failed = await createHomePluginInstance(createAnsweringClient([{ error }]).client, instance).catch(
      (e: unknown) => e,
    );
    expect(failed).toMatchObject({ code: "23505", message: "Database error 23505" });
    expect(failed).not.toHaveProperty("details");
  });
});

describe("listPluginInstancesOfUser", () => {
  test("lists only the user's own, revoked ones included", async () => {
    const client = createTestClient({
      obs_plugin_instances: [
        { id: "home", user_id: USER, revoked_at: null },
        { id: "other", user_id: "someone-else", revoked_at: null },
        { id: "cloud", user_id: USER, revoked_at: "2026-11-26T11:00:00Z" },
      ],
    });
    expect((await listPluginInstancesOfUser(client, USER)).map((row) => row.id)).toEqual(["home", "cloud"]);
  });

  test("asks for no token hash, and throws on an error", async () => {
    const { client, requests } = createAnsweringClient([{ data: [] }, { error: { code: "08006" } }]);
    expect(await listPluginInstancesOfUser(client, USER)).toEqual([]);
    expect(requests[0]!.params.select).toBe("id,kind,name,created_at,last_used_at,revoked_at");
    await expect(listPluginInstancesOfUser(client, USER)).rejects.toMatchObject({ code: "08006" });
  });
});

describe("revokePluginInstance", () => {
  test("calls revoke_obs_plugin_instance; false when there is no such instance", async () => {
    const { client, requests } = createAnsweringClient([{ data: true }, { data: false }]);
    expect(await revokePluginInstance(client, INSTANCE)).toBe(true);
    expect(requests[0]).toMatchObject({ path: "rpc/revoke_obs_plugin_instance", body: { p_instance_id: INSTANCE } });
    expect(await revokePluginInstance(client, INSTANCE)).toBe(false);
  });

  test("an error throws", async () => {
    const { client } = createAnsweringClient([{ error: { code: "08006" } }]);
    await expect(revokePluginInstance(client, INSTANCE)).rejects.toMatchObject({ code: "08006" });
  });
});
