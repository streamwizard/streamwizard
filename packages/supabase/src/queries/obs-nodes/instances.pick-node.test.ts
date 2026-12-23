import { describe, expect, it } from "bun:test";
import { createTestClient, type TestRow } from "../../lib/test-client";
import { pickAvailableNode } from "./instances";

// Nodes are listed oldest first, the order pickAvailableNode asks for.
const node = (id: string, fields: TestRow = {}): TestRow => ({
  id,
  status: "linked",
  api_url: `http://${id}.example.org:3000`,
  maintenance: false,
  max_instances: 1,
  max_encoder_sessions: 8,
  ...fields,
});
const instance = (nodeId: string, status: string): TestRow => ({ id: `${nodeId}-${status}`, node_id: nodeId, status });
const up = async () => true;
/** Every node answers except the ones named. */
const down = (...ids: string[]) => async (apiUrl: string) => !ids.some((id) => apiUrl === `http://${id}.example.org:3000`);

describe("pickAvailableNode", () => {
  it("returns the oldest linked node that has an address and capacity", async () => {
    const client = createTestClient({ obs_nodes: [node("a", { max_instances: 2 }), node("b")] });
    expect(await pickAvailableNode(client, up)).toEqual({ id: "a", api_url: "http://a.example.org:3000" });
  });

  it("skips a linked node with no address and picks the next one", async () => {
    const client = createTestClient({
      obs_nodes: [node("no-address", { api_url: null, max_instances: 10 }), node("blank-address", { api_url: "  " }), node("b")],
    });
    expect((await pickAvailableNode(client, up))?.id).toBe("b");
  });

  it("returns null when no linked node has an address", async () => {
    const client = createTestClient({ obs_nodes: [node("no-address", { api_url: null, max_instances: 10 })] });
    expect(await pickAvailableNode(client, up)).toBeNull();
  });

  it("skips a node that is not linked", async () => {
    const client = createTestClient({ obs_nodes: [node("pending", { status: "pending" }), node("b")] });
    expect((await pickAvailableNode(client, up))?.id).toBe("b");
  });

  it("skips a full node; stopped instances don't count", async () => {
    const client = createTestClient({
      obs_nodes: [node("full"), node("b")],
      obs_instances: [instance("full", "running"), instance("b", "stopped")],
    });
    expect((await pickAvailableNode(client, up))?.id).toBe("b");
  });

  it("returns null when every node is full or there are none", async () => {
    expect(await pickAvailableNode(createTestClient({ obs_nodes: [node("full")], obs_instances: [instance("full", "creating")] }), up)).toBeNull();
    expect(await pickAvailableNode(createTestClient({ obs_nodes: [] }), up)).toBeNull();
  });

  it("skips a node that doesn't answer, and takes it again once it does", async () => {
    const client = createTestClient({ obs_nodes: [node("a"), node("b")] });
    expect((await pickAvailableNode(client, down("a")))?.id).toBe("b");
    expect((await pickAvailableNode(client, up))?.id).toBe("a");
    expect(await pickAvailableNode(client, down("a", "b"))).toBeNull();
  });

  it("skips a node in maintenance", async () => {
    const client = createTestClient({ obs_nodes: [node("a", { maintenance: true }), node("b")] });
    expect((await pickAvailableNode(client, up))?.id).toBe("b");
  });

  it("stops at the encoder limit too; a node without one goes by max_instances", async () => {
    const busy = [instance("a", "running"), instance("a", "creating")];
    const nodes = (max_encoder_sessions: number | null) => [node("a", { max_instances: 10, max_encoder_sessions }), node("b")];
    expect((await pickAvailableNode(createTestClient({ obs_nodes: nodes(2), obs_instances: busy }), up))?.id).toBe("b");
    expect((await pickAvailableNode(createTestClient({ obs_nodes: nodes(3), obs_instances: busy }), up))?.id).toBe("a");
    expect((await pickAvailableNode(createTestClient({ obs_nodes: nodes(null), obs_instances: busy }), up))?.id).toBe("a");
  });

  it("asks only the nodes it could use, oldest first", async () => {
    const asked: string[] = [];
    const client = createTestClient({
      obs_nodes: [node("full"), node("a"), node("b")],
      obs_instances: [instance("full", "running")],
    });
    await pickAvailableNode(client, async (apiUrl) => asked.push(apiUrl) > 0);
    expect(asked).toEqual(["http://a.example.org:3000"]);
  });
});
