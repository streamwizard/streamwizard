import { beforeEach, expect, mock, spyOn, test } from "bun:test";
import * as sentry from "@repo/sentry";
import * as nodeQueries from "@repo/supabase/queries/ingest/nodes";
import type { IngestNode } from "@repo/supabase/queries/ingest/nodes";

mock.module("@repo/supabase", () => ({ supabase: {} }));
const { updateIngestNodeMe } = await import("./me");

const write = spyOn(nodeQueries, "updateIngestNodeSelfReport");
const report = spyOn(sentry, "reportError").mockImplementation(() => {});
beforeEach(() => {
  write.mockReset();
  report.mockClear();
});

test("stores the node's address on its own row and answers with the row", async () => {
  const node = { id: "node-1", tailscale_ip: "100.64.0.7" } as IngestNode;
  write.mockResolvedValue(node);
  expect(await updateIngestNodeMe("node-1", { tailscale_ip: "100.64.0.7" })).toEqual({ ok: true, node });
  expect(write).toHaveBeenCalledWith(expect.anything(), "node-1", { tailscale_ip: "100.64.0.7" });
  expect(report).not.toHaveBeenCalled();
});

test("stores the version of the node's ingest and leaves its address alone", async () => {
  const node = { id: "node-1", tailscale_ip: "100.64.0.7" } as IngestNode;
  write.mockResolvedValue(node);
  expect(await updateIngestNodeMe("node-1", { ingest_version: "sha-abc1234" })).toEqual({ ok: true, node });
  expect(write).toHaveBeenCalledWith(expect.anything(), "node-1", { ingest_version: "sha-abc1234" });
});

test("a write that failed is reported and answered as failed", async () => {
  const down = new Error("Database error 08006");
  write.mockRejectedValue(down);
  expect(await updateIngestNodeMe("node-1", { tailscale_ip: "100.64.0.7" })).toEqual({ ok: false });
  expect(report.mock.calls).toEqual([[down, "ingest-nodes.me.update", { nodeId: "node-1" }]]);
});
