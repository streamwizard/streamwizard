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
  updateChatCommand: async (_client: unknown, _user: string, id: string, values: object) => void Object.assign(rows.find((row) => row.id === id)!, values),
  deleteChatCommand: async (_client: unknown, _user: string, id: string) => void (rows = rows.filter((row) => row.id !== id)),
}));

let edit: ReturnType<typeof Create>;
beforeEach(async () => {
  rows = [];
  const { createEditCommands } = await import("./edit");
  edit = createEditCommands({} as Parameters<typeof createEditCommands>[0]);
});

test("add, edit and remove a text command", async () => {
  expect(await edit("user", "add !Rules Be nice, please")).toEqual({ done: true, result: "Added !rules. Chat sees it within a minute." });
  expect(rows[0]).toMatchObject({ names: ["rules"], answer: "Be nice, please", builtin: null, twitch_who: { roles: ["everyone"] } });
  expect(await edit("user", "add rules again")).toEqual({ done: false, result: "!rules is already there. Use edit to change it." });
  expect(await edit("user", "edit !rules Be kind")).toMatchObject({ done: true, result: expect.stringContaining("Changed !rules.") });
  expect(rows[0]?.answer).toBe("Be kind");
  expect(await edit("user", "remove !rules")).toMatchObject({ done: true, result: expect.stringContaining("Removed !rules.") });
  expect(rows).toEqual([]);
});

test("it leaves the rest alone", async () => {
  rows = [{ id: "d", names: ["socials"], builtin: "socials" }, { id: "w", names: ["boom"], builtin: null, starts_workflow: true }] as ChatCommandRow[];
  const refusals: [string, string][] = [
    ["edit !boom hi", "!boom starts a workflow. Change it on the dashboard."],
    ["remove !boom", "!boom starts a workflow. Change it on the dashboard."],
    ["edit !socials hi", "ready-made command"],
    ["remove !socials", "ready-made command"],
    ["edit !nope hi", "There's no !nope."],
    ["add !hype hi", "A workflow already uses !hype."],
    ["add !x /ban you", "can't start with /"],
    ["add !x", "Type what the bot says."],
    ["", "Type add !name"],
    ["rename !a b", "Type add !name"],
  ];
  for (const [typed, why] of refusals) expect(await edit("user", typed)).toEqual({ done: false, result: expect.stringContaining(why) });
  expect(rows).toHaveLength(2);
});

test("no more than the database allows an account", async () => {
  rows = Array.from({ length: 100 }, (_, n) => ({ id: `${n}`, names: [`n${n}`], builtin: null }) as ChatCommandRow);
  expect(await edit("user", "add !more hi")).toMatchObject({ done: false, result: expect.stringContaining("100 commands") });
});
