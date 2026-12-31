import { afterAll, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { CommandSchema, commandToRow, defaultCommand } from "@repo/commands/schema";
import type { ChatCommandRow, ChatCommandValues, CommandWorkflow, SavedChatCommand, WorkflowCommandRow } from "@repo/supabase/queries/commands/chat-commands";
import { NEW_WORKFLOW } from "@/lib/commands/draft";
import * as tracking from "@/lib/tracking/track";

// What the Commands page saves, and what the streamer hears when it can't be.

const ID = "4a1f0c2e-8b7d-4c3a-9e5f-1d2c3b4a5e6f";
const MADE = "9b2f0c2e-8b7d-4c3a-9e5f-1d2c3b4a5e6f";
const OTHER = "7d0f3c55-2a7e-4a55-8f0b-0a4b8f6c1d2e";
/** As the database writes it, to the microsecond. */
const SAVED_AT = "2027-03-01T18:00:00.123456+00:00";
let rows: ChatCommandRow[] = [];
let workflows: WorkflowCommandRow[] = [];
let startable: CommandWorkflow[] = [];
let workflowRows: string[] = [];
let saved: { id: string | null; values: ChatCommandValues; expectedUpdatedAt?: string | null }[] = [];
let answer: SavedChatCommand | Error;
/** The next save says that the name is taken, and the one after that is fine. */
let isTakenOnce = false;
const freed: string[] = [];
const refreshed: string[] = [];

const trackSpy = spyOn(tracking, "track").mockResolvedValue(undefined);
afterAll(() => trackSpy.mockRestore());

const realAuth = await import("@/lib/auth");
let signedIn = true;
mock.module("@/lib/auth", () => ({ ...realAuth, tryAuthContext: async () => (signedIn ? { user: { id: "user-1" }, supabase: {}, broadcasterId: "1" } : null) }));
const realCache = await import("next/cache");
mock.module("next/cache", () => ({ ...realCache, revalidatePath: () => {} }));
mock.module("@/server/commands/notify", () => ({ notifyCommandsChanged: async (userId: string) => void refreshed.push(userId) }));
const realCommands = await import("@repo/supabase/queries/commands/chat-commands");
mock.module("@repo/supabase/queries/commands/chat-commands", () => ({
  ...realCommands,
  listChatCommands: async () => rows,
  listWorkflowCommandRows: async () => workflows,
  listCommandWorkflows: async () => startable,
  saveChatCommand: async (_client: unknown, _user: string, id: string | null, values: ChatCommandValues, expectedUpdatedAt?: string | null) => {
    if (answer instanceof Error) throw answer;
    if (isTakenOnce) return ((isTakenOnce = false), "taken");
    saved.push({ id, values, expectedUpdatedAt });
    return answer;
  },
  deleteChatCommands: async (_client: unknown, _user: string, ids: string[]) => void freed.push(...ids),
  deleteChatCommand: async (_client: unknown, _user: string, id: string) => rows.some((row) => row.id === id),
}));

const realNew = await import("@/lib/workflows/new-workflow");
mock.module("@/lib/workflows/new-workflow", () => ({ ...realNew, makeBlankWorkflow: async (_ctx: unknown, { type }: { type: string }, name: string) => (workflowRows.push(`${name} ${type}`), MADE) }));
const realManage = await import("@repo/supabase/queries/workflows/manage");
mock.module("@repo/supabase/queries/workflows/manage", () => ({ ...realManage, deleteWorkflow: async (_client: unknown, _user: string, id: string) => (id === MADE && workflowRows.pop(), true) }));

const { deleteCommand, saveCommand, switchCommand } = await import("./commands");
const { commandWithNameOf } = await import("@/server/commands/names");
const { makeTemplateCommand } = await import("@/server/commands/save");

const command = (patch: object = {}) => CommandSchema.parse({ names: ["hi"], answer: "Hi", ...patch });
const rowOf = (id: string, patch: object = {}): ChatCommandRow =>
  ({ ...commandToRow(command(patch)), id, user_id: "user-1", created_at: "", updated_at: "", workflow: null }) as ChatCommandRow;
const workflow = (triggerType: string, config: object): WorkflowCommandRow => ({ workflowId: OTHER, name: "Hype", enabled: true, triggerType, config });

beforeEach(() => {
  [rows, workflows, saved, answer, signedIn] = [[], [], [], { id: ID, updatedAt: SAVED_AT }, true];
  [startable, workflowRows] = [[], []];
  refreshed.length = 0;
  freed.length = 0;
  isTakenOnce = false;
});

describe("saving", () => {
  test("a new command is saved, and Discord hears about it", async () => {
    expect(await saveCommand({ timeZone: "UTC", id: null, command: command() })).toEqual({ success: true, error: null, id: ID, updatedAt: SAVED_AT });
    expect(saved).toMatchObject([{ id: null, values: { names: ["hi"], answer: "Hi" } }]);
    expect(refreshed).toEqual(["user-1"]);
  });

  test("what doesn't fit is refused before anything is saved", async () => {
    expect((await saveCommand({ timeZone: "UTC", id: null, command: { names: ["hi"], answer: "/ban someone" } })).error).toBe("An answer can't start with / or a dot.");
    expect((await saveCommand({ timeZone: "UTC", id: "not-an-id", command: command() })).success).toBe(false);
    signedIn = false;
    expect((await saveCommand({ timeZone: "UTC", id: null, command: command() })).error).toContain("sign in again");
    expect(saved).toEqual([]);
  });

  test("a taken name says which one", async () => {
    answer = "taken";
    rows = [rowOf(OTHER, { names: ["socials", "links"], enabled: false })];
    expect((await saveCommand({ timeZone: "UTC", id: ID, command: command({ names: ["hi", "links"] }) })).error).toBe("You already have !links. Pick another name, or change that one.");
  });

  test("a name is free when the workflow it belonged to starts with something else now", async () => {
    const kept = (triggerType: string) => ({ ...rowOf(OTHER, { names: ["hi"], answer: null, startsWorkflow: true, workflowId: MADE }), workflow: { name: "Hype", enabled: true, triggerType, readyMade: null, answers: false } });
    isTakenOnce = true;
    rows = [kept("twitch.raid")];
    expect((await saveCommand({ timeZone: "UTC", id: null, command: command() })).success).toBe(true);
    expect(freed).toEqual([OTHER]);

    freed.length = 0;
    isTakenOnce = true;
    rows = [kept("command.used")];
    expect((await saveCommand({ timeZone: "UTC", id: null, command: command() })).error).toStartWith("You already have !hi.");
    expect(freed).toEqual([]);
  });

  test("one that was changed in another tab stays as it is there, and says so", async () => {
    answer = "changed";
    const old = { timeZone: "UTC", id: ID, command: command(), expectedUpdatedAt: SAVED_AT };
    expect((await saveCommand(old)).error).toBe("This command was changed in another tab. Refresh the page to see it.");
    expect(saved).toMatchObject([{ id: ID, expectedUpdatedAt: SAVED_AT }]);
    expect(refreshed).toEqual([]);
  });

  test("a full list and a deleted command say so", async () => {
    answer = Object.assign(new Error("limit reached"), { code: "23514" });
    expect((await saveCommand({ timeZone: "UTC", id: null, command: command() })).error).toContain("You have 100 commands");
    answer = "gone";
    expect((await saveCommand({ timeZone: "UTC", id: ID, command: command() })).error).toContain("doesn't exist any more");
  });
});

describe("a command that starts a workflow", () => {
  const starts = (workflowId: string, patch: object = {}) => command({ answer: null, startsWorkflow: true, workflowId, ...patch });

  test("only one of theirs that a command can start", async () => {
    expect((await saveCommand({ timeZone: "UTC", id: null, command: starts(OTHER) })).error).toContain("Pick another one");
    expect(saved).toEqual([]);
    startable = [{ id: OTHER, name: "Hype", enabled: false, answers: false }];
    expect(await saveCommand({ timeZone: "UTC", id: null, command: starts(OTHER) })).toEqual({ success: true, error: null, id: ID, updatedAt: SAVED_AT });
    expect(saved).toMatchObject([{ values: { answer: null, starts_workflow: true, workflow_id: OTHER } }]);
  });

  test("a new one is made with it, named after it, and goes again when the command can't be saved", async () => {
    expect(await saveCommand({ timeZone: "UTC", id: null, command: starts(NEW_WORKFLOW) })).toEqual({ success: true, error: null, madeWorkflowId: MADE });
    expect(saved).toMatchObject([{ values: { workflow_id: MADE } }]);
    expect(workflowRows).toEqual(["!hi command.used"]);
    answer = "taken";
    expect((await saveCommand({ timeZone: "UTC", id: null, command: starts(NEW_WORKFLOW) })).success).toBe(false);
    expect(workflowRows).toHaveLength(1);
  });

  test("one whose workflow was deleted can't go on", async () => {
    rows = [{ ...rowOf(ID, { answer: null, startsWorkflow: true, workflowId: OTHER }), workflow_id: null }];
    expect((await switchCommand({ id: ID, enabled: true })).error).toContain("with the workflow it starts");
    expect(saved).toEqual([]);
  });
});

describe("a name that starts a workflow", () => {
  test("can't start a command on the same platform as well", async () => {
    workflows = [workflow("twitch.chat_message", { command: "!hi" })];
    expect((await saveCommand({ timeZone: "UTC", id: null, command: command() })).error).toContain('already starts your workflow "Hype"');
    expect((await saveCommand({ timeZone: "UTC", id: null, command: command({ names: ["yo", "hi"] }) })).success).toBe(false);
    expect((await saveCommand({ timeZone: "UTC", id: null, command: command({ onTwitch: false }) })).success).toBe(true);
    expect((await saveCommand({ timeZone: "UTC", id: null, command: command({ enabled: false }) })).success).toBe(true);
  });

  test("in Discord only the / is taken", async () => {
    workflows = [workflow("discord.command_used", { commandName: "hi" })];
    expect((await saveCommand({ timeZone: "UTC", id: null, command: command() })).success).toBe(false);
    expect((await saveCommand({ timeZone: "UTC", id: null, command: command({ names: ["yo", "hi"] }) })).success).toBe(true);
  });

  test("and the other way around: the workflow can't go on", async () => {
    rows = [rowOf(ID, { names: ["hi", "yo"] }), rowOf(OTHER, { names: ["off"], enabled: false })];
    const check = (type: string, config: object) => commandWithNameOf({ user: { id: "user-1" }, supabase: {} } as never, { type, config });
    expect(await check("twitch.chat_message", { command: "!yo" })).toContain("!yo is already on your Commands page");
    expect(await check("discord.command_used", { commandName: "hi" })).toContain("/hi is already on your Commands page");
    expect(await check("discord.command_used", { commandName: "yo" })).toBeNull();
    expect(await check("twitch.chat_message", { command: "!off" })).toBeNull();
    expect(await check("twitch.raid", {})).toBeNull();
  });
});

describe("the switch", () => {
  test("puts on a default command that has nothing saved yet", async () => {
    expect((await switchCommand({ builtin: "lurk", enabled: true })).success).toBe(true);
    expect(saved).toEqual([{ id: null, values: commandToRow({ ...defaultCommand("lurk"), enabled: true }) }]);
  });

  test("one without a text asks for it", async () => {
    expect((await switchCommand({ builtin: "socials", enabled: true })).error).toBe("Type what the bot says.");
  });

  test("only changes whether it is on, and checks the name again", async () => {
    rows = [rowOf(ID, { enabled: false })];
    expect((await switchCommand({ id: ID, enabled: true })).success).toBe(true);
    expect(saved).toMatchObject([{ id: ID, values: { enabled: true, answer: "Hi" } }]);
    workflows = [workflow("twitch.chat_message", { command: "!hi" })];
    expect((await switchCommand({ id: ID, enabled: true })).success).toBe(false);
    expect((await switchCommand({ id: ID, enabled: false })).success).toBe(true);
    expect((await switchCommand({ id: OTHER, enabled: false })).error).toContain("doesn't exist any more");
  });
});

test("deleting one that is gone says so", async () => {
  rows = [rowOf(ID)];
  expect((await deleteCommand(ID)).success).toBe(true);
  expect((await deleteCommand(OTHER)).success).toBe(false);
});

describe("the command of a template", () => {
  const ctx = { user: { id: "user-1" }, supabase: {} } as Parameters<typeof makeTemplateCommand>[0];
  const death = { name: "death", who: "moderator", cooldown: { globalSeconds: 0, userSeconds: 60 } } as const;

  test("starts the new workflow from Twitch chat, for who it is meant for", async () => {
    expect(await makeTemplateCommand(ctx, OTHER, death)).toBeNull();
    const values = { names: ["death"], enabled: true, answer: null, workflow_id: OTHER, on_twitch: true, on_discord: false, twitch_who: { roles: ["moderator"] }, cooldown: death.cooldown };
    expect(saved).toMatchObject([{ id: null, values }]);
  });

  test("takes the command a deleted workflow left behind, as they had set it", async () => {
    rows = [rowOf(ID, { names: ["rip", "death"], answer: null, startsWorkflow: true, enabled: false })];
    expect(await makeTemplateCommand(ctx, OTHER, death)).toBeNull();
    expect(saved).toMatchObject([{ id: ID, values: { names: ["rip", "death"], answer: null, workflow_id: OTHER, enabled: true, on_discord: true } }]);
  });

  test("a taken name gives the reason, so the workflow can still be opened", async () => {
    answer = "taken";
    expect(await makeTemplateCommand(ctx, OTHER, death)).toContain("You already have !death");
  });
});
