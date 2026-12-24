import { beforeEach, describe, expect, test } from "bun:test";
import { ChannelType, OverwriteType, PermissionFlagsBits as Bit, PermissionsBitField, type Guild } from "discord.js";
import type { VoiceHub } from "@repo/supabase/queries/discord/voice";
import * as bot from "@/test/fake-bot";

const client = await bot.startBot();
const { checkHub, parentFor, findLobby } = await import("./check-hub");
const { holdable } = await import("./held-permissions");

const SERVER = "90000000000000005";
const ids = bot.idsIn(SERVER);
const NEEDED = Bit.ViewChannel | Bit.ManageChannels | Bit.Connect | Bit.MoveMembers;
const EVERYTHING = NEEDED | Bit.ManageRoles | Bit.SendMessages | Bit.EmbedLinks | Bit.ReadMessageHistory | Bit.PinMessages | Bit.CreateInstantInvite;

const hub: VoiceHub = {
  id: "hub",
  guild_id: SERVER,
  lobby_channel_id: ids.lobby,
  category_id: null,
  name_template: "{username}",
  default_user_limit: 0,
  staff_role_ids: null,
  remember_owner_settings: true,
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-01T00:00:00Z",
};

let guild: Guild;

/** What the bot's own role may do. */
const botMay = (permissions: bigint) => bot.gateway("GUILD_ROLE_UPDATE", { guild_id: SERVER, role: bot.rolePayload(ids.botRole, permissions) });

const channelPayload = (id: string, type: ChannelType, patch: Record<string, unknown> = {}) => ({
  id,
  guild_id: SERVER,
  type,
  name: "channel",
  position: 1,
  permission_overwrites: [],
  parent_id: null,
  ...patch,
});
const rule = (id: string, allow: bigint, deny: bigint, type = OverwriteType.Role) => ({ id, type, allow: String(allow), deny: String(deny) });
const categoryRules = (...rules: ReturnType<typeof rule>[]) =>
  bot.gateway("CHANNEL_UPDATE", channelPayload(ids.category, ChannelType.GuildCategory, { permission_overwrites: rules }));
const deleteChannel = (id: string, type: ChannelType) => bot.gateway("CHANNEL_DELETE", channelPayload(id, type));

function addChannels(count: number, patch: Record<string, unknown> = {}) {
  for (let n = 0; n < count; n++) bot.gateway("CHANNEL_CREATE", channelPayload(`${SERVER}${1000 + n}`, ChannelType.GuildText, patch));
}

const codes = (patch: Partial<VoiceHub> = {}) => checkHub(guild, { ...hub, ...patch }).map(({ code }) => code);
const detailOf = (code: string) => checkHub(guild, hub).find((problem) => problem.code === code)?.detail;

beforeEach(() => {
  bot.resetBot();
  bot.inServer(SERVER);
  guild = client.guilds.cache.get(SERVER)!;
  botMay(EVERYTHING);
});

describe("checkHub", () => {
  test("nothing is wrong with a lobby the bot has every permission for", () => {
    expect(codes()).toEqual([]);
    expect(codes({ category_id: ids.category })).toEqual([]);
  });

  test("names what the bot's role lacks", () => {
    botMay(EVERYTHING & ~Bit.MoveMembers & ~Bit.ManageChannels);
    expect(codes()).toEqual(["missing_permission"]);
    expect(detailOf("missing_permission")).toContain("Manage Channels and Move Members");
  });

  test("Administrator is enough for everything", () => {
    botMay(Bit.Administrator);
    categoryRules(rule(SERVER, 0n, Bit.ViewChannel | Bit.Speak));
    expect(codes()).toEqual([]);
  });

  test("a category that keeps the bot out stops the lobby, whatever the bot's role may do", () => {
    categoryRules(rule(SERVER, 0n, Bit.ViewChannel));
    expect(codes()).toEqual(["missing_permission"]);
    expect(detailOf("missing_permission")).toContain("View Channels");
  });

  test("a lobby the bot can't see", () => {
    bot.gateway(
      "CHANNEL_UPDATE",
      channelPayload(ids.lobby, ChannelType.GuildVoice, { parent_id: ids.category, permission_overwrites: [rule(SERVER, 0n, Bit.ViewChannel)] }),
    );
    expect(codes()).toEqual(["missing_permission"]);
    expect(detailOf("missing_permission")).toContain("lobby");
  });

  test("without the permissions for locking and for the buttons a channel can still be made", () => {
    botMay(NEEDED);
    expect(codes()).toEqual(["missing_extras"]);
    expect(detailOf("missing_extras")).toContain("Manage Roles");
  });

  test("a deleted lobby", () => {
    deleteChannel(ids.lobby, ChannelType.GuildVoice);
    expect(codes()).toEqual(["lobby_missing"]);
  });

  test("a deleted category: new channels go where the lobby is", () => {
    expect(codes({ category_id: `${SERVER}99` })).toEqual(["category_missing"]);
    const lobby = findLobby(guild, hub)!;
    expect(parentFor(guild, { category_id: `${SERVER}99` }, lobby)?.id).toBe(ids.category);
  });

  test("the category it was put in is gone, and the lobby has none now", () => {
    deleteChannel(ids.category, ChannelType.GuildCategory);
    bot.gateway("CHANNEL_UPDATE", channelPayload(ids.lobby, ChannelType.GuildVoice));
    expect(codes({ category_id: ids.category })).toEqual(["category_missing"]);
  });

  test("a category is full at 50 channels, not at 49", () => {
    // Four are in it from the start.
    addChannels(45, { parent_id: ids.category });
    expect(codes()).toEqual([]);
    addChannels(46, { parent_id: ids.category });
    expect(codes()).toEqual(["category_full"]);
  });

  test("a server is full at 500 channels, and threads don't count", () => {
    // Five from the start.
    addChannels(494);
    for (let n = 0; n < 10; n++) {
      bot.gateway("THREAD_CREATE", {
        ...channelPayload(`${SERVER}${2000 + n}`, ChannelType.PublicThread, { parent_id: ids.general }),
        thread_metadata: { archived: false, auto_archive_duration: 60, archive_timestamp: "2026-01-01T00:00:00Z", locked: false },
      });
    }
    expect(codes()).toEqual([]);
    addChannels(495);
    expect(codes()).toEqual(["server_full"]);
  });

  test("says which rules of the category can't be copied", () => {
    categoryRules(rule(ids.memberRole, 0n, Bit.Speak | Bit.Stream | Bit.Connect));
    expect(codes()).toEqual(["category_permissions"]);
    expect(detailOf("category_permissions")).toMatch(/Video and Speak|Speak and Video/);
  });
});

test("a rule for every permission there is still fits in the database", () => {
  categoryRules(rule(ids.memberRole, 0n, PermissionsBitField.All & ~Bit.Administrator));
  expect(detailOf("category_permissions")!.length).toBeLessThanOrEqual(500);
  expect(detailOf("category_permissions")).toMatch(/and \d+ more/);
});

describe("holdable", () => {
  const overwrites = [
    { id: ids.memberRole, type: OverwriteType.Role, allow: Bit.Connect | Bit.Speak, deny: Bit.ManageRoles },
    { id: ids.managerRole, type: OverwriteType.Role, allow: 0n, deny: Bit.ViewChannel },
  ];

  test("keeps the rules, without the permissions the bot doesn't have", () => {
    const { overwrites: kept, leftOut } = holdable(overwrites, guild);
    expect(kept).toEqual([
      { id: ids.memberRole, type: OverwriteType.Role, allow: Bit.Connect, deny: 0n },
      { id: ids.managerRole, type: OverwriteType.Role, allow: 0n, deny: Bit.ViewChannel },
    ]);
    // Manage Roles too: the bot has it, but only an administrator may set it on a channel.
    expect(leftOut.sort()).toEqual(["Manage Roles", "Speak"]);
  });

  test("an administrator keeps every rule as it is", () => {
    botMay(Bit.Administrator);
    expect(holdable(overwrites, guild)).toEqual({ overwrites, leftOut: [] });
  });
});
