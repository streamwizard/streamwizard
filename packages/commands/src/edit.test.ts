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

let changed = 0;
let edit: ReturnType<typeof Create>;
beforeEach(async () => {
  rows = [];
  changed = 0;
  const { createEditCommands } = await import("./edit");
  edit = createEditCommands({} as Parameters<typeof createEditCommands>[0], () => void changed++);
});

test("add, edit and remove a text command", async () => {
  expect(await edit("user", "add !Rules Be nice, please")).toBe("Added !rules.");
  expect(rows[0]).toMatchObject({ names: ["rules"], answer: "Be nice, please", builtin: null, twitch_who: { roles: ["everyone"] } });
  expect(await edit("user", "add rules again")).toBe("!rules is already there. Use !cmd edit to change it.");
  expect(await edit("user", "edit !rules Be kind")).toBe("Changed !rules.");
  expect(rows[0]?.answer).toBe("Be kind");
  expect(await edit("user", "remove !rules")).toBe("Removed !rules.");
  expect(rows).toEqual([]);
  expect(changed).toBe(4);
});

test("it leaves the rest alone", async () => {
  rows = [{ id: "d", names: ["uptime"], builtin: "uptime" }, { id: "w", names: ["boom"], builtin: null, starts_workflow: true }] as ChatCommandRow[];
  expect(await edit("user", "edit !boom hi")).toBe("!boom starts a workflow. Change it on the dashboard.");
  expect(await edit("user", "edit !uptime hi")).toContain("default command");
  expect(await edit("user", "remove !uptime")).toContain("default command");
  expect(await edit("user", "edit !nope hi")).toBe("There's no !nope.");
  expect(await edit("user", "add !hype hi")).toBe("A workflow already uses !hype.");
  expect(await edit("user", "add !x /ban you")).toContain("can't start with /");
  expect(await edit("user", "add !x")).toBe("Type what the bot says.");
  expect(await edit("user", "")).toContain("Type it like this");
  expect(await edit("user", "rename !a b")).toContain("Type it like this");
  expect(rows).toHaveLength(2);
});

test("no more than the database allows an account", async () => {
  rows = Array.from({ length: 100 }, (_, n) => ({ id: `${n}`, names: [`n${n}`], builtin: null }) as ChatCommandRow);
  expect(await edit("user", "add !more hi")).toContain("100 commands");
});
