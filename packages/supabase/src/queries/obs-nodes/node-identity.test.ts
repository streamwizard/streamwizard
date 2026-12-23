import { describe, expect, test } from "bun:test";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../types/supabase";
import { createTestClient, type TestRow } from "../../lib/test-client";
import { consumeIngestClaimToken, lookupIngestNodeByApiKeyHash } from "../ingest/nodes";
import { lookupNodeByApiKeyHash } from "./node-api-keys";
import { consumeClaimToken } from "./nodes";

// How a node gets its identity: an install token links one node, once and
// before it expires, and only a rest_api key names the node in rest-api, for
// as long as the node is linked.

const HASH = "token-hash";
const inMinutes = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString();

function pendingNode(overrides: TestRow = {}): TestRow {
  return { id: "node-1", status: "pending", claim_token_hash: HASH, claim_token_expires_at: inMinutes(10), ...overrides };
}

type Consume = (client: SupabaseClient<Database>, tokenHash: string) => Promise<{ id: string } | null>;

const twins: [name: string, table: "obs_nodes" | "ingest_nodes", consume: Consume][] = [
  ["consumeClaimToken", "obs_nodes", (client, hash) => consumeClaimToken(client, hash, { gpu_bus_id: "0", hostname: "obs-1" })],
  [
    "consumeIngestClaimToken",
    "ingest_nodes",
    (client, hash) =>
      consumeIngestClaimToken(client, hash, {
        hostname: "ingest-1",
        control_secret_ciphertext: "c",
        control_secret_iv: "i",
        control_secret_tag: "t",
      }),
  ],
];

describe.each(twins)("%s", (_name, table, consume) => {
  test("links the pending node once and clears the token", async () => {
    const node = pendingNode();
    const client = createTestClient({ [table]: [node] });

    expect(await consume(client, HASH)).toMatchObject({ id: "node-1", status: "linked" });
    expect(node).toMatchObject({ claim_token_hash: null, claim_token_expires_at: null });
    expect(await consume(client, HASH)).toBeNull();
  });

  test.each([
    ["an expired token", { claim_token_expires_at: inMinutes(-1) }],
    ["a node that is already linked", { status: "linked" }],
    ["another token", { claim_token_hash: "other-hash" }],
  ])("changes nothing for %s", async (_case, overrides) => {
    const node = pendingNode(overrides);
    const before = { ...node };
    expect(await consume(createTestClient({ [table]: [node] }), HASH)).toBeNull();
    expect(node).toEqual(before);
  });
});

test("lookupNodeByApiKeyHash knows rest_api keys only", async () => {
  const client = createTestClient({
    obs_node_api_keys: [
      { node_id: "node-1", key_hash: "rest-hash", type: "rest_api", obs_nodes: { status: "linked" } },
      { node_id: "node-1", key_hash: "command-hash", type: "obs_command", obs_nodes: { status: "linked" } },
    ],
  });
  expect(await lookupNodeByApiKeyHash(client, "rest-hash")).toBe("node-1");
  expect(await lookupNodeByApiKeyHash(client, "command-hash")).toBeNull();
});

// A key names its node only while that node is linked.
type Lookup = (client: SupabaseClient<Database>, keyHash: string) => Promise<string | null>;

const keyLookups: [name: string, table: "obs_node_api_keys" | "ingest_node_api_keys", relation: string, lookup: Lookup][] = [
  ["lookupNodeByApiKeyHash", "obs_node_api_keys", "obs_nodes", lookupNodeByApiKeyHash],
  ["lookupIngestNodeByApiKeyHash", "ingest_node_api_keys", "ingest_nodes", lookupIngestNodeByApiKeyHash],
];

describe.each(keyLookups)("%s", (_name, table, relation, lookup) => {
  const keyOf = (status: string): TestRow => ({ node_id: "node-1", key_hash: "hash", type: "rest_api", [relation]: { status } });

  test("names a linked node", async () => {
    expect(await lookup(createTestClient({ [table]: [keyOf("linked")] }), "hash")).toBe("node-1");
  });

  test.each(["pending", "offline", "disabled"])("knows no key of a %s node", async (status) => {
    expect(await lookup(createTestClient({ [table]: [keyOf(status)] }), "hash")).toBeNull();
  });
});
