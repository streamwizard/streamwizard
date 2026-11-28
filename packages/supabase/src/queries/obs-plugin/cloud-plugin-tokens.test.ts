import { describe, expect, test } from "bun:test";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../types/supabase";
import { issueCloudPluginToken, revokeCloudPluginToken } from "./cloud-plugin-tokens";

// What the cloud plugin token queries send to PostgREST and how they read
// the answer. rest-api's tests replace this module.

type Result = { data: unknown; error: { code: string } | null };

function fakeClient(result: Result) {
  const calls: { rpc: string; args: unknown }[] = [];
  const client = {
    async rpc(rpc: string, args: unknown) {
      calls.push({ rpc, args });
      return result;
    },
  };
  return { client: client as unknown as SupabaseClient<Database>, calls };
}

const OBS = "1a1a0000-0000-4000-8000-000000000221";
const NODE = "2b2b0000-0000-4000-8000-000000000221";
const HASH = "a".repeat(64);

describe("issueCloudPluginToken", () => {
  test("calls issue_cloud_plugin_token with the instance, node and hash", async () => {
    const { client, calls } = fakeClient({ data: true, error: null });
    expect(await issueCloudPluginToken(client, OBS, NODE, HASH)).toBe(true);
    expect(calls).toEqual([
      { rpc: "issue_cloud_plugin_token", args: { p_obs_instance_id: OBS, p_node_id: NODE, p_token_hash: HASH } },
    ]);
  });

  test("false when not the node's instance; an error throws", async () => {
    expect(await issueCloudPluginToken(fakeClient({ data: false, error: null }).client, OBS, NODE, HASH)).toBe(false);
    await expect(issueCloudPluginToken(fakeClient({ data: null, error: { code: "08006" } }).client, OBS, NODE, HASH)).rejects.toEqual({
      code: "08006",
    });
  });
});

describe("revokeCloudPluginToken", () => {
  test("calls revoke_cloud_plugin_token with the instance and node", async () => {
    const { client, calls } = fakeClient({ data: true, error: null });
    expect(await revokeCloudPluginToken(client, OBS, NODE)).toBe(true);
    expect(calls).toEqual([{ rpc: "revoke_cloud_plugin_token", args: { p_obs_instance_id: OBS, p_node_id: NODE } }]);
  });

  test("false when not the node's instance; an error throws", async () => {
    expect(await revokeCloudPluginToken(fakeClient({ data: false, error: null }).client, OBS, NODE)).toBe(false);
    await expect(revokeCloudPluginToken(fakeClient({ data: null, error: { code: "08006" } }).client, OBS, NODE)).rejects.toEqual({
      code: "08006",
    });
  });
});
