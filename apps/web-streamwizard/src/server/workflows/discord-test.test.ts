import { beforeEach, expect, mock, test } from "bun:test";
import { getStep } from "@repo/workflows/catalog/registry";
import type { TriggerDef } from "@repo/workflows/catalog/types";
import type { ServerLook } from "./discord-lists";

// Where a Try it of a workflow that starts in Discord happens, and who did it.

const HOME = "100000000000009001";
const SECOND = "100000000000009002";
const ME = "100000000000000001";
const ME_THERE = "100000000000000002";
const CHANNEL = "100000000000000101";
const VOICE = "100000000000000102";
const ROLE = "100000000000000201";

let servers: { guild_id: string; name: string; added_by_discord_user_id: string | null }[] = [];
let looks: Record<string, ServerLook> = {};

const realServers = await import("@repo/supabase/queries/discord/servers/servers");
mock.module("@repo/supabase/queries/discord/servers/servers", () => ({ ...realServers, listActiveServers: async () => servers.map((server) => ({ server })) }));
const realLists = await import("./discord-lists");
mock.module("./discord-lists", () => ({ ...realLists, lookAtServer: async (_user: string, id: string) => looks[id] }));
let held: string[] | null | Error = [];
const realApi = await import("@repo/discord-api");
class FakeApi {
  members = {
    getRoleIds: async () => {
      if (held instanceof Error) throw held;
      return held;
    },
  };
}
mock.module("@repo/discord-api", () => ({ ...realApi, DiscordApi: FakeApi }));
const { discordTestEvent } = await import("./discord-test");

const channel = (id: string, name: string, type = 0) => ({ id, type, name, parent_id: null, position: 0 });
const ready = (channels: ReturnType<typeof channel>[], roles: { id: string; name: string }[] = []): ServerLook => ({
  status: "ready",
  lists: { readAt: 0, channels, roles: roles as never, whyNotGive: () => null },
});

const streamer = { id: "777", login: "streamer", name: "Streamer" };
const event = (type: string, config: Record<string, unknown> = {}, channelId = "") =>
  discordTestEvent("user-1", streamer, getStep(type) as TriggerDef, { config, channelId });

beforeEach(() => {
  servers = [
    { guild_id: HOME, name: "Home", added_by_discord_user_id: ME },
    { guild_id: SECOND, name: "Second", added_by_discord_user_id: ME_THERE },
  ];
  looks = { [HOME]: ready([]), [SECOND]: ready([channel(CHANNEL, "chat"), channel(VOICE, "voice", 2)], [{ id: ROLE, name: "Regulars" }]) };
});

test("the streamer's own account does it, in the server the trigger is set to", async () => {
  const joined = { server: { id: SECOND, name: "Second" }, member: { id: ME_THERE, name: "Streamer" } };
  expect((await event("discord.member_joined", { serverId: SECOND })).data).toMatchObject(joined);
  expect((await event("discord.member_joined", { serverId: "" })).data).toMatchObject({ member: { id: ME } });
  expect((await event("discord.account_linked", { serverId: SECOND })).data).toMatchObject({ ...joined, user: streamer });
});

test("a command happens in the channel they picked, in the server that has it", async () => {
  const { data } = await event("discord.command_used", { commandName: "vote", serverId: "" }, CHANNEL);
  expect(data).toMatchObject({ command: "vote", channel: { id: CHANNEL, name: "chat" }, server: { id: SECOND }, member: { id: ME_THERE } });
});

test("a channel that isn't theirs, isn't in the trigger's server or takes no messages is refused", async () => {
  const refused = "can't find that channel";
  expect(event("discord.command_used", {}, "100000000000000999")).rejects.toThrow(refused);
  expect(event("discord.command_used", { serverId: HOME }, CHANNEL)).rejects.toThrow(refused);
  expect(event("discord.command_used", {}, VOICE)).rejects.toThrow(refused);
});

test("a role trigger is about its own role, by the name it has in Discord", async () => {
  expect((await event("discord.role_gained", { roleId: ROLE })).data).toMatchObject({ role: { id: ROLE, name: "Regulars" }, server: { id: SECOND } });
  expect(event("discord.role_lost", { roleId: "100000000000000299" })).rejects.toThrow("can't find the role");
});

test("a voice trigger is about its own voice channel, by the name it has in Discord", async () => {
  for (const type of ["discord.voice_joined", "discord.voice_left"]) {
    expect((await event(type, { voiceId: VOICE })).data).toMatchObject({ voice: { id: VOICE, name: "voice" }, server: { id: SECOND }, member: { id: ME_THERE } });
    expect(event(type, { voiceId: CHANNEL })).rejects.toThrow("can't find the voice channel");
  }
});

const rolesOf = async (type: string, config: Record<string, unknown>) => {
  const { data } = await discordTestEvent("user-1", streamer, getStep(type) as TriggerDef, { config, channelId: "", needsRoles: true });
  return "member" in data ? data.member?.roles?.map(({ name }) => name) : undefined;
};

test("a workflow that checks roles is tested with the streamer's own", async () => {
  held = [ROLE];
  expect(await rolesOf("discord.member_joined", { serverId: SECOND })).toEqual(["Regulars"]);
  expect(await rolesOf("discord.role_lost", { roleId: ROLE })).toEqual([]);
  held = [];
  expect(await rolesOf("discord.member_joined", { serverId: SECOND })).toEqual([]);
  expect(await rolesOf("discord.role_gained", { roleId: ROLE })).toEqual(["Regulars"]);
});

test("without an answer about their roles there is no test, and never one as if they have none", async () => {
  held = new Error("no answer");
  expect(rolesOf("discord.member_joined", { serverId: SECOND })).rejects.toThrow("Discord didn't answer");
});

test("Discord not answering isn't the same as a channel that's gone", async () => {
  looks[SECOND] = { status: "not_answering" };
  expect(event("discord.command_used", {}, CHANNEL)).rejects.toThrow("Discord didn't answer");
});

test("without a server it says what to do first", async () => {
  servers = [];
  expect(event("discord.member_joined")).rejects.toThrow("Add it on the Discord page first");
  servers = [{ guild_id: HOME, name: "Home", added_by_discord_user_id: ME }];
  expect(event("discord.member_joined", { serverId: SECOND })).rejects.toThrow("isn't on your account any more");
});
