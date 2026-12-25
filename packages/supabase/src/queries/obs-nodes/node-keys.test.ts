import { beforeEach, describe, expect, test } from "bun:test";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../types/supabase";
import { createTestClient, type TestRow } from "../../lib/test-client";
import { lookupIngestNodeByApiKeyHash } from "../ingest/nodes";
import { lookupNodeByApiKeyHash } from "./node-api-keys";
import { listNodeKeyStates, replaceNodeKey, revokeNodeKeys, type KeyedNode } from "./node-keys";

const MADE = "2026-10-01T12:00:00.000Z";

const KINDS: [KeyedNode, "obs_nodes" | "ingest_nodes", "obs_node_api_keys" | "ingest_node_api_keys", typeof lookupNodeByApiKeyHash][] = [
  ["obs", "obs_nodes", "obs_node_api_keys", lookupNodeByApiKeyHash],
  ["ingest", "ingest_nodes", "ingest_node_api_keys", lookupIngestNodeByApiKeyHash],
];

describe.each(KINDS)("the key of an %s node", (kind, nodes, keys, lookup) => {
  let tables: Record<string, TestRow[]>;
  let client: SupabaseClient<Database>;
  const node = () => tables[nodes]![0]!;
  const hashes = () => tables[keys]!.map((row) => row.key_hash);

  beforeEach(() => {
    const type = kind === "obs" ? { type: "rest_api" } : {};
    tables = {
      [nodes]: [{ id: "node-1", status: "linked", ready_at: MADE }, { id: "node-2", status: "linked", ready_at: MADE }],
      [keys]: [
        { node_id: "node-1", key_hash: "old", created_at: MADE, ...type },
        { node_id: "node-2", key_hash: "other-node", created_at: MADE, ...type },
      ],
    };
    client = createTestClient(tables);
  });

  test("a replacement leaves the key in use alone until the node uses the new one", async () => {
    expect(await replaceNodeKey(client, kind, "node-1", "new")).toBe("linked");
    expect(await lookup(client, "old")).toBe("node-1");
    expect((await listNodeKeyStates(client, kind))["node-1"]).toEqual({ since: MADE, replacementWaits: true });

    expect(await lookup(client, "new")).toBe("node-1");
    expect(await lookup(client, "old")).toBeNull();
    expect(hashes()).toEqual(["other-node", "new"]);
    expect((await listNodeKeyStates(client, kind))["node-1"]).toMatchObject({ replacementWaits: false });
  });

  test("a second replacement ends the first one, which nobody used", async () => {
    await replaceNodeKey(client, kind, "node-1", "lost");
    await replaceNodeKey(client, kind, "node-1", "new");
    expect(hashes()).toEqual(["old", "other-node", "new"]);
  });

  test("a revoked node has no key left and gets no work", async () => {
    await replaceNodeKey(client, kind, "node-1", "new");
    expect(await revokeNodeKeys(client, kind, "node-1")).toBe(true);
    expect(await lookup(client, "old")).toBeNull();
    expect(await lookup(client, "new")).toBeNull();
    expect(node().status).toBe("disabled");
    if (kind === "ingest") expect(node().ready_at).toBeNull();
    expect(await listNodeKeyStates(client, kind)).toEqual({ "node-2": { since: MADE, replacementWaits: false } });
    expect(await lookup(client, "other-node")).toBe("node-2");
  });

  test("after a revoke the node is linked again once it uses its replacement", async () => {
    await revokeNodeKeys(client, kind, "node-1");
    expect(await replaceNodeKey(client, kind, "node-1", "new")).toBe("pending");
    expect(node().status).toBe("pending");
    expect(await lookup(client, "old")).toBeNull();
    expect(await lookup(client, "new")).toBe("node-1");
    expect(node().status).toBe("linked");
  });

  test("a node that is disabled stays so, also when its keys are still there", async () => {
    node().status = "disabled";
    expect(await lookup(client, "old")).toBeNull();
    expect(node().status).toBe("disabled");
  });

  test("a node that was never linked, or doesn't exist, gets no key", async () => {
    Object.assign(tables, { [nodes]: [{ id: "node-3", status: "pending" }] });
    expect(await replaceNodeKey(client, kind, "node-3", "new")).toBeNull();
    expect(await replaceNodeKey(client, kind, "gone", "new")).toBeNull();
    expect(await revokeNodeKeys(client, kind, "gone")).toBe(false);
    expect(hashes()).toEqual(["old", "other-node"]);
  });
});

test("revoking an OBS node ends the plugin tokens of its instances, and no others", async () => {
  const token = (id: string, node_id: string | null, revoked_at: string | null = null): TestRow => ({
    id,
    revoked_at,
    obs_instances: node_id && { node_id },
  });
  const tables = {
    obs_nodes: [
      { id: "node-1", status: "linked" },
      { id: "node-2", status: "linked" },
    ],
    ingest_nodes: [{ id: "node-1", status: "linked" }],
    obs_plugin_instances: [
      token("on it", "node-1"),
      token("also on it", "node-1"),
      token("over before", "node-1", MADE),
      token("on another node", "node-2"),
      token("at home", null),
    ],
  };
  const revokedAt = () => Object.fromEntries(tables.obs_plugin_instances.map((row) => [row.id, row.revoked_at]));
  const client = createTestClient(tables);

  await replaceNodeKey(client, "obs", "node-1", "new");
  expect(await revokeNodeKeys(client, "ingest", "node-1")).toBe(true);
  const untouched = { "on it": null, "also on it": null, "over before": MADE, "on another node": null, "at home": null };
  expect(revokedAt()).toEqual(untouched);

  await revokeNodeKeys(client, "obs", "node-1");
  expect(revokedAt()).toEqual({ ...untouched, "on it": expect.any(String), "also on it": expect.any(String) });
});

test("the obs_command key of an OBS node is never touched", async () => {
  const command = { node_id: "node-1", key_hash: "command", type: "obs_command", created_at: MADE };
  const tables = { obs_nodes: [{ id: "node-1", status: "linked" }], obs_node_api_keys: [command] as TestRow[] };
  const client = createTestClient(tables);
  await revokeNodeKeys(client, "obs", "node-1");
  await replaceNodeKey(client, "obs", "node-1", "new");
  expect(await lookupNodeByApiKeyHash(client, "new")).toBe("node-1");
  expect(tables.obs_node_api_keys).toContainEqual(command);
  expect(await listNodeKeyStates(client, "obs")).toMatchObject({ "node-1": { replacementWaits: false } });
});
