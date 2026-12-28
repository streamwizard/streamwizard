import { beforeEach, expect, mock, test } from "bun:test";
import type { ChannelChatMessageEvent } from "@repo/schemas/eventsub/chat";
import type { ChatCommandRow } from "@repo/supabase/queries/commands/chat-commands";

const BOT = "956066753";
const CHANNEL = "1000";

let rows: Partial<ChatCommandRow>[] = [];
let reads = 0;
let isAway = false;
const reported: string[] = [];
const counted: unknown[][] = [];
const used: unknown[][] = [];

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
  userStateService: { get: async () => counted.length, increment: async (...args: unknown[]) => void counted.push(args) },
  viewerStateService: {},
}));

const { handleChatCommand, resetChatCommands } = await import("./handle");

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
  counts: null,
  ...patch,
});

let sent: { message: string; replyToMessageId?: string | null }[] = [];
let messages = 0;
const chat = { chat: { sendMessage: async (message: (typeof sent)[number]) => (sent.push(message), { data: [] }) } } as unknown as Parameters<typeof handleChatCommand>[1];
const say = async (text: string, patch: Partial<ChannelChatMessageEvent> = {}) => {
  sent = [];
  const message = { broadcaster_user_id: CHANNEL, chatter_user_id: "7", chatter_user_login: "alex", chatter_user_name: "Alex", message_id: `m${++messages}`, message: { text, fragments: [] }, badges: [], ...patch };
  await handleChatCommand(message as unknown as ChannelChatMessageEvent, chat);
  return sent.map((one) => one.message);
};

beforeEach(() => {
  resetChatCommands();
  rows = [row({ names: ["hi", "hello"] })];
  reads = 0;
  isAway = false;
  for (const list of [reported, counted, used]) list.length = 0;
});

test("answers a command by any of its names, as a reply", async () => {
  expect(await say("!Hello there")).toEqual(["Hi Alex"]);
  expect(sent[0]?.replyToMessageId).toBe(`m${messages}`);
  expect(used).toEqual([[CHANNEL, "custom", "!hello"]]);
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

test("a message that comes in twice gets one answer and counts once", async () => {
  rows = [row({ names: ["death"], answer: "Deaths: {{ state.deaths }}", counts: { scope: "channel", key: "deaths", by: 1 } })];
  expect(await say("!death", { message_id: "same" })).toEqual(["Deaths: 1"]);
  expect(await say("!death", { message_id: "same" })).toEqual([]);
  expect(counted).toEqual([["user", "deaths", 1, { opId: "command:same" }]]);
});

test("a database that is away is reported once, and the next message tries again", async () => {
  isAway = true;
  expect(await say("!hi")).toEqual([]);
  expect(await say("!hi")).toEqual([]);
  expect(reported).toEqual(["chat-commands.run"]);
  isAway = false;
  expect(await say("!hi")).toEqual(["Hi Alex"]);
});
