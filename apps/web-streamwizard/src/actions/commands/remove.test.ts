import { beforeEach, expect, mock, test } from "bun:test";

// Removing several commands at once: what goes, and what stays.

const [OWN, BUILTIN, READY, FLOW] = ["4a1f0c2e", "9b2f0c2e", "7d0f3c55", "1c0f3c55"].map((start) => `${start}-8b7d-4c3a-9e5f-1d2c3b4a5e6f`) as [string, string, string, string];
const MINE = "2e0f3c55-8b7d-4c3a-9e5f-1d2c3b4a5e6f";
const rows = [
  { id: OWN, workflow_id: MINE, workflow: { readyMade: null } },
  { id: BUILTIN, workflow_id: null, workflow: null },
  { id: READY, workflow_id: FLOW, workflow: { readyMade: "uptime" } },
];
let deleted: string[][] = [];
let workflows: string[] = [];
let workflowError: string | null = null;
let signedIn = true;

const realAuth = await import("@/lib/auth");
mock.module("@/lib/auth", () => ({ ...realAuth, tryAuthContext: async () => (signedIn ? { user: { id: "user-1" }, supabase: {} } : null) }));
const realCache = await import("next/cache");
mock.module("next/cache", () => ({ ...realCache, revalidatePath: () => {} }));
mock.module("@/server/commands/notify", () => ({ notifyCommandsChanged: async () => {} }));
const realCommands = await import("@repo/supabase/queries/commands/chat-commands");
mock.module("@repo/supabase/queries/commands/chat-commands", () => ({
  ...realCommands,
  listChatCommands: async () => rows,
  deleteChatCommands: async (_client: unknown, _user: string, ids: string[]) => void deleted.push(ids),
}));
const realManage = await import("@/actions/workflows/manage");
mock.module("@/actions/workflows/manage", () => ({ ...realManage, deleteWorkflow: async (id: string) => (workflows.push(id), { success: !workflowError, error: workflowError }) }));

const { deleteCommands } = await import("./remove");

beforeEach(() => {
  [deleted, workflows, workflowError, signedIn] = [[], [], null, true];
});

test("a ready-made one goes with its workflow, and the streamer's own workflow stays", async () => {
  expect(await deleteCommands([OWN, BUILTIN, READY])).toEqual({ success: true, error: null });
  expect(deleted).toEqual([[OWN, BUILTIN]]);
  expect(workflows).toEqual([FLOW]);
});

test("only what was ticked goes, and one that is gone already or isn't theirs does nothing", async () => {
  expect((await deleteCommands([BUILTIN, MINE])).success).toBe(true);
  expect(deleted).toEqual([[BUILTIN]]);
  expect(workflows).toEqual([]);
});

test("says it when one didn't work", async () => {
  workflowError = "No";
  expect((await deleteCommands([OWN, READY])).error).toBe("Some commands couldn't be removed. Try those again in a minute.");
});

test("refuses without a session, without commands, and what isn't an id", async () => {
  expect((await deleteCommands([])).success).toBe(false);
  expect((await deleteCommands(["nope"])).success).toBe(false);
  signedIn = false;
  expect((await deleteCommands([OWN])).error).toContain("sign in again");
  expect([deleted, workflows]).toEqual([[], []]);
});
