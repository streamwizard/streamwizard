import { beforeEach, expect, mock, test } from "bun:test";
import type { ChatCommandRow, ChatCommandValues } from "@repo/supabase/queries/commands/chat-commands";
import type { createEditCommands as Create } from "./edit";

let rows: ChatCommandRow[] = [];
mock.module("@repo/supabase/queries/commands/chat-commands", () => ({
  listChatCommands: async () => rows,
  listWorkflowCommandRows: async () => [{ workflowId: "w", name: "Hype", triggerType: "twitch.chat_message", config: { command: "!hype" } }],
  saveChatCommand: async (_client: unknown, _user: string, _id: null, values: ChatCommandValues) => {
    if (rows.some(({ names }) => names.some((name) => values.names.includes(name)))) return "taken";
    rows.push({ ...values, id: `id-${rows.length}` } as ChatCommandRow);
    return { id: "new" };
  },
  updateChatCommand: async (_client: unknown, _user: string, id: string, values: object) => (Object.assign(rows.find((row) => row.id === id)!, values), true),
  deleteChatCommand: async (_client: unknown, _user: string, id: string) => void (rows = rows.filter((row) => row.id !== id)),
}));

let commands: ReturnType<typeof Create>;
beforeEach(async () => {
  rows = [];
  const { createEditCommands } = await import("./edit");
  commands = createEditCommands({} as Parameters<typeof createEditCommands>[0]);
});

test("add, edit and remove a text command", async () => {
  expect(await commands.add("user", "!Rules", "Be nice, please")).toEqual({ done: true, result: "Added !rules. Chat sees it within a minute." });
  expect(rows[0]).toMatchObject({ names: ["rules"], answer: "Be nice, please", builtin: null, twitch_who: { roles: ["everyone"] } });
  expect(await commands.add("user", "rules", "again")).toEqual({ done: false, result: "!rules is already there." });
  expect(await commands.edit("user", "!rules", "Be kind")).toMatchObject({ done: true, result: expect.stringContaining("Changed !rules.") });
  expect(rows[0]?.answer).toBe("Be kind");
  expect(await commands.remove("user", "!rules")).toMatchObject({ done: true, result: expect.stringContaining("Removed !rules.") });
  expect(rows).toEqual([]);
});

test("it leaves the rest alone, and says why", async () => {
  rows = [{ id: "d", names: ["socials"], builtin: "socials" }, { id: "w", names: ["boom"], builtin: null, starts_workflow: true }, { id: "t", names: ["hi"], builtin: null }] as ChatCommandRow[];
  const refusals: [ReturnType<typeof commands.add>, string][] = [
    [commands.edit("user", "!boom", "hi"), "!boom starts a workflow. Change it on the dashboard."],
    [commands.remove("user", "!boom"), "!boom starts a workflow. Change it on the dashboard."],
    [commands.edit("user", "!socials", "hi"), "ready-made command"],
    [commands.remove("user", "!socials"), "ready-made command"],
    [commands.edit("user", "!nope", "hi"), "There's no !nope."],
    [commands.add("user", "!hype", "hi"), "A workflow already uses !hype."],
    [commands.add("user", "!x", "/ban you"), "can't start with /"],
    [commands.edit("user", "!hi", "/ban you"), "can't start with /"],
    [commands.add("user", "!x", ""), "Type what the bot says."],
    [commands.add("user", "", ""), "A command is one word"],
    [commands.remove("user", ""), "A command is one word"],
  ];
  for (const [answer, why] of refusals) expect(await answer).toEqual({ done: false, result: expect.stringContaining(why) });
  expect(rows).toHaveLength(3);
});

test("no more than the database allows an account", async () => {
  rows = Array.from({ length: 100 }, (_, n) => ({ id: `${n}`, names: [`n${n}`], builtin: null }) as ChatCommandRow);
  expect(await commands.add("user", "!more", "hi")).toMatchObject({ done: false, result: expect.stringContaining("100 commands") });
});
