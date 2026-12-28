import { afterAll, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { CommandSchema, commandToRow, defaultCommand } from "@repo/commands/schema";
import type { ChatCommandRow, ChatCommandValues, WorkflowCommandRow } from "@repo/supabase/queries/commands/chat-commands";
import * as tracking from "@/lib/tracking/track";

// What the Commands page saves, and what the streamer hears when it can't be.

const ID = "4a1f0c2e-8b7d-4c3a-9e5f-1d2c3b4a5e6f";
const OTHER = "7d0f3c55-2a7e-4a55-8f0b-0a4b8f6c1d2e";
let rows: ChatCommandRow[] = [];
let workflows: WorkflowCommandRow[] = [];
let saved: { id: string | null; values: ChatCommandValues }[] = [];
let answer: { id: string } | "taken" | "gone" | Error = { id: ID };
const refreshed: string[] = [];

const trackSpy = spyOn(tracking, "track").mockResolvedValue(undefined);
afterAll(() => trackSpy.mockRestore());

const realAuth = await import("@/lib/auth");
let signedIn = true;
mock.module("@/lib/auth", () => ({ ...realAuth, tryAuthContext: async () => (signedIn ? { user: { id: "user-1" }, supabase: {}, broadcasterId: "1" } : null) }));
const realCache = await import("next/cache");
mock.module("next/cache", () => ({ ...realCache, revalidatePath: () => {} }));
mock.module("@/server/discord/servers/refresh", () => ({ refreshServersOf: (userId: string) => void refreshed.push(userId) }));
const realCommands = await import("@repo/supabase/queries/commands/chat-commands");
mock.module("@repo/supabase/queries/commands/chat-commands", () => ({
  ...realCommands,
  listChatCommands: async () => rows,
  listWorkflowCommandRows: async () => workflows,
  saveChatCommand: async (_client: unknown, _user: string, id: string | null, values: ChatCommandValues) => {
    if (answer instanceof Error) throw answer;
    saved.push({ id, values });
    return answer;
  },
  deleteChatCommand: async (_client: unknown, _user: string, id: string) => rows.some((row) => row.id === id),
}));

const { deleteCommand, saveCommand, switchCommand } = await import("./commands");
const { commandWithNameOf } = await import("@/server/commands/names");

const command = (patch: object = {}) => CommandSchema.parse({ names: ["hi"], answer: "Hi", ...patch });
const rowOf = (id: string, patch: object = {}): ChatCommandRow =>
  ({ ...commandToRow(command(patch)), id, user_id: "user-1", created_at: "", updated_at: "" }) as ChatCommandRow;
const workflow = (triggerType: string, config: object): WorkflowCommandRow => ({ workflowId: OTHER, name: "Hype", triggerType, config });

beforeEach(() => {
  [rows, workflows, saved, answer, signedIn] = [[], [], [], { id: ID }, true];
  refreshed.length = 0;
});

describe("saving", () => {
  test("a new command is saved, and Discord hears about it", async () => {
    expect(await saveCommand({ id: null, command: command() })).toEqual({ success: true, error: null });
    expect(saved).toMatchObject([{ id: null, values: { names: ["hi"], answer: "Hi" } }]);
    expect(refreshed).toEqual(["user-1"]);
  });

  test("what doesn't fit is refused before anything is saved", async () => {
    expect((await saveCommand({ id: null, command: { names: ["hi"], answer: "/ban someone" } })).error).toBe("An answer can't start with / or a dot.");
    expect((await saveCommand({ id: "not-an-id", command: command() })).success).toBe(false);
    signedIn = false;
    expect((await saveCommand({ id: null, command: command() })).error).toContain("sign in again");
    expect(saved).toEqual([]);
  });

  test("a taken name says which one", async () => {
    answer = "taken";
    rows = [rowOf(OTHER, { names: ["socials", "links"], enabled: false })];
    expect((await saveCommand({ id: ID, command: command({ names: ["hi", "links"] }) })).error).toBe("You already have !links. Pick another name, or change that one.");
  });

  test("a full list and a deleted command say so", async () => {
    answer = Object.assign(new Error("limit reached"), { code: "23514" });
    expect((await saveCommand({ id: null, command: command() })).error).toContain("You have 100 commands");
    answer = "gone";
    expect((await saveCommand({ id: ID, command: command() })).error).toContain("doesn't exist any more");
  });
});

describe("a name that starts a workflow", () => {
  test("can't start a command on the same platform as well", async () => {
    workflows = [workflow("twitch.chat_message", { command: "!hi" })];
    expect((await saveCommand({ id: null, command: command() })).error).toContain('already starts your workflow "Hype"');
    expect((await saveCommand({ id: null, command: command({ names: ["yo", "hi"] }) })).success).toBe(false);
    expect((await saveCommand({ id: null, command: command({ onTwitch: false }) })).success).toBe(true);
    expect((await saveCommand({ id: null, command: command({ enabled: false }) })).success).toBe(true);
  });

  test("in Discord only the / is taken", async () => {
    workflows = [workflow("discord.command_used", { commandName: "hi" })];
    expect((await saveCommand({ id: null, command: command() })).success).toBe(false);
    expect((await saveCommand({ id: null, command: command({ names: ["yo", "hi"] }) })).success).toBe(true);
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
    expect((await switchCommand({ builtin: "uptime", enabled: true })).success).toBe(true);
    expect(saved).toEqual([{ id: null, values: commandToRow({ ...defaultCommand("uptime"), enabled: true }) }]);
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
