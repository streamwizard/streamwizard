import { beforeEach, describe, expect, test } from "bun:test";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../types/supabase";
import { createTestClient, type TestRow } from "../../lib/test-client";
import {
  countActiveObsInstancesForNode,
  deleteObsInstanceForNode,
  getObsInstanceByIdForNode,
  getObsInstanceOwnerForNode,
  getObsInstancePasswordFieldsForNode,
  listObsInstancesByNode,
  listObsInstancesByUserOnNode,
  listRunningObsInstancesByNode,
  setObsInstanceVncPasswordIfMissingForNode,
  sumAllocatedVramForNode,
  updateObsInstanceByContainerIdForNode,
  updateObsInstanceForNode,
  userHasInstanceOnNode,
} from "./instances";

// rest-api runs these on the service role for a node's API key, so the node_id
// filter in each query is what keeps a node to its own instances.

type Client = SupabaseClient<Database>;

const VNC = { ciphertext: "new", iv: "iv", tag: "tag" };

function instance(id: string, nodeId: string, userId: string): TestRow {
  return {
    id,
    node_id: nodeId,
    user_id: userId,
    container_id: `container-${id}`,
    status: "running",
    vram_allocated_mb: 1000,
    vnc_password_ciphertext: null,
  };
}

let tables: { obs_instances: TestRow[] };
let client: Client;

beforeEach(() => {
  // shared-user has an instance on both nodes; a-user and b-user on one each.
  tables = {
    obs_instances: [
      instance("a1", "node-a", "shared-user"),
      instance("a2", "node-a", "a-user"),
      instance("b1", "node-b", "shared-user"),
      instance("b2", "node-b", "b-user"),
    ],
  };
  client = createTestClient(tables);
});

const rowOf = (id: string) => tables.obs_instances.find((row) => row.id === id);

describe("one instance", () => {
  const calls: [name: string, call: (client: Client, id: string) => Promise<unknown>, refused: unknown][] = [
    ["getObsInstanceByIdForNode", (c, id) => getObsInstanceByIdForNode(c, id, "node-a"), null],
    ["getObsInstanceOwnerForNode", (c, id) => getObsInstanceOwnerForNode(c, id, "node-a"), null],
    ["getObsInstancePasswordFieldsForNode", (c, id) => getObsInstancePasswordFieldsForNode(c, id, "node-a"), null],
    ["updateObsInstanceForNode", (c, id) => updateObsInstanceForNode(c, id, "node-a", { status: "stopped" }), null],
    [
      "updateObsInstanceByContainerIdForNode",
      (c, id) => updateObsInstanceByContainerIdForNode(c, `container-${id}`, "node-a", { status: "stopped" }),
      null,
    ],
    ["deleteObsInstanceForNode", (c, id) => deleteObsInstanceForNode(c, id, "node-a"), null],
    ["setObsInstanceVncPasswordIfMissingForNode", (c, id) => setObsInstanceVncPasswordIfMissingForNode(c, id, "node-a", VNC), false],
  ];

  test.each(calls)("%s reaches the node's own instance and no other node's", async (_name, call, refused) => {
    const before = structuredClone(rowOf("b1"));
    expect(await call(client, "b1")).toEqual(refused);
    expect(rowOf("b1")).toEqual(before);

    expect(await call(client, "a1")).toBeTruthy();
  });

  test("setObsInstanceVncPasswordIfMissingForNode keeps a password that is already stored", async () => {
    expect(await setObsInstanceVncPasswordIfMissingForNode(client, "a1", "node-a", { ...VNC, ciphertext: "first" })).toBe(true);
    expect(await setObsInstanceVncPasswordIfMissingForNode(client, "a1", "node-a", { ...VNC, ciphertext: "second" })).toBe(false);
    expect(rowOf("a1")?.vnc_password_ciphertext).toBe("first");
  });
});

describe("a node's instances", () => {
  const ids = (rows: { id: string }[]) => rows.map((row) => row.id);

  test("lists hold only the node's own rows", async () => {
    expect(ids(await listObsInstancesByNode(client, "node-a"))).toEqual(["a1", "a2"]);
    expect(ids(await listRunningObsInstancesByNode(client, "node-a"))).toEqual(["a1", "a2"]);
    expect(ids(await listObsInstancesByUserOnNode(client, "shared-user", "node-a"))).toEqual(["a1"]);
  });

  test("counts and sums cover only the node's own rows", async () => {
    expect(await countActiveObsInstancesForNode(client, "node-a")).toBe(2);
    expect(await sumAllocatedVramForNode(client, "node-a")).toBe(2000);
  });

  test("userHasInstanceOnNode is true only on the node that hosts the user", async () => {
    expect(await userHasInstanceOnNode(client, "a-user", "node-a")).toBe(true);
    expect(await userHasInstanceOnNode(client, "b-user", "node-a")).toBe(false);
  });
});
