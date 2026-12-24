import { beforeEach, describe, expect, mock, test } from "bun:test";
import {
  ChannelType,
  Collection,
  PermissionFlagsBits,
  type ChatInputCommandInteraction,
  type Guild,
  type GuildMember,
  type OverwriteData,
} from "discord.js";
import * as voiceQueries from "@repo/supabase/queries/discord/voice";
// For the settings the bot reads when it starts.
import "@/test/fake-bot";

// In-memory stand-ins for the voice queries: one open channel, and who is blocked.
const blocks = new Set<string>();

mock.module("@repo/supabase", () => ({ supabase: {} }));
mock.module("@repo/sentry", () => ({ reportError: () => {} }));
// Every other export kept: mock.module stays in place for later test files in the run.
mock.module("@repo/supabase/queries/discord/voice", () => ({
  ...voiceQueries,
  listAllVoiceChannels: async () => [
    {
      channel_id: "channel",
      guild_id: "voice-guild",
      hub_id: null,
      owner_discord_user_id: "owner",
      locked: false,
      hidden: false,
      banned_user_ids: [],
      created_at: "2026-01-01T00:00:00Z",
    },
  ],
  listVoiceHubs: async () => [],
  getVoiceSettings: async () => null,
  listVoiceRenameBlocks: async () => [...blocks].map((discord_user_id) => ({ discord_user_id })),
  blockVoiceRename: async (_client: unknown, block: { discord_user_id: string }) => void blocks.add(block.discord_user_id),
  unblockVoiceRename: async (_client: unknown, _guildId: string, userId: string) => (blocks.delete(userId) ? {} : null),
}));

const { default: block } = await import("@/commands/voice/voice-rename-block");
const { default: unblock } = await import("@/commands/voice/voice-rename-unblock");
const { refreshTempPermissions } = await import("./lifecycle");
const { invalidateVoiceHubs } = await import("./store");

const permissions = new Collection<string, OverwriteData>();
const members = new Map<string, GuildMember>();
const channel = {
  id: "channel",
  type: ChannelType.GuildVoice,
  // What the default template makes of the owner's name, so no rename is needed.
  name: "owner's channel",
  parent: null,
  client: { user: { id: "bot" } },
  messages: { fetchPins: async () => ({ items: [] }) },
  permissionOverwrites: {
    get cache() {
      return new Collection<string, unknown>();
    },
    set: async (list: OverwriteData[]) => {
      permissions.clear();
      for (const overwrite of list) permissions.set(String(overwrite.id), overwrite);
    },
  },
};
const guild = {
  id: "voice-guild",
  channels: { cache: new Map([["channel", channel]]) },
  members: { me: null },
} as unknown as Guild;
Object.assign(channel, { guild });

function addMember(id: string, canManageChannels: boolean): GuildMember {
  const member = {
    id,
    guild,
    displayName: id,
    user: { id, username: id, tag: id, bot: false },
    permissions: { has: () => canManageChannels },
    roles: { cache: new Map() },
  } as unknown as GuildMember;
  members.set(id, member);
  return member;
}
const staff = addMember("staff", true);
addMember("owner", false);

async function run(command: typeof block | typeof unblock): Promise<string[]> {
  const answers: string[] = [];
  await command.execute({
    inCachedGuild: () => true,
    guild,
    guildId: guild.id,
    member: staff,
    user: staff.user,
    options: { getUser: () => members.get("owner")!.user, getMember: () => members.get("owner"), getString: () => null },
    deferReply: async () => {},
    editReply: async (payload: { content: string }) => void answers.push(payload.content),
  } as unknown as ChatInputCommandInteraction);
  return answers;
}

const ownerManagesChannel = () => ((permissions.get("owner")!.allow as bigint) & PermissionFlagsBits.ManageChannels) !== 0n;

beforeEach(async () => {
  blocks.clear();
  invalidateVoiceHubs(guild.id);
  await refreshTempPermissions(guild);
});

describe("a rename block and the channel the member owns", () => {
  test("an owner can edit their channel in Discord", () => {
    expect(ownerManagesChannel()).toBe(true);
  });

  test("a block takes Manage Channels off it, and lifting the block gives it back", async () => {
    await run(block);
    expect(ownerManagesChannel()).toBe(false);
    expect((permissions.get("owner")!.allow as bigint) & PermissionFlagsBits.Connect).toBe(PermissionFlagsBits.Connect);

    await run(unblock);
    expect(ownerManagesChannel()).toBe(true);
  });

  test("a block lifted in the dashboard gives it back when the bot refreshes", async () => {
    await run(block);
    blocks.clear();
    invalidateVoiceHubs(guild.id);
    await refreshTempPermissions(guild);
    expect(ownerManagesChannel()).toBe(true);
  });
});
