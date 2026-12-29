import { afterAll, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { definitionWithTrigger, insertStep } from "@repo/workflows/definition/edit";
import { commandToRow, CommandSchema } from "@repo/commands/schema";
import * as tracking from "@/lib/tracking/track";

// What a save sends to the database: whether it touches On/Off, which version
// it was made on and which overlay items it uses, and what the builder hears
// when the database says no.

const WORKFLOW = "4a1f0c2e-8b7d-4c3a-9e5f-1d2c3b4a5e6f";
const PLAYER = "7d0f3c55-2a7e-4a55-8f0b-0a4b8f6c1d2e";
type Sent = { enabled: boolean | null; expectedVersion: number | null; overlayItemIds: string[] };
let sent: Sent[] = [];
let refusal: Error | null = null;
let becameOwn = false;
/** The streamer's Commands page. */
let commands: unknown[] = [];

const trackSpy = spyOn(tracking, "track").mockResolvedValue(undefined);
afterAll(() => trackSpy.mockRestore());

// Spread the real exports: bun shares module mocks across test files.
const realAuth = await import("@/lib/auth");
mock.module("@/lib/auth", () => ({ ...realAuth, tryAuthContext: async () => ({ user: { id: "user-1" }, supabase: {}, broadcasterId: "1" }) }));
const realCache = await import("next/cache");
mock.module("next/cache", () => ({ ...realCache, revalidatePath: () => {} }));
const realCommands = await import("@repo/supabase/queries/commands/chat-commands");
mock.module("@repo/supabase/queries/commands/chat-commands", () => ({ ...realCommands, listChatCommands: async () => commands }));
const realWorkflows = await import("@repo/supabase/queries/workflows/workflows");
mock.module("@repo/supabase/queries/workflows/workflows", () => ({
  ...realWorkflows,
  saveWorkflowVersion: async (_client: unknown, input: Sent) => {
    if (refusal) throw refusal;
    sent.push(input);
    return { workflowId: WORKFLOW, version: 4, enabled: input.enabled ?? true, becameOwn };
  },
}));
const realUser = await import("@repo/supabase/queries/users/user");
mock.module("@repo/supabase/queries/users/user", () => ({ ...realUser, getTwitchLinkByUserId: async () => ({ twitch_scopes: null }) }));
const realLimits = await import("@/lib/workflows/limits");
mock.module("@/lib/workflows/limits", () => ({
  ...realLimits, loadStepProducts: async () => [],
  loadWorkflowLimits: async () => ({ max_workflows: 3, max_steps_per_workflow: 20, allowed_step_types: null }),
}));
const realWs = await import("@repo/ws-client");
mock.module("@repo/ws-client", () => ({ ...realWs, broadcastToUser: async () => ({ ok: true }) }));

const { saveWorkflow } = await import("./save");

const START = { from: "trigger", kind: "next" } as const;
const chat = (message: string) => insertStep(definitionWithTrigger("twitch.raid"), START, "twitch.send_chat", { message }).definition;
const save = (definition: unknown, enabled: boolean | null = null, expectedVersion: number | null = 3) =>
  saveWorkflow({ workflowId: WORKFLOW, name: "Raid", definition, enabled, expectedVersion });

beforeEach(() => {
  sent = [];
  refusal = null;
  becameOwn = false;
  commands = [];
});

test("a plain save leaves On/Off alone and says which version it was made on", async () => {
  const { data } = await save(chat("Hi"));
  expect(sent[0]).toMatchObject({ enabled: null, expectedVersion: 3 });
  expect(data).toMatchObject({ version: 4, enabled: true });
});

test("a workflow with an unfinished step is saved switched off, whatever was asked", async () => {
  await save(chat(""));
  await save(chat(""), true);
  expect(sent.map((s) => s.enabled)).toEqual([false, false]);
});

test("the overlay items its steps use go along with the save", async () => {
  await save(insertStep(definitionWithTrigger("twitch.raid"), START, "overlay.show_message", { overlayItemId: PLAYER, text: "Hi" }).definition);
  expect(sent[0]?.overlayItemIds).toEqual([PLAYER]);
});

test("a workflow another tab saved comes back as changed elsewhere", async () => {
  refusal = new realWorkflows.WorkflowChangedError();
  expect(await save(chat("Hi"))).toMatchObject({ data: null, changedElsewhere: true });
});

test("one more than the plan allows says what to do", async () => {
  refusal = new realWorkflows.WorkflowOnLimitError();
  expect(await save(chat("Hi"), true)).toEqual({ data: null, error: "Your plan allows 3 workflows at a time. Switch another one off first." });
});

test("a chat command that is on the Commands page already can't start a workflow as well", async () => {
  commands = [{ ...commandToRow(CommandSchema.parse({ names: ["hype"], answer: "Hype!" })), id: "command-1" }];
  const hype = insertStep(definitionWithTrigger("twitch.chat_message", { command: "!hype" }), START, "twitch.send_chat", { message: "Hi" }).definition;
  expect((await save(hype, true)).data).toMatchObject({ enabled: false, blocked: "!hype is already on your Commands page. Change it there, or pick another name." });
  expect(sent[0]?.enabled).toBe(false);
});

test("a ready-made one with more in it says that it counts now, or that there is no place left", async () => {
  expect((await save(chat("Hi"))).data?.becameOwn).toBeNull();
  becameOwn = true;
  expect((await save(chat("Hi"))).data?.becameOwn).toBe("This is your own workflow now. It counts as one of your 3.");
  refusal = new realWorkflows.WorkflowCountLimitError();
  const { data, error } = await save(chat("Hi"));
  expect(data).toBeNull();
  expect(error).toContain("You already have 3 of 3");
});
