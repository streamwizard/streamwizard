import { afterAll, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { getStep } from "@repo/workflows/catalog/registry";
import type { TriggerDef } from "@repo/workflows/catalog/types";
import { definitionWithTrigger, insertStep } from "@repo/workflows/definition/edit";
import { makeShared } from "@repo/workflows/library/shared-content";
import { tryItEvent } from "@repo/workflows/messages";
import * as auth from "@/lib/auth";
import * as tracking from "@/lib/tracking/track";

// Which analytics events the workflow actions send: one per thing that
// happened, one action_failed for what failed, and nothing in them a streamer
// typed.

const WORKFLOW = "4a1f0c2e-8b7d-4c3a-9e5f-1d2c3b4a5e6f";
const SHARED = "9b2c1d3e-1a2b-4c3d-8e4f-5a6b7c8d9e0f";
const RUN = "1c2d3e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f";
const SECRET = "typed-by-the-streamer";

let events: { event: string; properties: Record<string, unknown> }[] = [];
let refusal: Error | null = null;
let count = 0;
let engineUp = true;

const spies = [
  spyOn(auth, "tryAuthContext").mockResolvedValue({ user: { id: "user-1" }, supabase: {}, broadcasterId: "1" } as never),
  spyOn(tracking, "track").mockImplementation(async (event, properties) => void events.push({ event, properties: { ...properties } })),
];
afterAll(() => spies.forEach((spy) => spy.mockRestore()));

const START = { from: "trigger", kind: "next" } as const;
const chat = (message: string) => insertStep(definitionWithTrigger("twitch.raid"), START, "twitch.send_chat", { message }).definition;

// Spread the real exports: bun shares module mocks across test files.
const realCache = await import("next/cache");
mock.module("next/cache", () => ({ ...realCache, revalidatePath: () => {}, revalidateTag: () => {} }));
let commands: unknown[] = [];
const deletedCommands: string[] = [];
const realCommands = await import("@repo/supabase/queries/commands/chat-commands");
mock.module("@repo/supabase/queries/commands/chat-commands", () => ({ ...realCommands, listChatCommands: async () => commands,
  deleteChatCommands: async (_client: unknown, _user: string, ids: string[]) => void deletedCommands.push(...ids),
}));
mock.module("@/server/commands/notify", () => ({ notifyCommandsChanged: async () => {} }));
const realWorkflows = await import("@repo/supabase/queries/workflows/workflows");
mock.module("@repo/supabase/queries/workflows/workflows", () => ({
  ...realWorkflows,
  saveWorkflowVersion: async (_client: unknown, input: { enabled: boolean | null }) => {
    if (refusal) throw refusal;
    return { workflowId: WORKFLOW, version: 4, enabled: input.enabled ?? false, becameOwn: false };
  },
}));
const realManage = await import("@repo/supabase/queries/workflows/manage");
mock.module("@repo/supabase/queries/workflows/manage", () => ({
  ...realManage,
  countWorkflows: async () => count,
  deleteWorkflow: async () => !refusal,
  getRunForReplay: async () => ({ workflowId: WORKFLOW, event: tryItEvent((getStep("twitch.raid") as TriggerDef).sample, {}, { id: "1", login: SECRET, name: SECRET }) }),
  getWorkflowForEdit: async () => ({ version: 4, definition: chat(SECRET) }),
  setWorkflowEnabled: async () => {
    if (refusal) throw refusal;
    return true;
  },
}));
const realTriggers = await import("@repo/supabase/queries/workflows/triggers");
mock.module("@repo/supabase/queries/workflows/triggers", () => ({ ...realTriggers, getWorkflowTriggerForTest: async () => null }));
const realShared = await import("@repo/supabase/queries/workflows/shared");
mock.module("@repo/supabase/queries/workflows/shared", () => ({
  ...realShared,
  submitSharedWorkflow: async () => !refusal,
  stopSharingWorkflow: async () => {},
  getLibraryWorkflow: async () => ({ id: SHARED, slug: SECRET, name: SECRET, description: SECRET, content: makeShared(chat(SECRET)), publishedAt: "2026-12-23T00:00:00Z", maker: null }),
}));
const realUser = await import("@repo/supabase/queries/users/user");
mock.module("@repo/supabase/queries/users/user", () => ({ ...realUser, getTwitchLinkByUserId: async () => ({ twitch_scopes: null }) }));
const realNew = await import("@/lib/workflows/new-workflow");
mock.module("@/lib/workflows/new-workflow", () => ({ ...realNew, firstPlayerId: async () => null }));
const realLimits = await import("@/lib/workflows/limits");
mock.module("@/lib/workflows/limits", () => ({
  ...realLimits,
  loadStepProducts: async () => [],
  loadWorkflowLimits: async () => ({ max_workflows: 3, max_steps_per_workflow: 2, allowed_step_types: null }),
}));
const realWs = await import("@repo/ws-client");
mock.module("@repo/ws-client", () => ({ ...realWs, broadcastToUser: async () => (engineUp ? { ok: true } : { ok: false, reason: "disabled" }) }));

const manage = await import("./manage");
const { saveWorkflow } = await import("./save");
const { shareWorkflow, stopSharing, createWorkflowFromShared } = await import("./share");
const { replayWorkflowRun, tryWorkflow } = await import("./run");

const save = (definition: unknown, enabled: boolean | null = null) =>
  saveWorkflow({ workflowId: WORKFLOW, name: SECRET, definition, enabled, expectedVersion: 3 });
const share = () => shareWorkflow({ workflowId: WORKFLOW, version: 4, name: SECRET, description: `${SECRET} does this`, showMaker: true });

beforeEach(() => {
  events = [];
  refusal = null;
  count = 1;
  engineUp = true;
});

test("a new workflow says where it came from, what starts it and how many the account has", async () => {
  await manage.createBlankWorkflow("twitch.raid", "UTC");
  await manage.createWorkflowFromTemplate("thank-raiders", "UTC");
  await createWorkflowFromShared("thank-you", "UTC");
  const common = { workflow_id: WORKFLOW, trigger: "twitch.raid", workflow_count: 2, workflow_limit: 3 };
  expect(events).toEqual([
    { event: "workflow_created", properties: { ...common, source: "blank" } },
    { event: "workflow_created", properties: { ...common, source: "template", template: "thank-raiders" } },
    { event: "workflow_created", properties: { ...common, source: "library", shared_workflow_id: SHARED } },
  ]);
});

test("a template takes only a Discord id as its channel", async () => {
  expect(await manage.createWorkflowFromTemplate("discord-thank-raiders", "UTC", { channelId: "#general" })).toEqual({ data: null, error: "Pick a Discord channel from the list." });
  expect(events).toEqual([]);
});

test("one workflow too many counts as reaching the limit, not as made", async () => {
  count = 3;
  await manage.createBlankWorkflow("twitch.raid", "UTC");
  expect(events).toEqual([
    { event: "workflow_limit_hit", properties: { limit: "workflows" } },
    { event: "action_failed", properties: { area: "workflows", error_code: "refused" } },
  ]);
});

test("a save lists the kinds of steps", async () => {
  await save(chat(SECRET));
  expect(events).toEqual([
    {
      event: "workflow_saved",
      properties: { workflow_id: WORKFLOW, trigger: "twitch.raid", step_types: ["twitch.send_chat"], step_count: 1, finished: true, enabled: false },
    },
  ]);
});

test("switching on counts once, with and without unsaved edits", async () => {
  await save(chat("Hi"), true);
  await manage.setWorkflowEnabled(WORKFLOW, true);
  expect(events.map((e) => e.event)).toEqual(["workflow_saved", "workflow_enabled_toggled", "workflow_enabled_toggled"]);
});

test("a workflow that can't be switched on yet isn't counted as switched on", async () => {
  await save(chat(""), true);
  expect(events.map((e) => e.event)).toEqual(["workflow_saved"]);
  expect(events[0]?.properties).toMatchObject({ finished: false, enabled: false });
});

test("too many steps, or too many switched on, counts as reaching the limit", async () => {
  const three = [1, 2].reduce((def) => insertStep(def, START, "twitch.send_chat", { message: "Hi" }).definition, chat("Hi"));
  await save(three);
  refusal = new realWorkflows.WorkflowOnLimitError();
  await manage.setWorkflowEnabled(WORKFLOW, true);
  await save(chat("Hi"), true);
  expect(events.filter((e) => e.event === "workflow_limit_hit").map((e) => e.properties.limit)).toEqual(["steps", "enabled_workflows", "enabled_workflows"]);
  expect(events.filter((e) => e.event === "workflow_saved")).toHaveLength(1);
});

test("testing, sharing and deleting are counted once they worked", async () => {
  await tryWorkflow(WORKFLOW);
  await replayWorkflowRun(RUN);
  await share();
  await stopSharing(WORKFLOW);
  await manage.deleteWorkflow(WORKFLOW);
  expect(events).toEqual([
    { event: "workflow_tested", properties: { workflow_id: WORKFLOW, source: "try_it" } },
    { event: "workflow_tested", properties: { workflow_id: WORKFLOW, source: "replay" } },
    { event: "workflow_shared", properties: { workflow_id: WORKFLOW } },
    { event: "workflow_unshared", properties: { workflow_id: WORKFLOW } },
    { event: "workflow_deleted", properties: { workflow_id: WORKFLOW } },
  ]);
});

test("what fails is only counted as an error", async () => {
  engineUp = false;
  refusal = new Error("the database is away");
  await tryWorkflow(WORKFLOW);
  await replayWorkflowRun(RUN);
  await share();
  await save(chat("Hi"));
  await manage.setWorkflowEnabled(WORKFLOW, true);
  await manage.deleteWorkflow(WORKFLOW);
  expect(events).toEqual(
    ["refused", "refused", "refused", "unknown", "unknown", "refused"].map((error_code) => ({
      event: "action_failed",
      properties: { area: "workflows", error_code },
    })),
  );
});

test("nothing the streamer typed is in an event", async () => {
  await save(chat(SECRET), true);
  await createWorkflowFromShared(SECRET, "UTC");
  await share();
  await tryWorkflow(WORKFLOW);
  expect(events.length).toBeGreaterThan(3);
  expect(JSON.stringify(events)).not.toContain(SECRET);
});

test("the command that starts a workflow is deleted with it, and other commands stay", async () => {
  commands = [
    { id: "death", workflow_id: WORKFLOW, workflow: { readyMade: null } },
    { id: "hi", workflow_id: null, workflow: null },
  ];
  expect((await manage.deleteWorkflow(WORKFLOW)).success).toBe(true);
  expect(deletedCommands).toEqual(["death"]);
  commands = [];
});
