import { describe, expect, test } from "bun:test";
import { createAnsweringClient } from "../../lib/test-client";
import { issueCloudPluginToken, revokeCloudPluginToken, revokeCloudPluginTokensOfNode } from "./cloud-plugin-tokens";

const OBS = "1a1a0000-0000-4000-8000-000000000221";
const NODE = "2b2b0000-0000-4000-8000-000000000221";
const HASH = "a".repeat(64);

describe("issueCloudPluginToken", () => {
  test("calls issue_cloud_plugin_token with the instance, node and hash; false when not the node's instance", async () => {
    const { client, requests } = createAnsweringClient([{ data: true }, { data: false }]);
    expect(await issueCloudPluginToken(client, OBS, NODE, HASH)).toBe(true);
    expect(requests[0]).toMatchObject({
      path: "rpc/issue_cloud_plugin_token",
      body: { p_obs_instance_id: OBS, p_node_id: NODE, p_token_hash: HASH },
    });
    expect(await issueCloudPluginToken(client, OBS, NODE, HASH)).toBe(false);
  });

  test("an error throws with its code and nothing of the row", async () => {
    const error = { code: "23505", message: "duplicate key value", details: `Key (token_hash)=(${HASH}) already exists.` };
    const failed = await issueCloudPluginToken(createAnsweringClient([{ error }]).client, OBS, NODE, HASH).catch((e: unknown) => e);
    expect(failed).toMatchObject({ code: "23505", message: "Database error 23505" });
    expect(failed).not.toHaveProperty("details");
  });
});

describe("revokeCloudPluginToken", () => {
  test("calls revoke_cloud_plugin_token with the instance and node; false when not the node's instance", async () => {
    const { client, requests } = createAnsweringClient([{ data: true }, { data: false }]);
    expect(await revokeCloudPluginToken(client, OBS, NODE)).toBe(true);
    expect(requests[0]).toMatchObject({
      path: "rpc/revoke_cloud_plugin_token",
      body: { p_obs_instance_id: OBS, p_node_id: NODE },
    });
    expect(await revokeCloudPluginToken(client, OBS, NODE)).toBe(false);
  });

  test("an error throws", async () => {
    const { client } = createAnsweringClient([{ error: { code: "08006" } }]);
    await expect(revokeCloudPluginToken(client, OBS, NODE)).rejects.toMatchObject({ code: "08006" });
  });
});

describe("revokeCloudPluginTokensOfNode", () => {
  test("revokes what the instances of this node hold; no write when they hold none", async () => {
    const { client, requests } = createAnsweringClient([{ data: [{ id: "a" }, { id: "b" }] }, { data: null }, { data: [] }]);
    await revokeCloudPluginTokensOfNode(client, NODE);
    expect(requests).toMatchObject([
      {
        method: "GET",
        path: "obs_plugin_instances",
        params: { select: "id,obs_instances!inner(node_id)", "obs_instances.node_id": `eq.${NODE}`, revoked_at: "is.null" },
      },
      {
        method: "PATCH",
        path: "obs_plugin_instances",
        params: { id: "in.(a,b)", revoked_at: "is.null" },
        body: { revoked_at: expect.any(String) },
      },
    ]);
    await revokeCloudPluginTokensOfNode(client, NODE);
    expect(requests).toHaveLength(3);
  });

  test("a failed read or write throws", async () => {
    const error = { code: "08006" };
    const failingRead = createAnsweringClient([{ error }]).client;
    await expect(revokeCloudPluginTokensOfNode(failingRead, NODE)).rejects.toMatchObject(error);
    const failingWrite = createAnsweringClient([{ data: [{ id: "a" }] }, { error }]).client;
    await expect(revokeCloudPluginTokensOfNode(failingWrite, NODE)).rejects.toMatchObject(error);
  });
});
