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
let told: string[] = [];
beforeEach(async () => {
  rows = [];
  told = [];
  const { createEditCommands } = await import("./edit");
  commands = createEditCommands({} as Parameters<typeof createEditCommands>[0], (userId) => void told.push(userId));
});

test("add, edit and remove a text command", async () => {
  expect(await commands.add("user", "!Rules", "Be nice, please")).toEqual({ outcome: "done", name: "!rules", message: "Added !rules." });
  expect(rows[0]).toMatchObject({ names: ["rules"], answer: "Be nice, please", builtin: null, twitch_who: { roles: ["everyone"] } });
  expect(await commands.add("user", "rules", "again")).toMatchObject({ outcome: "taken", name: "!rules" });
  expect(await commands.edit("user", "!rules", "Be kind")).toEqual({ outcome: "done", name: "!rules", message: "Changed !rules." });
  expect(rows[0]?.answer).toBe("Be kind");
  expect(await commands.remove("user", "!rules")).toEqual({ outcome: "done", name: "!rules", message: "Removed !rules." });
  expect(rows).toEqual([]);
  // Once for each change, not for the one that was there already.
  expect(told).toEqual(["user", "user", "user"]);
});

test("it leaves the rest alone, and says why", async () => {
  rows = [{ id: "d", names: ["socials"], builtin: "socials" }, { id: "w", names: ["boom"], builtin: null, starts_workflow: true }, { id: "t", names: ["hi"], builtin: null }] as ChatCommandRow[];
  const cases: [ReturnType<typeof commands.add>, string, string][] = [
    [commands.edit("user", "!boom", "hi"), "refused", "!boom starts a workflow."],
    [commands.remove("user", "!boom"), "refused", "!boom starts a workflow."],
    [commands.edit("user", "!socials", "hi"), "refused", "ready-made command"],
    [commands.remove("user", "!socials"), "refused", "ready-made command"],
    [commands.edit("user", "!nope", "hi"), "missing", "There's no !nope."],
    [commands.remove("user", "no-name"), "missing", "There's no command with that name."],
    [commands.add("user", "!hype", "hi"), "taken", "A workflow already uses !hype."],
    [commands.add("user", "!x", "/ban you"), "refused", "can't start with /"],
    [commands.edit("user", "!hi", "/ban you"), "refused", "can't start with /"],
    [commands.edit("user", "!hi", "Hi {{ event.name | friend }}"), "refused", "as it's typed"],
    [commands.add("user", "!x", ""), "refused", "Type what the bot says."],
    [commands.add("user", "no-name", "hi"), "refused", "A command is one word"],
  ];
  for (const [result, outcome, why] of cases) expect(await result).toMatchObject({ outcome, message: expect.stringContaining(why) });
  expect(rows).toHaveLength(3);
  expect(told).toEqual([]);
});

test("no more than the database allows an account", async () => {
  rows = Array.from({ length: 100 }, (_, n) => ({ id: `${n}`, names: [`n${n}`], builtin: null }) as ChatCommandRow);
  expect(await commands.add("user", "!more", "hi")).toMatchObject({ outcome: "refused", message: expect.stringContaining("100 commands") });
});
