import type { Client, Guild, GuildMember, VoiceState } from "discord.js";
import { reportError } from "@repo/sentry";
import { joinLobby, seatWaitingMembers } from "@/modules/voice/lobby";
import { reportVoiceError } from "@/modules/voice/report";
import { serialized } from "../serialized";
import { applyTempPermissions, asTempVoiceChannel, deleteTempChannel, humanCount, refreshVoicePanel } from "./channel";
import { forgetChannelInvites, forgetInvites, pendingInvites, usedInviteCodes } from "./invites";
import { reconcileAction } from "./rules";
import { ensureLoaded, forgetTempChannels, getTempChannel, listTempChannels } from "./store";

// Join-to-create: a member joins a hub's lobby, gets a channel of their own,
// and the channel goes away when the last person leaves it. Runs next to the
// activity tracker on every voice state change; the two never touch each
// other's state, and the move into the new channel is just another voice
// change the tracker sees.
//
// Whether voice is on in a server is only asked where a new channel starts, in
// modules/voice/lobby.ts. What is open goes on until it is empty.

export async function handleTempVoiceState(oldState: VoiceState, newState: VoiceState): Promise<void> {
  if (oldState.channelId === newState.channelId) return;
  const guild = newState.guild;

  try {
    await ensureLoaded();
  } catch (error) {
    reportError(error, "discord-bot voice: load temp channels");
    return;
  }

  // Leave first: someone hopping from their own channel to the lobby frees
  // the old one before a new one is made.
  if (oldState.channelId && getTempChannel(oldState.channelId)) {
    await deleteIfEmpty(guild, oldState.channelId).catch((error) =>
      reportVoiceError(error, "discord-bot voice: delete empty channel", { guildId: guild.id, channelId: oldState.channelId }),
    );
  }

  if (newState.channel && newState.member) await joinLobby(newState.member, newState.channel);
}

async function deleteIfEmpty(guild: Guild, channelId: string): Promise<void> {
  const channel = guild.channels.cache.get(channelId);
  if (channel?.isVoiceBased() && humanCount(channel) > 0) return;
  await deleteTempChannel(guild, channelId, "Temporary voice channel is empty");
}

/**
 * Deletes the server's empty temp channels and forgets the ones Discord no
 * longer has. Shared by the reconcile and /voice-clean. One that can't be
 * deleted doesn't keep the others: its error comes after them.
 */
export async function cleanTempChannels(guild: Guild): Promise<{ deleted: number; forgotten: number }> {
  await ensureLoaded();
  // During an outage Discord sends no channels, which doesn't mean they're gone.
  if (!guild.available) return { deleted: 0, forgotten: 0 };
  const now = Date.now();
  const gone: string[] = [];
  const failures: unknown[] = [];
  let deleted = 0;

  for (const temp of listTempChannels(guild.id)) {
    const channel = guild.channels.cache.get(temp.channelId);
    const voice = channel?.isVoiceBased() ? channel : null;
    const action = reconcileAction({ exists: !!voice, humans: voice ? humanCount(voice) : 0, ageMs: now - temp.createdAt });
    if (action === "forget") gone.push(temp.channelId);
    if (action === "delete") {
      try {
        await deleteTempChannel(guild, temp.channelId, "Temporary voice channel is empty");
        deleted++;
      } catch (error) {
        failures.push(error);
      }
    }
  }

  await forgetTempChannels(guild.id, gone);
  if (failures.length > 0) throw failures[0];
  return { deleted, forgotten: gone.length };
}

/**
 * Sets one server right after a time the bot heard nothing: cleans it, then
 * gives a channel to anyone who joined a lobby in the meantime (no voice event
 * will come for them). Never throws.
 */
export async function reconcileServerChannels(guild: Guild): Promise<void> {
  try {
    await cleanTempChannels(guild);
    await seatWaitingMembers(guild);
  } catch (error) {
    reportVoiceError(error, "discord-bot voice: reconcile", { guildId: guild.id });
  }
}

/** After a restart: every server, whoever's it is. */
export async function reconcileTempChannels(client: Client<true>): Promise<void> {
  await ensureLoaded();
  for (const guild of client.guilds.cache.values()) await reconcileServerChannels(guild);
}

/**
 * A new member who joined through a /voice-invite link gets into that link's
 * channel past a lock or hide. The used link is the pending one missing from
 * its channel's invites. Two gone at once can't be told apart, so neither
 * joiner is let in; their owners can /voice-invite them by name.
 */
export async function admitInvitedMember(member: GuildMember): Promise<void> {
  const guild = member.guild;
  const candidates = pendingInvites(guild.id);
  if (candidates.length === 0 || member.user.bot) return;
  await ensureLoaded();

  const live = new Set<string>();
  for (const channelId of new Set(candidates.map((invite) => invite.channelId))) {
    const channel = asTempVoiceChannel(guild.channels.cache.get(channelId));
    if (!channel) {
      // Gone without a delete event: its links went with it, they weren't used.
      forgetChannelInvites(channelId);
      for (const invite of candidates) if (invite.channelId === channelId) live.add(invite.code);
      continue;
    }
    try {
      for (const code of (await channel.fetchInvites(false)).keys()) live.add(code);
    } catch (error) {
      // Can't tell which of this channel's links were used: treat them as unused.
      for (const invite of candidates) if (invite.channelId === channelId) live.add(invite.code);
      reportError(error, "discord-bot voice: fetch invites", { guildId: guild.id, channelId });
    }
  }

  const used = usedInviteCodes(candidates, live, Date.now());
  forgetInvites(used);
  if (used.length !== 1) {
    if (used.length > 1) console.warn(`[voice] ${used.length} invite links used at once in ${guild.id}; letting nobody in`);
    return;
  }

  const channelId = candidates.find((invite) => invite.code === used[0])!.channelId;
  const channel = asTempVoiceChannel(guild.channels.cache.get(channelId));
  if (!channel) return;
  await serialized(channelId, async () => {
    const temp = getTempChannel(channelId);
    if (!temp || !(temp.locked || temp.hidden) || temp.bannedUserIds.includes(member.id)) return;
    await applyTempPermissions(channel, temp, { add: [member.id], reason: `Joined through a /voice-invite link (${member.user.tag})` });
  });
}

/**
 * After a hub or the voice settings change: rewrites every open temp
 * channel's permissions in the server, so new or removed voice staff roles
 * apply now instead of on the channel's next lock or ban. One channel at a
 * time, each through its command queue.
 */
export async function refreshTempPermissions(guild: Guild): Promise<void> {
  await ensureLoaded();
  for (const { channelId } of listTempChannels(guild.id)) {
    const channel = asTempVoiceChannel(guild.channels.cache.get(channelId));
    if (!channel) continue;
    await serialized(channelId, async () => {
      const temp = getTempChannel(channelId);
      if (!temp) return;
      await applyTempPermissions(channel, temp, { reason: "Voice settings changed in the dashboard", onlyIfChanged: true });
      // The lobby may have started or stopped remembering settings.
      await refreshVoicePanel(channel);
    }).catch((error) => reportVoiceError(error, "discord-bot voice: refresh permissions", { guildId: guild.id, channelId }));
  }
}
