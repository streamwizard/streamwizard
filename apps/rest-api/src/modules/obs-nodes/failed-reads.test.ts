import { afterAll, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { randomBytes } from "crypto";
import { Hono } from "hono";
import * as roles from "@repo/supabase/queries/auth/roles";
import * as ingestNodes from "@repo/supabase/queries/ingest/nodes";
import * as instances from "@repo/supabase/queries/obs-nodes/instances";
import * as nodeKeys from "@repo/supabase/queries/obs-nodes/node-api-keys";
import * as nodes from "@repo/supabase/queries/obs-nodes/nodes";
import * as subscriptions from "@repo/supabase/queries/subscriptions/subscriptions";
import { createApiErrorHandler } from "@/middleware/error-handler";

// A node acts on what it hears: a 404 means its instance is gone, `is_admin:
// false` turns an admin away, "invalid token" ends an install. A read that
// failed is none of those, so it is a 500 and the node tries again.

mock.module("@/env", () => ({ env: {} }));
const { ingestNodeRoutes } = await import("@/modules/ingest-nodes/routes");
const { obsNodeRoutes } = await import("@/modules/obs-nodes/routes");

const TIMEOUT = new Error("statement timeout");
const ID = "3f2b8c1d-9a47-4e0e-8f5b-6c1d2e3f4a5b";
// Not a node of another test: a node's own row is cached per process.
const NODE = "3f2b8c1d-9a47-4e0e-8f5b-000000000500";
const reads = [
  spyOn(roles, "isUserAdmin"),
  spyOn(ingestNodes, "claimIngestNodeByTokenHash"),
  spyOn(instances, "getObsInstanceByIdForNode"),
  spyOn(instances, "getObsInstanceOwnerForNode"),
  spyOn(instances, "updateObsInstanceByContainerIdForNode"),
  spyOn(nodes, "claimNodeByTokenHash"),
  spyOn(nodes, "getNodeById"),
  spyOn(subscriptions, "getSubscriptionLimits"),
];
const nodeKey = spyOn(nodeKeys, "lookupNodeByApiKeyHash");
const report = mock();
afterAll(() => mock.restore());

const app = new Hono().route("/obs", obsNodeRoutes).route("/ingest", ingestNodeRoutes);
app.onError(createApiErrorHandler(report));

beforeEach(() => {
  report.mockClear();
  nodeKey.mockReset().mockResolvedValue(NODE);
  for (const read of reads) read.mockReset().mockRejectedValue(TIMEOUT);
});

const claim = { token: randomBytes(32).toString("hex"), gpu_bus_id: "PCI:1:0:0" };
const event = { type: "lifecycle", action: "started" };

test.each([
  ["GET", `/obs/instances/${ID}`],
  ["PATCH", "/obs/instances/by-container/container-1", { status: "stopped" }],
  ["POST", `/obs/instances/${ID}/events`, event],
  ["POST", `/obs/instances/${ID}/storage-credentials`, {}],
  ["GET", `/obs/users/${ID}/is-admin`],
  ["GET", `/obs/subscriptions/${ID}/limits`],
  ["GET", "/obs/me"],
  ["POST", "/obs/claim", claim],
  ["POST", "/ingest/claim", claim],
] as [string, string, unknown?][])("%s %s answers 500 when its read fails", async (method, path, body) => {
  const res = await app.request(path, {
    method,
    headers: { Authorization: "Bearer failed-reads-test", "Content-Type": "application/json" },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  expect(res.status).toBe(500);
  expect(await res.json()).toEqual({ error: "Internal server error", requestId: null });
  expect(report.mock.calls.map((args) => args[0])).toEqual([TIMEOUT]);
});
