import { beforeEach, expect, mock, test } from "bun:test";
import type { ChatCommandRow, ChatCommandValues } from "@repo/supabase/queries/commands/chat-commands";
import { READY_MADE_IDS } from "@repo/workflows/templates/ready-made";

// Switching on a ready-made command that is a workflow makes both, or neither.

const MADE = "9b2f0c2e-8b7d-4c3a-9e5f-1d2c3b4a5e6f";
let existing: { id: string; triggerType: string | null } | null = null;
let rows: Partial<ChatCommandRow>[] = [];
let answer: { id: string } | "taken" = { id: "command" };
let cantBeOn: string | null = null;
const did: unknown[] = [];

const realAuth = await import("@/lib/auth");
mock.module("@/lib/auth", () => ({ ...realAuth, tryAuthContext: async () => ({ user: { id: "user-1" }, supabase: {}, broadcasterId: "1" }) }));
const realCache = await import("next/cache");
mock.module("next/cache", () => ({ ...realCache, revalidatePath: () => {} }));
const realCommands = await import("@repo/supabase/queries/commands/chat-commands");
mock.module("@repo/supabase/queries/commands/chat-commands", () => ({
  ...realCommands,
  listChatCommands: async () => rows,
  listWorkflowCommandRows: async () => [],
  saveChatCommand: async (_client: unknown, _user: string, _id: string | null, values: ChatCommandValues) => {
    if (answer !== "taken") did.push(["command", values.names, values.workflow_id, values.on_discord]);
    return answer;
  },
}));
const realManage = await import("@repo/supabase/queries/workflows/manage");
mock.module("@repo/supabase/queries/workflows/manage", () => ({
  ...realManage,
  getReadyMadeWorkflow: async () => existing,
  deleteWorkflow: async (_client: unknown, _user: string, id: string) => (did.push(["delete", id]), true),
}));
const realPersist = await import("@/lib/workflows/persist");
mock.module("@/lib/workflows/persist", () => ({
  ...realPersist,
  persistWorkflow: async (_ctx: unknown, { target, enabled }: { target: object; enabled: boolean }) => (did.push(["workflow", target, enabled]), { workflowId: MADE }),
}));
const realActions = await import("@/actions/workflows/manage");
mock.module("@/actions/workflows/manage", () => ({
  ...realActions,
  setWorkflowEnabled: async (id: string) => (did.push(["on", id]), { success: cantBeOn === null, error: cantBeOn }),
}));

const { makeReadyMade } = await import("./ready-made");
const press = (id: string, enabled = true) => makeReadyMade({ id, enabled, timeZone: "Europe/Amsterdam" });
const WORKFLOW = ["workflow", { source: "ready_made", template: "uptime" }, false];
const COMMAND = ["command", ["uptime"], MADE, false];

beforeEach(() => {
  [existing, rows, answer, cantBeOn] = [null, [], { id: "command" }, null];
  did.length = 0;
});

test("makes the workflow and its command, and then it goes on", async () => {
  expect(await press("uptime")).toEqual({ success: true, error: null, workflowId: MADE });
  expect(did).toEqual([WORKFLOW, COMMAND, ["on", MADE]]);
});

test("to change it first, it is made and stays off", async () => {
  expect(await press("uptime", false)).toEqual({ success: true, error: null, workflowId: MADE });
  expect(did).toEqual([WORKFLOW, COMMAND]);
});

test("one that can't be on says why, and can be opened", async () => {
  cantBeOn = "Reconnect Twitch so every step can run, then switch it on.";
  expect(await press("uptime")).toEqual({ success: false, error: cantBeOn, workflowId: MADE });
});

test("a name that is taken leaves nothing behind", async () => {
  answer = "taken";
  expect(await press("uptime")).toEqual({ success: false, error: "You already have !uptime. Pick another name, or change that one." });
  expect(did).toEqual([WORKFLOW, ["delete", MADE]]);
});

test("a workflow that is there already gets its command back, once", async () => {
  existing = { id: MADE, triggerType: "command.used" };
  expect((await press("uptime")).success).toBe(true);
  expect(did).toEqual([COMMAND, ["on", MADE]]);
  did.length = 0;
  rows = [{ workflow_id: MADE }];
  expect((await press("uptime")).success).toBe(true);
  expect(did).toEqual([["on", MADE]]);
});

test("one that something else starts now is left alone", async () => {
  existing = { id: MADE, triggerType: "twitch.raid" };
  expect((await press("uptime")).error).toContain("Something else starts");
  expect(did).toEqual([]);
});

test("only the ones we make", async () => {
  expect((await press("hype")).success).toBe(false);
  for (const id of READY_MADE_IDS) expect([id, (await press(id)).success]).toEqual([id, true]);
});
