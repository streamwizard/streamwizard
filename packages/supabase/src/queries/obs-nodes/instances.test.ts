import { describe, expect, it } from "bun:test";
import { createTestClient } from "../../lib/test-client";
import {
  NODE_INSTANCE_COLUMNS,
  getObsInstanceByIdForNode,
  insertObsInstance,
  isObsInstanceLimitError,
  listObsInstancesByNode,
  listObsInstancesByUserOnNode,
  listRunningObsInstancesByNode,
  listUserInstanceNodes,
  updateObsInstanceByContainerIdForNode,
  updateObsInstanceForNode,
} from "./instances";

// Records every .select() argument. Each chained call returns the same
// builder, and awaiting it (or .single()/.maybeSingle()) resolves to an empty
// result, which is all these queries need to run.
function recordingClient() {
  const selects: unknown[] = [];
  const result = { data: null, error: null };
  const builder: Record<string, unknown> = {};
  for (const method of ["insert", "update", "delete", "eq", "is", "in", "order"]) {
    builder[method] = () => builder;
  }
  builder.select = (...args: unknown[]) => {
    selects.push(args[0]);
    return builder;
  };
  builder.single = async () => ({ data: {}, error: null });
  builder.maybeSingle = async () => result;
  builder.then = (resolve: (v: unknown) => unknown) => resolve(result);
  const client = { from: () => builder } as never;
  return { client, selects };
}

describe("node-facing instance queries", () => {
  it("the node column list has no password columns and no wildcard", () => {
    expect(NODE_INSTANCE_COLUMNS).not.toContain("password");
    expect(NODE_INSTANCE_COLUMNS).not.toContain("*");
  });

  const cases: [string, (client: never) => Promise<unknown>][] = [
    ["listObsInstancesByNode", (c) => listObsInstancesByNode(c, "node-a")],
    ["getObsInstanceByIdForNode", (c) => getObsInstanceByIdForNode(c, "i1", "node-a")],
    ["insertObsInstance", (c) => insertObsInstance(c, {} as never)],
    ["updateObsInstanceForNode", (c) => updateObsInstanceForNode(c, "i1", "node-a", {})],
    ["updateObsInstanceByContainerIdForNode", (c) => updateObsInstanceByContainerIdForNode(c, "c1", "node-a", {})],
    ["listRunningObsInstancesByNode", (c) => listRunningObsInstancesByNode(c, "node-a")],
    ["listObsInstancesByUserOnNode", (c) => listObsInstancesByUserOnNode(c, "u1", "node-a")],
  ];

  for (const [name, run] of cases) {
    it(`${name} selects only the node column list`, async () => {
      const { client, selects } = recordingClient();
      await run(client);
      expect(selects).toEqual([NODE_INSTANCE_COLUMNS]);
    });
  }
});

it("listUserInstanceNodes lists the user's own instances, with their node", async () => {
  const own = { user_id: "u1", updated_at: "2026-12-01T00:00:00Z" };
  const client = createTestClient({
    obs_instances: [
      { ...own, id: "i1", status: "running", node_id: "n1", obs_nodes: { api_url: "http://n1.example.org:3000" } },
      { ...own, id: "i2", status: "stopped", node_id: "n2", obs_nodes: { api_url: null } },
      { ...own, id: "i3", user_id: "u2", status: "running", node_id: "n1", obs_nodes: null },
    ],
  });
  const updatedAt = own.updated_at;
  expect(await listUserInstanceNodes(client, "u1")).toEqual([
    { id: "i1", status: "running", updatedAt, nodeId: "n1", apiUrl: "http://n1.example.org:3000" },
    { id: "i2", status: "stopped", updatedAt, nodeId: "n2", apiUrl: null },
  ]);
});

describe("isObsInstanceLimitError", () => {
  it("recognises what the plan limit trigger raises", () => {
    expect(isObsInstanceLimitError({ code: "P0001", message: "obs_instance_limit_reached" })).toBe(true);
  });

  it("is false for any other database error", () => {
    expect(isObsInstanceLimitError({ code: "P0001", message: "something else" })).toBe(false);
    expect(isObsInstanceLimitError({ code: "23505", message: "obs_instance_limit_reached" })).toBe(false);
    expect(isObsInstanceLimitError(new Error("obs_instance_limit_reached"))).toBe(false);
    expect(isObsInstanceLimitError(null)).toBe(false);
    expect(isObsInstanceLimitError("obs_instance_limit_reached")).toBe(false);
  });
});
