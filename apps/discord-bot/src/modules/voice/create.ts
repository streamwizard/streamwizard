import { DiscordAPIError, RESTJSONErrorCodes, type GuildMember, type VoiceBasedChannel } from "discord.js";
import type { VoiceHub } from "@repo/supabase/queries/discord/voice";
import { reportError } from "@repo/sentry";
import { isOwnerTaken } from "@/lib/voice/actions";
import {
  asTempVoiceChannel,
  botExtraPermissions,
  deleteTempChannel,
  existingRoleIds,
  humanCount,
  postVoiceHelp,
  rawOverwrites,
} from "@/lib/voice/channel";
import { buildTempOverwrites } from "@/lib/voice/overwrites";
import { startingState } from "@/lib/voice/prefs";
import type { TempChannel } from "@/lib/voice/rules";
import {
  addTempChannel,
  findOwnedChannel,
  forgetTempChannels,
  getStaffRoleIds,
  isRenameBlocked,
  loadNewTempChannels,
  loadOwnerPrefs,
} from "@/lib/voice/store";
import { renderChannelName } from "@/lib/voice/template";
import { parentFor } from "./check-hub";
import { holdable } from "./held-permissions";
import type { MakeChannel } from "./make-channel";

/** `${guildId}:${userId}` of members the bot is making a channel for right now. */
const creating = new Set<string>();

/**
 * Makes `member` a channel from `hub` and moves them into it. One at a time
 * per member: rejoining the lobby while the first channel is being made does
 * nothing, and a member who already owns a channel is sent back to it instead
 * of getting a second one (the database's unique owner key backs this up).
 * False when nothing was tried.
 */
export async function createForMember(member: GuildMember, hub: VoiceHub, lobby: VoiceBasedChannel, make: MakeChannel): Promise<boolean> {
  const guild = member.guild;
  const key = `${guild.id}:${member.id}`;
  if (creating.has(key)) return false;
  creating.add(key);

  try {
    const owned = findOwnedChannel(guild.id, member.id);
    if (owned) {
      const existing = asTempVoiceChannel(guild.channels.cache.get(owned.channelId));
      if (existing) {
        await moveMember(member, lobby.id, existing.id, "Back to their own temporary channel");
        return true;
      }
      await forgetTempChannels(guild.id, [owned.channelId]);
    }

    const parent = parentFor(guild, hub, lobby);
    // A channel without its staff roles still beats no channel; the next
    // permission change (or settings save) puts them on.
    const staffRoleIds = await getStaffRoleIds(guild.id, hub.id).catch((error: unknown) => {
      reportError(error, "discord-bot voice: load staff roles", { guildId: guild.id, hubId: hub.id });
      return [];
    });
    // What the owner had last time in this hub, the hub's defaults otherwise.
    // A member blocked from renaming gets the lobby's name whatever they saved.
    const prefs = await loadOwnerPrefs(hub, member.id);
    const blocked = await isRenameBlocked(guild.id, member.id);
    const start = startingState(hub, prefs && blocked ? { ...prefs, name: null } : prefs, {
      templateName: renderChannelName(hub.name_template, { username: member.user.username, displayname: member.displayName }),
      ownerId: member.id,
    });
    const channel = await make(guild, {
      name: start.name,
      parentId: parent?.id ?? null,
      userLimit: start.userLimit,
      // The lobby can have more than the server may use now, after it lost its boosts.
      bitrate: Math.min(lobby.bitrate, guild.maximumBitrate),
      overwrites: buildTempOverwrites({
        parent: parent ? holdable(rawOverwrites(parent), guild).overwrites : [],
        everyoneId: guild.id,
        botId: guild.client.user.id,
        ownerId: member.id,
        ownerCanRename: !blocked,
        locked: start.locked,
        hidden: start.hidden,
        bannedUserIds: start.bannedUserIds,
        guestIds: [],
        botExtraPermissions: botExtraPermissions(guild),
        staffRoleIds: existingRoleIds(guild, staffRoleIds),
      }),
      reason: `Temporary voice channel for ${member.user.tag}`,
    });

    let temp: TempChannel;
    try {
      temp = await addTempChannel({
        channel_id: channel.id,
        guild_id: guild.id,
        hub_id: hub.id,
        owner_discord_user_id: member.id,
        locked: start.locked,
        hidden: start.hidden,
        banned_user_ids: start.bannedUserIds,
      });
    } catch (error) {
      await channel.delete("Couldn't save the temporary voice channel").catch((failure: unknown) =>
        reportError(failure, "discord-bot voice: delete unsaved channel", { guildId: guild.id, channelId: channel.id }),
      );
      if (!isOwnerTaken(error)) throw error;
      // They have a channel this process doesn't know: the one it takes over
      // from during a deploy made it. Next time they are sent back to it.
      await loadNewTempChannels(guild.id);
      return true;
    }

    try {
      if (await moveMember(member, lobby.id, channel.id, "Moved into their temporary channel")) {
        void postVoiceHelp(channel, temp);
        return true;
      }
    } catch (error) {
      if (humanCount(channel) === 0) await deleteTempChannel(guild, channel.id, "Its owner couldn't be moved into it");
      throw error;
    }
    if (humanCount(channel) === 0) await deleteTempChannel(guild, channel.id, "Its owner left before it was ready");
    return true;
  } finally {
    creating.delete(key);
  }
}

/** Moves the member when they're still in the lobby. False when they had already gone. */
async function moveMember(member: GuildMember, lobbyId: string, channelId: string, reason: string): Promise<boolean> {
  if (member.voice.channelId !== lobbyId) return false;
  try {
    await member.voice.setChannel(channelId, reason);
    return true;
  } catch (error) {
    // Left voice between the check and the move.
    if (error instanceof DiscordAPIError && error.code === RESTJSONErrorCodes.TargetUserIsNotConnectedToVoice) return false;
    throw error;
  }
}
