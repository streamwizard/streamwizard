import { afterAll, beforeEach, expect, mock, setSystemTime, test } from "bun:test";
import { DiscordAPIError, type GuildMember, type User } from "discord.js";
import type { VoiceContext, VoiceInteraction } from "./command";
// For the settings the bot reads when it starts.
import "@/test/fake-bot";

const { inviteMember } = await import("./actions");

const START = new Date("2026-12-01T12:00:00.000Z").getTime();
const CHANNEL_NAME = "free nitro at https://example.test";

let run = 0;
const later = (minutes: number) => setSystemTime(new Date(START + run * 86_400_000 + minutes * 60_000));

const dm = mock(async (_message: { content: string }) => {});
const ping = mock(async (_message: { content: string }) => {});

function person(id: string, username: string, displayName = username) {
  const user = { id, username, tag: username, bot: false, send: dm, toString: () => `<@${id}>` };
  const member = { id, user, displayName, roles: { cache: new Map() }, permissions: { has: () => false }, toString: () => `<@${id}>` };
  return { user: user as unknown as User, member: member as unknown as GuildMember };
}

const friend = person("friend", "bea");
const owner = person("owner", "ann", CHANNEL_NAME);

function context(inviter: GuildMember = owner.member, guild = { id: "guild", name: "StreamWizard" }): VoiceContext<VoiceInteraction> {
  const channel = {
    id: "room",
    name: CHANNEL_NAME,
    url: "https://discord.com/channels/1/room",
    guild,
    client: { user: { id: "bot" } },
    members: new Map(),
    send: ping,
  };
  const temp = { channelId: "room", guildId: guild.id, hubId: null, ownerId: inviter.id, locked: false, hidden: false, bannedUserIds: [], createdAt: 0 };
  return { channel, temp, member: inviter, staffRoleIds: [], source: "test" } as unknown as VoiceContext<VoiceInteraction>;
}

const invite = (inviter?: GuildMember) => inviteMember(context(inviter), friend.user, friend.member);

beforeEach(() => {
  run += 1;
  later(0);
  dm.mockReset().mockResolvedValue(undefined);
  ping.mockReset().mockResolvedValue(undefined);
});
afterAll(() => {
  setSystemTime();
});

test("the DM says who invited them and where, without the channel's or the inviter's chosen name", async () => {
  expect(await invite()).toContain("I sent them a DM");
  const text = dm.mock.calls[0]![0].content;
  expect(text).toContain("<@owner> (ann) invited you");
  expect(text).toContain("https://discord.com/channels/1/room");
  expect(text).not.toContain("example.test");
});

test("inviting the same member twice sends one message, until ten minutes have passed", async () => {
  await invite();
  later(9);
  expect(await invite()).toContain("didn't send another message");
  expect(dm).toHaveBeenCalledTimes(1);
  expect(ping).not.toHaveBeenCalled();

  later(11);
  expect(await invite()).toContain("I sent them a DM");
  expect(dm).toHaveBeenCalledTimes(2);
});

test("an invite in one server doesn't hold up one in another", async () => {
  await invite();
  await inviteMember(context(owner.member, { id: "elsewhere", name: "Elsewhere" }), friend.user, friend.member);
  expect(dm.mock.calls.map(([{ content }]) => content.includes("Elsewhere"))).toEqual([false, true]);
});

test("a server's name is only a name in the DM", async () => {
  await inviteMember(context(owner.member, { id: "named", name: "https://example.test/x or discord.gg/abc" }), friend.user, friend.member);
  const text = dm.mock.calls[0]![0].content;
  expect(text).not.toContain("https://example.test");
  expect(text).not.toContain("discord.gg/abc");
  expect(text).toContain("https://discord.com/channels/1/room");
});

test("the wait covers the ping for closed DMs, and someone else can still invite them", async () => {
  dm.mockRejectedValue(new DiscordAPIError({ code: 50007, message: "Cannot send messages to this user" }, 50007, 403, "POST", "", {}));
  expect(await invite()).toContain("I pinged them");
  await invite();
  expect(ping).toHaveBeenCalledTimes(1);

  await invite(person("cas", "cas").member);
  expect(ping).toHaveBeenCalledTimes(2);
});

test("when no message went out at all, inviting again tries again", async () => {
  dm.mockRejectedValue(new DiscordAPIError({ code: 50007, message: "Cannot send messages to this user" }, 50007, 403, "POST", "", {}));
  ping.mockRejectedValueOnce(new Error("no answer"));
  await expect(invite()).rejects.toThrow("no answer");
  expect(await invite()).toContain("I pinged them");
});
