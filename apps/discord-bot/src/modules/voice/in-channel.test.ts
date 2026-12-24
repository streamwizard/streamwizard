import { beforeEach, describe, expect, setSystemTime, spyOn, test } from "bun:test";
import { PermissionFlagsBits as Bit } from "discord.js";
import * as bot from "@/test/fake-bot";
import { rowsOf } from "@/test/fake-database";
import { CREATE_GRACE_MS } from "@/lib/voice/rules";
import { BOT_MAY, botMay, channels, goTo, placeOf, refusal, refuse, resetVoice, setUpServer, useVoiceCommand, type FakeChannel } from "./fake-voice";

// A temporary channel in a streamer's server, from the inside: every command,
// with what Discord and the database hold after it.

await bot.startBot();
const { dropServerCaches } = await import("@/modules/servers/sync-server");
const { inviteTracker } = await import("@/modules/invites/live-tracker");
const { idsIn, MEMBER_ID, OTHER_ID, reported } = bot;

let count = 0;
let server = "";
let room = "";

const channel = (): FakeChannel => channels.get(room)!;
const row = () => rowsOf("discord_voice_channels").find(({ channel_id }) => channel_id === room)!;
const by = (userId: string) => (name: string, options?: Parameters<typeof useVoiceCommand>[3]) => useVoiceCommand(room, userId, name, options);
const owner = by(MEMBER_ID);
const other = by(OTHER_ID);
/** What a member or role may and may not do in the channel by its own rule. */
const rule = (id: string) => {
  const found = channel().permission_overwrites.find((overwrite) => overwrite.id === id);
  return { allow: BigInt(found?.allow ?? 0), deny: BigInt(found?.deny ?? 0) };
};
const settingsOf = (table: string) => rowsOf(table).find(({ guild_id }) => guild_id === server)!;

beforeEach(async () => {
  resetVoice();
  server = `9300000000000${String(++count).padStart(4, "0")}`;
  setUpServer(server);
  await goTo(server, MEMBER_ID, idsIn(server).lobby);
  room = placeOf(MEMBER_ID)!;
  await goTo(server, OTHER_ID, room);
});

describe("the owner's commands", () => {
  test("lock, unlock, hide and reveal", async () => {
    await owner("voice-lock");
    expect(rule(server).deny).toBe(Bit.Connect);
    // Who is in there can come back.
    expect(rule(OTHER_ID).allow & Bit.Connect).toBe(Bit.Connect);
    expect(row()).toMatchObject({ locked: true, hidden: false });
    await owner("voice-hide");
    expect(rule(server).deny).toBe(Bit.Connect | Bit.ViewChannel);
    await owner("voice-unlock");
    await owner("voice-reveal");
    expect(rule(server).deny).toBe(0n);
    expect(row()).toMatchObject({ locked: false, hidden: false });
  });

  test("limit and reset", async () => {
    await owner("voice-limit", { user_limit: 5 });
    expect(channel().user_limit).toBe(5);
    await owner("voice-reset");
    expect(channel().user_limit).toBe(0);
  });

  test("rename, and the third one in ten minutes gets an answer instead of waiting", async () => {
    await owner("voice-rename", { name: "one" });
    await owner("voice-rename", { name: "two" });
    expect(channel().name).toBe("two");
    expect(await owner("voice-rename", { name: "three" })).toContain("Discord allows 2 renames");
    expect(channel().name).toBe("two");
  });

  test("kick, ban and unban", async () => {
    await owner("voice-kick", { about: OTHER_ID });
    expect(placeOf(OTHER_ID)).toBeNull();
    await owner("voice-ban", { about: OTHER_ID });
    expect(rule(OTHER_ID).deny).toBe(Bit.Connect | Bit.ViewChannel);
    expect(row().banned_user_ids).toEqual([OTHER_ID]);
    await owner("voice-unban", { about: OTHER_ID });
    expect(row().banned_user_ids).toEqual([]);
  });

  test("transfer: the other one owns it, and the commands listen to them", async () => {
    expect(await owner("voice-transfer", { about: OTHER_ID })).toContain("owns this channel now");
    expect(row().owner_discord_user_id).toBe(OTHER_ID);
    expect(rule(OTHER_ID).allow & Bit.ManageChannels).toBe(Bit.ManageChannels);
    expect(rule(MEMBER_ID).allow & Bit.ManageChannels).toBe(0n);
    expect(await owner("voice-lock")).toContain("Only the channel owner can do that");
    await other("voice-lock");
    expect(row().locked).toBe(true);
  });

  test("a transfer Discord doesn't take leaves the owner as it was", async () => {
    botMay(server, BOT_MAY & ~Bit.ManageRoles, { untold: true });
    expect(await owner("voice-transfer", { about: OTHER_ID })).toContain("I'm missing a permission");
    expect(row().owner_discord_user_id).toBe(MEMBER_ID);
    expect(await owner("voice-owner")).toContain("You own this channel");
    expect(reported).toEqual([]);
  });

  test("somebody else can only claim it once the owner has left", async () => {
    expect(await other("voice-claim")).toContain("is still here");
    await goTo(server, MEMBER_ID, null);
    expect(await other("voice-claim")).toContain("Claimed");
    expect(row().owner_discord_user_id).toBe(OTHER_ID);
  });
});

describe("invite links", () => {
  const link = async () => {
    botMay(server, BOT_MAY);
    bot.servers.get(server)!.roles.set(server, Bit.ViewChannel | Bit.CreateInstantInvite);
    bot.gateway("GUILD_ROLE_UPDATE", { guild_id: server, role: bot.rolePayload(server, Bit.ViewChannel | Bit.CreateInstantInvite) });
    return owner("voice-invite");
  };

  test("are marked as made for voice while the invite tracker is on", async () => {
    const told = spyOn(inviteTracker, "voiceLinkMade");
    expect(await link()).toContain("One-time link");
    // Not only the database: the tracker has to know it when the next person joins.
    expect(told).toHaveBeenCalledWith(server, expect.objectContaining({ channelId: room, maxUses: 1 }));
    told.mockRestore();
    expect(settingsOf("discord_invite_links")).toMatchObject({ source: "voice", channel_id: room, max_uses: 1, expires_at: "2026-12-01T13:00:00.000Z" });
  });

  test("aren't saved while it is off", async () => {
    settingsOf("discord_server_settings").invites_enabled = false;
    dropServerCaches(server);
    expect(await link()).toContain("One-time link");
    expect(rowsOf("discord_invite_links")).toEqual([]);
  });
});

describe("rename blocks", () => {
  test("count for this server", async () => {
    // Voice staff by the role that is set for the lobby.
    const { managerRole } = idsIn(server);
    settingsOf("discord_voice_hubs").staff_role_ids = [managerRole];
    bot.servers.get(server)!.members.set(OTHER_ID, [managerRole]);
    dropServerCaches(server);
    await other("voice-rename-block", { about: MEMBER_ID });
    expect(rowsOf("discord_voice_rename_blocks")).toMatchObject([{ guild_id: server, discord_user_id: MEMBER_ID }]);
    expect(rule(MEMBER_ID).allow & Bit.ManageChannels).toBe(0n);
    await owner("voice-rename", { name: "mine" });
    expect(channel().name).not.toBe("mine");
  });
});

describe("after the switch went off", () => {
  beforeEach(() => {
    settingsOf("discord_server_settings").voice_enabled = false;
    dropServerCaches(server);
  });

  test("the owner still runs the channel that is open", async () => {
    await owner("voice-lock");
    expect(row().locked).toBe(true);
  });

  test("staff clean up, and hear it when the bot may not", async () => {
    await goTo(server, MEMBER_ID, null);
    refuse.with = (method) => (method === "DELETE" ? refusal(403, 50013) : null);
    await goTo(server, OTHER_ID, null);
    expect(channels.has(room)).toBe(true);
    // Theirs to fix, not an error of ours.
    expect(reported).toEqual([]);

    setSystemTime(Date.now() + CREATE_GRACE_MS + 1);
    const clean = () => other("voice-clean", { permissions: Bit.ManageChannels });
    expect(await clean()).toContain("Give my role Manage Channels");
    refuse.with = null;
    expect(await clean()).toContain("deleted 1 empty channel");
    setSystemTime();
    expect(channels.has(room)).toBe(false);
  });
});
