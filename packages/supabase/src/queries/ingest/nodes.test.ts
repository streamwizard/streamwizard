import { expect, test } from "bun:test";
import { createClient } from "@supabase/supabase-js";
import { createAnsweringClient } from "../../lib/test-client";
import type { Database } from "../../types/supabase";
import {
  getActiveIngestNodeHosts,
  listIngestNodeRegistryRows,
  listIngestNodes,
  lookupIngestNodeByApiKeyHash,
  updateIngestNodeCapacity,
  updateIngestNodeSelfReport,
} from "./nodes";

const clientAnswering = (response: () => Response) =>
  createClient<Database>("http://db.test", "key", {
    global: { fetch: (async () => response()) as unknown as typeof fetch },
  });
const failing = clientAnswering(() => Response.json({ message: "boom" }, { status: 500 }));
const empty = clientAnswering(() => Response.json([]));

test("getActiveIngestNodeHosts: null only when no node is ready", async () => {
  expect(await getActiveIngestNodeHosts(empty)).toBeNull();
  await expect(getActiveIngestNodeHosts(failing)).rejects.toMatchObject({ message: "boom" });
});

const HOSTS = { public_hostname: "ingest.test", public_ip: null, tailscale_ip: null };
// The most recently claimed node first, as the query asks for them.
const NODES = [
  { ready: false, hosts: { ...HOSTS, public_hostname: "new.test" } },
  { ready: true, hosts: HOSTS },
];
/** A database with NODES; without the ready_at column it refuses to filter on it. */
const withNodes = (hasReadyAt: boolean) =>
  createClient<Database>("http://db.test", "key", {
    global: {
      fetch: (async (input: string) => {
        const params = new URL(input).searchParams;
        expect(params.get("status")).toBe("eq.linked");
        expect(params.get("order")).toBe("created_at.desc");
        const onlyReady = params.get("ready_at") === "not.is.null";
        if (onlyReady && !hasReadyAt) {
          return Response.json({ code: "42703", message: "column ingest_nodes.ready_at does not exist" }, { status: 400 });
        }
        return Response.json(NODES.filter((n) => n.ready || !onlyReady).slice(0, 1).map((n) => n.hosts));
      }) as unknown as typeof fetch,
    },
  });

test("getActiveIngestNodeHosts: a claimed node whose ingest doesn't run yet gets no streams", async () => {
  expect(await getActiveIngestNodeHosts(withNodes(true))).toEqual(HOSTS);
});

test("getActiveIngestNodeHosts: every linked node counts on a database without ready_at", async () => {
  expect(await getActiveIngestNodeHosts(withNodes(false))).toMatchObject({ public_hostname: "new.test" });
});

test("lookupIngestNodeByApiKeyHash: null only for a key we don't know", async () => {
  expect(await lookupIngestNodeByApiKeyHash(empty, "hash")).toBeNull();
  await expect(lookupIngestNodeByApiKeyHash(failing, "hash")).rejects.toMatchObject({ message: "boom" });
});

test("listIngestNodeRegistryRows: says which nodes are ready, and works without the column", async () => {
  const row = { id: "node-1", name: "ingest-1" };
  const database = (hasReadyAt: boolean) =>
    createClient<Database>("http://db.test", "key", {
      global: {
        fetch: (async (input: string) => {
          const asked = new URL(input).searchParams.get("select")!.split(",").includes("ready_at");
          if (!asked) return Response.json([row]);
          return hasReadyAt
            ? Response.json([{ ...row, ready_at: "2026-08-01T00:00:00Z" }])
            : Response.json({ code: "42703", message: "column ingest_nodes.ready_at does not exist" }, { status: 400 });
        }) as unknown as typeof fetch,
      },
    });
  expect(await listIngestNodeRegistryRows(database(true))).toMatchObject({ data: [{ ready_at: "2026-08-01T00:00:00Z" }], error: null });
  expect(await listIngestNodeRegistryRows(database(false))).toEqual({ data: [row], error: null } as never);
  expect(await listIngestNodeRegistryRows(failing)).toEqual({ data: null, error: "boom" });
});

test("listIngestNodes: says which build a node runs, and works without the column", async () => {
  const row = { id: "node-1", name: "ingest-1" };
  const withVersion = createAnsweringClient([{ data: [{ ...row, ingest_version: "1.4.0" }] }]);
  expect(await listIngestNodes(withVersion.client)).toMatchObject({ data: [{ ingest_version: "1.4.0" }], error: null });
  const without = createAnsweringClient([{ error: { code: "42703" } }, { data: [row] }]);
  expect(await listIngestNodes(without.client)).toEqual({ data: [row], error: null } as never);
  expect(without.requests[1]!.params.select).not.toContain("ingest_version");
  expect(await listIngestNodes(failing)).toEqual({ data: null, error: "boom" });
});

test("updateIngestNodeCapacity: gives the saved speed back, so the form can show it again", async () => {
  const fields = { name: "ingest-1", max_concurrent_sessions: null, nic_capacity_mbps: 10_000, public_hostname: null };
  const { client, requests } = createAnsweringClient([{ data: { id: "node-1", ...fields } }]);
  expect(await updateIngestNodeCapacity(client, "node-1", fields)).toMatchObject({ data: { nic_capacity_mbps: 10_000 }, error: null });
  expect(requests[0]).toMatchObject({ method: "PATCH", body: fields });
  expect(requests[0]!.params.select!.split(",").map((column) => column.trim())).toContain("nic_capacity_mbps");
});

test("updateIngestNodeSelfReport: writes only what the node reported, on its own row", async () => {
  const { client, requests } = createAnsweringClient([{ data: { id: "node-1" } }]);
  await updateIngestNodeSelfReport(client, "node-1", { ingest_version: "1.4.0" });
  expect(requests[0]).toMatchObject({ method: "PATCH", path: "ingest_nodes", params: { id: "eq.node-1" } });
  expect(requests[0]!.body).toEqual({ ingest_version: "1.4.0" });
});

test("updateIngestNodeSelfReport: a failed write throws, without the address it wrote", async () => {
  const refused = { code: "22P02", message: 'invalid input syntax for type inet: "100.64.0.7"' };
  const refusing = clientAnswering(() => Response.json(refused, { status: 400 }));
  const write = updateIngestNodeSelfReport(refusing, "node-1", { tailscale_ip: "100.64.0.7" });
  await expect(write).rejects.toMatchObject({ code: "22P02", message: "Database error 22P02" });
});
