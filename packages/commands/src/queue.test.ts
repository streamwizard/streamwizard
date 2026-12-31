import { beforeEach, expect, mock, test } from "bun:test";
import { QUEUE_DEFAULTS } from "@repo/schemas/viewer-queue";

let rows: { names: string[]; builtin: string | null }[] = [];
let workflows: { triggerType: string; config: unknown }[] = [];
let saved: Record<string, unknown>[] = [];
let isOpen = false;

const commands = await import("@repo/supabase/queries/commands/chat-commands");
mock.module("@repo/supabase/queries/commands/chat-commands", () => ({
  ...commands,
  listChatCommands: async () => rows,
  listWorkflowCommandRows: async () => workflows,
  saveChatCommand: async (_client: unknown, _user: string, id: string | null, values: Record<string, unknown>) => (saved.push({ id, ...values }), { id: "new" }),
}));
const queue = await import("@repo/supabase/queries/commands/viewer-queue");
mock.module("@repo/supabase/queries/commands/viewer-queue", () => ({ ...queue, setQueueOpen: async () => !isOpen }));

const { openViewerQueue, QueueSettingsSchema } = await import("./queue");
let told = 0;
const open = () => openViewerQueue({} as never, "user", () => told++);

beforeEach(() => {
  [rows, workflows, saved, isOpen, told] = [[], [], [], false, 0];
});

test("the first time, what chat needs to join goes on with it", async () => {
  expect(await open()).toBe(true);
  expect(saved).toMatchObject(["join", "leave", "queue"].map((name) => ({ id: null, names: [name], builtin: name, enabled: true, on_discord: name !== "queue" })));
  expect(told).toBe(1);
  isOpen = true;
  expect(await open()).toBe(false);
});

test("one the streamer has a row for stays as they set it, and a name is never taken from another", async () => {
  rows = [{ names: ["meedoen"], builtin: "join" }, { names: ["queue"], builtin: null }];
  workflows = [{ triggerType: "twitch.chat_message", config: { command: "!leave" } }];
  await open();
  expect([saved, told]).toEqual([[], 0]);
});

test("the start values are fine, and what is wrong is said in words", () => {
  const problem = (change: object) => QueueSettingsSchema.safeParse({ ...QUEUE_DEFAULTS, ...change }).error?.issues[0]?.message;
  expect(problem({})).toBeUndefined();
  expect(problem({ turn_text: "" })).toBeUndefined();
  expect(problem({ players_per_game: 0 })).toBe("Pick a number from 1 to 50.");
  expect(problem({ players_per_game: 2.5 })).toBe("Pick a whole number from 1 to 50.");
  expect(problem({ max_waiting: Number.NaN })).toBe("Pick a number from 1 to 500.");
  expect(problem({ turn_text: "/ban {{ event.names }}" })).toContain("can't start with /");
  expect(problem({ turn_text: "{{ event.uptime }}" })).toContain("doesn't know");
  expect(problem({ turn_text: "{{ event.names | nobody }}" })).toContain("as it's typed");
});
