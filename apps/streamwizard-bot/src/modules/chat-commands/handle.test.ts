import { beforeEach, expect, mock, test } from "bun:test";
import type { ChannelChatMessageEvent } from "@repo/schemas/eventsub/chat";
import type { ChatCommandRow } from "@repo/supabase/queries/commands/chat-commands";

const BOT = "956066753";
const CHANNEL = "1000";

let rows: Partial<ChatCommandRow>[] = [];
let reads = 0;
let isAway = false;
const reported: string[] = [];
const used: unknown[][] = [];
const started: unknown[] = [];
let engineTakes = true;

mock.module("@repo/supabase", () => ({ supabase: {} }));
mock.module("@repo/supabase/queries/users/broadcaster-user", () => ({ resolveBroadcasterUserId: async (_client: unknown, id: string) => (id === CHANNEL ? "user" : null) }));
const queries = await import("@repo/supabase/queries/commands/chat-commands");
mock.module("@repo/supabase/queries/commands/chat-commands", () => ({
  ...queries,
  listChatCommands: async () => {
    reads++;
    if (isAway) throw new Error("database away");
    return rows;
  },
}));
mock.module("@repo/sentry", () => ({ reportError: (_error: unknown, context: string) => void reported.push(context) }));
mock.module("@repo/twitch-api", () => ({ TwitchApi: class {}, STREAMWIZARD_BOT_USER_ID: BOT }));
mock.module("@/functions/trackChatCommand", () => ({ recordChatCommand: (...args: unknown[]) => void used.push(args) }));
mock.module("@/lib/user-state-service", () => ({
  userStateService: { get: async () => 3 },
  viewerStateService: {},
}));

const counted: Record<string, number>[] = [];
mock.module("@/modules/workflows/live", () => ({
  workflowIntake: {
    handIn: async (userId: string, event: unknown) => (started.push({ userId, event }), engineTakes),
    countTimerChat: async (chats: ReadonlyMap<string, number>) => void counted.push(Object.fromEntries(chats)),
  },
}));

const { handleChatCommand, resetChatCommands } = await import("./handle");
const { createCommandChangesFeed } = await import("./changes-feed");
const { registerTwitchHandlers } = await import("@/handlers/twitch");
const { timerChat } = await import("@/modules/timers/chat-counter");

const row = (patch: Partial<ChatCommandRow>): Partial<ChatCommandRow> => ({
  id: String(patch.names),
  builtin: null,
  answer: "Hi {{ event.name }}",
  description: "",
  enabled: true,
  on_twitch: true,
  on_discord: true,
  twitch_who: {},
  discord_who: {},
  cooldown: { globalSeconds: 0, userSeconds: 0 },
  active_when: "always",
  starts_workflow: false,
  workflow_id: null,
  workflow: null,
  ...patch,
});

let sent: { message: string; replyToMessageId?: string | null }[] = [];
let messages = 0;
const chat = { chat: { sendMessage: async (message: (typeof sent)[number]) => (sent.push(message), { data: [] }) } } as unknown as Parameters<typeof handleChatCommand>[1];
const say = async (text: string, patch: Partial<ChannelChatMessageEvent> = {}, handle = handleChatCommand) => {
  sent = [];
  const message = { broadcaster_user_id: CHANNEL, chatter_user_id: "7", chatter_user_login: "alex", chatter_user_name: "Alex", message_id: `m${++messages}`, message: { text, fragments: [] }, badges: [], ...patch };
  await handle(message as unknown as ChannelChatMessageEvent, chat);
  return sent.map((one) => one.message);
};

beforeEach(() => {
  resetChatCommands();
  rows = [row({ names: ["hi", "hello"] })];
  reads = 0;
  isAway = false;
  engineTakes = true;
  for (const list of [reported, used, started]) list.length = 0;
});

test("answers a command by any of its names, as a reply", async () => {
  expect(await say("!Hello there")).toEqual(["Hi Alex"]);
  expect(sent[0]?.replyToMessageId).toBe(`m${messages}`);
  expect(used).toEqual([[CHANNEL, "custom", "!hello"]]);
});

test("answers a command in a reply and after /me", async () => {
  const reply = { parent_user_name: "StreamWizard" } as ChannelChatMessageEvent["reply"];
  rows = [row({ names: ["hi"] }), row({ names: ["say"], answer: "{{ event.text }}" })];
  expect(await say("@StreamWizard !hi", { reply })).toEqual(["Hi Alex"]);
  expect(await say("\u0001ACTION !hi\u0001")).toEqual(["Hi Alex"]);
  expect(await say("@StreamWizard !say hello there", { reply })).toEqual(["hello there"]);
  // Typed by hand: not a reply.
  expect(await say("@StreamWizard !say hello")).toEqual([]);
});

test("says nothing to what isn't a command here, and reads the list once", async () => {
  expect(await say("!other")).toEqual([]);
  expect(await say("hello !hi")).toEqual([]);
  expect(await say("!hi", { broadcaster_user_id: "2000" })).toEqual([]);
  expect(await say("!nope")).toEqual([]);
  expect(reads).toBe(1);
});

test("never answers itself, or a message from another channel in shared chat", async () => {
  expect(await say("!hi", { chatter_user_id: BOT })).toEqual([]);
  expect(await say("!hi", { source_broadcaster_user_id: "2000" })).toEqual([]);
  expect(await say("!hi", { source_broadcaster_user_id: "2000", chatter_user_id: CHANNEL })).toEqual([]);
  expect(await say("!hi", { source_broadcaster_user_id: CHANNEL })).toEqual(["Hi Alex"]);
});

test("answers somebody from another channel in shared chat when the command allows it", async () => {
  rows = [row({ names: ["hi"], twitch_who: { allowSharedChat: true } })];
  expect(await say("!hi", { source_broadcaster_user_id: "2000" })).toEqual(["Hi Alex"]);
});

test("one that is off, only for Discord, or for somebody else stays quiet", async () => {
  rows = [
    row({ names: ["off"], enabled: false }),
    row({ names: ["discordonly"], on_twitch: false }),
    row({ names: ["mods"], twitch_who: { roles: ["moderator"] } }),
    row({ names: ["broken"], twitch_who: { roles: ["nobody"] } }),
  ];
  for (const name of ["off", "discordonly", "mods", "broken"]) expect(await say(`!${name}`)).toEqual([]);
  expect(await say("!mods", { badges: [{ set_id: "moderator", id: "1", info: "" }] })).toEqual(["Hi Alex"]);
});

test("a message that comes in twice gets one answer", async () => {
  rows = [row({ names: ["death"], answer: "Deaths: {{ state.deaths }}" })];
  expect(await say("!death", { message_id: "same" })).toEqual(["Deaths: 3"]);
  expect(await say("!death", { message_id: "same" })).toEqual([]);
});

test("a command that comes in twice is answered once and counts once for the timers", async () => {
  let handle = handleChatCommand;
  registerTwitchHandlers({
    registerTwitchHandler: (type: string, handler: unknown) => {
      if (type === "channel.chat.message") handle = (message, twitchApi) => (handler as (...args: unknown[]) => Promise<void>)(message, { twitchApi });
    },
  } as unknown as Parameters<typeof registerTwitchHandlers>[0]);
  expect(await say("!hi", { message_id: "same" }, handle)).toEqual(["Hi Alex"]);
  expect(await say("!hi", { message_id: "same" }, handle)).toEqual([]);
  await timerChat.flush();
  expect(counted).toEqual([{ [CHANNEL]: 1 }]);
});

test("a database that is away is reported once, and the next message tries again", async () => {
  isAway = true;
  expect(await say("!hi")).toEqual([]);
  expect(await say("!hi")).toEqual([]);
  expect(reported).toEqual(["chat-commands.run"]);
  isAway = false;
  expect(await say("!hi")).toEqual(["Hi Alex"]);
});

test("one that starts a workflow hands it in once, and says nothing itself", async () => {
  const workflow_id = "00000000-0000-4000-8000-000000000001";
  const hype = { names: ["hype"], answer: null, starts_workflow: true, workflow_id, workflow: { name: "Hype", enabled: true, triggerType: "command.used", readyMade: null, answers: false } };
  rows = [row(hype)];
  expect(await say("!hype let's go", { message_id: "same" })).toEqual([]);
  expect(await say("!hype let's go", { message_id: "same" })).toEqual([]);
  const data = { workflowId: workflow_id, platform: "twitch", command: "hype", text: "let's go", name: "Alex", user: { id: "7", login: "alex", name: "Alex" }, messageId: "same", server: null };
  expect(started).toMatchObject([{ userId: "user", event: { id: "command-same", type: "command.used", provider: "twitch", broadcasterId: CHANNEL, data } }]);
  expect(used).toHaveLength(1);

  resetChatCommands();
  // Nothing started, so it doesn't count as used.
  engineTakes = false;
  expect(await say("!hype")).toEqual([]);
  expect(used).toHaveLength(1);

  resetChatCommands();
  rows = [row({ ...hype, workflow: { ...hype.workflow, enabled: false } })];
  started.length = 0;
  expect(await say("!hype")).toEqual([]);
  expect(started).toEqual([]);
});

test("when the engine can't take it, the next try doesn't wait for the cooldown", async () => {
  const workflow_id = "00000000-0000-4000-8000-000000000001";
  const workflow = { name: "Hype", enabled: true, triggerType: "command.used", readyMade: null, answers: false };
  rows = [row({ names: ["hype"], answer: null, starts_workflow: true, workflow_id, workflow, cooldown: { globalSeconds: 60, userSeconds: 60 } })];
  engineTakes = false;
  await say("!hype");
  engineTakes = true;
  await say("!hype");
  expect(started).toHaveLength(2);
  // This one started it.
  await say("!hype");
  expect(started).toHaveLength(2);
});

test("a change is there at once, for that account only", async () => {
  const sockets: Record<"onopen" | "onmessage", (event: { data: string }) => void>[] = [];
  const urls: string[] = [];
  const feed = createCommandChangesFeed("ws://test", async () => "Bearer x", (url) => {
    urls.push(url);
    const socket = { readyState: 1, close: () => {} } as unknown as (typeof sockets)[number];
    sockets.push(socket);
    return socket as unknown as WebSocket;
  });
  feed.connect();
  await Bun.sleep(0);
  expect(decodeURIComponent(urls[0] ?? "")).toContain("role=consumer&types=commands.changed,workflow.changed");
  const push = (message: object) => sockets[0]?.onmessage({ data: JSON.stringify(message) });

  rows = [row({ names: ["hi"], answer: "Old" })];
  expect(await say("!hi")).toEqual(["Old"]);
  rows = [row({ names: ["hi"], answer: "New" })];
  push({ userId: "somebody-else", type: "commands.changed", payload: {} });
  expect(await say("!hi")).toEqual(["Old"]);
  push({ userId: "user", type: "commands.changed", payload: {} });
  expect(await say("!hi")).toEqual(["New"]);
  // Its workflow went off.
  rows = [];
  push({ userId: "user", type: "workflow.changed", payload: { workflowId: "00000000-0000-4000-8000-000000000001" } });
  expect(await say("!hi")).toEqual([]);
  // Whatever was missed while it was down.
  rows = [row({ names: ["hi"], answer: "Back" })];
  sockets[0]?.onopen({ data: "" });
  expect(await say("!hi")).toEqual(["Back"]);
  feed.disconnect();
});
