import { afterAll, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { createHash } from "crypto";
import { keepAdminLog } from "@/lib/admin-log/test-admin-log";

const NODE = "aaaaaaaa-0000-4000-8000-000000000001";

// Spread the real exports: bun shares module mocks across test files.
const realAssertAdmin = await import("@/lib/auth/assert-admin");
mock.module("@/lib/auth/assert-admin", () => ({ ...realAssertAdmin, assertAdmin: async () => "admin-user" }));
mock.module("@/lib/env", () => ({ env: {} }));
mock.module("next/cache", () => ({ revalidatePath: () => {} }));
const realAdmin = await import("@repo/supabase/next/admin");
mock.module("@repo/supabase/next/admin", () => ({ ...realAdmin, createAdminClient: () => ({}), supabaseAdmin: {} }));

const queries = await import("@repo/supabase/queries/obs-nodes/node-keys");
const revoke = spyOn(queries, "revokeNodeKeys");
const replace = spyOn(queries, "replaceNodeKey");
const closeSockets = spyOn(await import("@repo/ws-client"), "revokeIngestNodeSockets").mockResolvedValue({ ok: true });
const report = spyOn(await import("@repo/sentry"), "reportError").mockImplementation(() => {});
const { rows } = await keepAdminLog();
afterAll(() => {
  for (const spy of [revoke, replace, closeSockets, report]) spy.mockRestore();
});

const { replaceNodeKeyAction, revokeNodeKeyAction } = await import("./keys");

beforeEach(() => {
  revoke.mockReset().mockResolvedValue(true);
  replace.mockReset().mockResolvedValue("linked");
  closeSockets.mockClear();
  report.mockClear();
});

test.each([
  ["obs", "nodes", 0],
  ["ingest", "ingest-nodes", 1],
] as const)("revoking the key of an %s node is in the admin log and ends its live sockets", async (kind, log, sockets) => {
  expect(await revokeNodeKeyAction({ kind, nodeId: NODE })).toEqual({ error: null });
  expect(revoke.mock.calls[0]!.slice(1)).toEqual([kind, NODE]);
  expect(rows).toMatchObject([{ actor_user_id: "admin-user", action: `${log}.revoke-key`, target: NODE, result: "done" }]);
  expect(closeSockets).toHaveBeenCalledTimes(sockets);
});

test("a new key is only in the command: what is stored is its hash, and the log names the node", async () => {
  const { data } = await replaceNodeKeyAction({ kind: "obs", nodeId: NODE });
  const key = data!.command.match(/[0-9a-f]{64}/)![0];
  expect(data!.status).toBe("linked");
  expect(replace.mock.calls[0]!.slice(1)).toEqual(["obs", NODE, createHash("sha256").update(key).digest("hex")]);
  expect(rows).toMatchObject([{ action: "nodes.replace-key", target: NODE, result: "done" }]);
  expect(JSON.stringify(rows)).not.toContain(key);
});

test("a failure says so, without the key, and is logged as failed", async () => {
  replace.mockRejectedValue(new Error("db down"));
  expect(await replaceNodeKeyAction({ kind: "ingest", nodeId: NODE })).toEqual({ data: null, error: "Couldn't make a new key. Try again?" });
  expect(rows).toMatchObject([{ action: "ingest-nodes.replace-key", result: "failed" }]);
  expect(JSON.stringify(report.mock.calls)).not.toMatch(/[0-9a-f]{64}/);
});

test("a node that isn't there, isn't installed or isn't a node gets nothing", async () => {
  revoke.mockResolvedValue(false);
  replace.mockResolvedValue(null);
  expect((await revokeNodeKeyAction({ kind: "ingest", nodeId: NODE })).error).toBe("Node not found.");
  expect(closeSockets).not.toHaveBeenCalled();
  expect((await replaceNodeKeyAction({ kind: "obs", nodeId: NODE })).data).toBeNull();

  revoke.mockClear();
  expect((await revokeNodeKeyAction({ kind: "vm" as never, nodeId: NODE })).error).toBe("Node not found.");
  expect((await revokeNodeKeyAction({ kind: "obs", nodeId: "node-1" })).error).toBe("Node not found.");
  expect(revoke).not.toHaveBeenCalled();
});
