import { describe, expect, it } from "bun:test";
import { createTestClient, type TestRow } from "../../lib/test-client";
import { pickAvailableNode } from "./instances";

// Nodes are listed oldest first, the order pickAvailableNode asks for.
const node = (id: string, fields: TestRow = {}): TestRow => ({
  id,
  status: "linked",
  api_url: `http://${id}.example.org:3000`,
  max_instances: 1,
  ...fields,
});
const instance = (nodeId: string, status: string): TestRow => ({ id: `${nodeId}-${status}`, node_id: nodeId, status });

describe("pickAvailableNode", () => {
  it("returns the oldest linked node that has an address and capacity", async () => {
    const client = createTestClient({ obs_nodes: [node("a", { max_instances: 2 }), node("b")] });
    expect(await pickAvailableNode(client)).toEqual({ id: "a", api_url: "http://a.example.org:3000", max_instances: 2 });
  });

  it("skips a linked node with no address and picks the next one", async () => {
    const client = createTestClient({
      obs_nodes: [node("no-address", { api_url: null, max_instances: 10 }), node("blank-address", { api_url: "  " }), node("b")],
    });
    expect((await pickAvailableNode(client))?.id).toBe("b");
  });

  it("returns null when no linked node has an address", async () => {
    const client = createTestClient({ obs_nodes: [node("no-address", { api_url: null, max_instances: 10 })] });
    expect(await pickAvailableNode(client)).toBeNull();
  });

  it("skips a node that is not linked", async () => {
    const client = createTestClient({ obs_nodes: [node("pending", { status: "pending" }), node("b")] });
    expect((await pickAvailableNode(client))?.id).toBe("b");
  });

  it("skips a full node; stopped instances don't count", async () => {
    const client = createTestClient({
      obs_nodes: [node("full"), node("b")],
      obs_instances: [instance("full", "running"), instance("b", "stopped")],
    });
    expect((await pickAvailableNode(client))?.id).toBe("b");
  });

  it("returns null when every node is full or there are none", async () => {
    expect(await pickAvailableNode(createTestClient({ obs_nodes: [node("full")], obs_instances: [instance("full", "creating")] }))).toBeNull();
    expect(await pickAvailableNode(createTestClient({ obs_nodes: [] }))).toBeNull();
  });
});
