import {
  ChannelType,
  DiscordAPIError,
  PermissionFlagsBits,
  RESTJSONErrorCodes,
  type CategoryChannel,
  type Guild,
  type GuildBasedChannel,
  type GuildMember,
  type Message,
  type VoiceBasedChannel,
  type VoiceChannel,
} from "discord.js";
import { reportVoiceError } from "@/modules/voice/report";
import { TtlCache } from "@repo/ttl-cache";
import { holdable } from "@/modules/voice/held-permissions";
import { isContextMenuCommand } from "../../types/discord";
import { buildVoiceHelpEmbed, buildVoicePanelButtons, buildVoiceSettingsEmbed, VOICE_HELP_TITLE, type HelpCommand } from "./help";
import { forgetChannelInvites } from "./invites";
import { BOT_EXTRA_PERMISSIONS, buildTempOverwrites, currentGuestIds, sameOverwrites, type RawOverwrite } from "./overwrites";
import { forgetRenameHistory } from "./rename";
import type { TempChannel } from "./rules";
import { forgetTempChannels, getHubs, getStaffRoleIds, getTempChannel, isRenameBlocked } from "./store";

// The Discord side of a temp channel: reading it, rewriting its permissions,
// deleting it. Decisions live in rules.ts and overwrites.ts.

/** People in a voice channel. Bots don't keep a channel alive. */
export function humanCount(channel: VoiceBasedChannel): number {
  return channel.members.filter((m) => !m.user.bot).size;
}

export function asTempVoiceChannel(channel: GuildBasedChannel | null | undefined): VoiceChannel | null {
  return channel?.type === ChannelType.GuildVoice ? channel : null;
}

export function rawOverwrites(channel: VoiceChannel | CategoryChannel): RawOverwrite[] {
  return channel.permissionOverwrites.cache.map((o) => ({
    id: o.id,
    type: o.type,
    allow: o.allow.bitfield,
    deny: o.deny.bitfield,
  }));
}

/**
 * Rewrites the channel's permissions for `temp`'s state. Guests (people let
 * in past a lock or hide) are read off the channel as it stands, plus `add`,
 * minus `drop`.
 */
export async function applyTempPermissions(
  channel: VoiceChannel,
  temp: TempChannel,
  {
    add = [],
    drop = [],
    reason,
    onlyIfChanged = false,
  }: { add?: string[]; drop?: string[]; reason?: string; onlyIfChanged?: boolean } = {},
): Promise<void> {
  const botId = channel.client.user.id;
  const current = rawOverwrites(channel);
  const existing = currentGuestIds(current, { ownerId: temp.ownerId, botId, bannedUserIds: temp.bannedUserIds });
  const guestIds = [...new Set([...existing, ...add])].filter(
    (id) => !drop.includes(id) && id !== temp.ownerId && id !== botId && !temp.bannedUserIds.includes(id),
  );
  const staffRoleIds = await getStaffRoleIds(channel.guild.id, temp.hubId);
  const next = buildTempOverwrites({
    parent: channel.parent ? holdable(rawOverwrites(channel.parent), channel.guild).overwrites : [],
    everyoneId: channel.guild.id,
    botId,
    ownerId: temp.ownerId,
    ownerCanRename: !(await isRenameBlocked(temp.guildId, temp.ownerId)),
    locked: temp.locked,
    hidden: temp.hidden,
    bannedUserIds: temp.bannedUserIds,
    guestIds,
    botExtraPermissions: botExtraPermissions(channel.guild),
    staffRoleIds: existingRoleIds(channel.guild, staffRoleIds),
  });
  if (onlyIfChanged && sameOverwrites(current, next)) return;
  await channel.permissionOverwrites.set(next, reason);
}

/** Without the roles that were deleted since: Discord refuses everything else along with them. */
export const existingRoleIds = (guild: Guild, roleIds: readonly string[]): string[] => roleIds.filter((id) => guild.roles.cache.has(id));

/** The BOT_EXTRA_PERMISSIONS the bot has server-wide: all of them with Administrator. */
export function botExtraPermissions(guild: Guild): bigint {
  const permissions = guild.members.me?.permissions;
  if (!permissions) return 0n;
  return permissions.has(PermissionFlagsBits.Administrator) ? BOT_EXTRA_PERMISSIONS : permissions.bitfield & BOT_EXTRA_PERMISSIONS;
}

const commandIdsCache = new TtlCache<Map<string, string>>({ ttlMs: 60 * 60 * 1000 });

/** The server's commands may have changed. */
export const forgetCommandIds = (guildId: string): void => commandIdsCache.delete(guildId);

/**
 * Slash command name → id, for clickable mentions. Global commands plus the
 * guild's own, cached an hour: whoever changes them calls forgetCommandIds().
 * Empty when Discord can't be asked, so the list falls back to text.
 */
async function commandIds(guild: Guild): Promise<Map<string, string>> {
  const cached = commandIdsCache.get(guild.id);
  if (cached) return cached;

  const results = await Promise.allSettled([guild.client.application.commands.fetch(), guild.commands.fetch()]);
  const ids = new Map<string, string>();
  for (const result of results) {
    if (result.status === "fulfilled") for (const command of result.value.values()) ids.set(command.name, command.id);
  }
  // None yet: the switch just went on and the commands are still on their way to Discord.
  if (ids.size > 0) commandIdsCache.set(guild.id, ids);
  return ids;
}

/**
 * The pinned message per channel: its id (null when the bot looked and there
 * isn't one) and the settings it shows, so an unchanged state isn't edited.
 */
const panels = new Map<string, { messageId: string | null; settings: string }>();

async function settingsEmbed(channel: VoiceChannel, temp: TempChannel) {
  const hub = temp.hubId ? (await getHubs(temp.guildId)).find((h) => h.id === temp.hubId) : null;
  return buildVoiceSettingsEmbed({
    ownerId: temp.ownerId,
    locked: temp.locked,
    hidden: temp.hidden,
    userLimit: channel.userLimit,
    bannedUserIds: temp.bannedUserIds,
    remembers: hub ? hub.remember_owner_settings : null,
    renameBlocked: await isRenameBlocked(temp.guildId, temp.ownerId),
  }).toJSON();
}

/**
 * Posts the /voice-* command list and the channel's current settings in its
 * chat, and pins it. Never throws: a channel without its list still works, so
 * failures are only reported.
 */
export async function postVoiceHelp(channel: VoiceChannel, temp: TempChannel): Promise<void> {
  try {
    const commands = new Map<string, HelpCommand>();
    for (const command of channel.client.commands.values()) {
      if (!isContextMenuCommand(command)) commands.set(command.data.name, command.data.toJSON());
    }
    const settings = await settingsEmbed(channel, temp);
    const message = await channel.send({
      embeds: [buildVoiceHelpEmbed(commands, await commandIds(channel.guild)), settings],
      components: [buildVoicePanelButtons()],
      allowedMentions: { parse: [] },
    });
    panels.set(channel.id, { messageId: message.id, settings: JSON.stringify(settings) });
    await message.pin("Voice channel commands");
  } catch (error) {
    reportVoiceError(error, "discord-bot voice: post command list", { guildId: channel.guild.id, channelId: channel.id });
  }
}

/** The bot's pinned command list in the channel. After a restart it's found among the pins, once. */
async function findPanel(channel: VoiceChannel): Promise<Message<true> | null> {
  const known = panels.get(channel.id);
  if (known?.messageId) {
    const message = await channel.messages.fetch(known.messageId).catch(() => null);
    if (message) return message;
  }
  if (known) return null;

  const pins = await channel.messages.fetchPins();
  const found = pins.items
    .map((pin) => pin.message)
    .find((message) => message.author.id === channel.client.user.id && message.embeds[0]?.title === VOICE_HELP_TITLE);
  panels.set(channel.id, { messageId: found?.id ?? null, settings: "" });
  return found ?? null;
}

/**
 * Brings the settings under the pinned command list up to date. Does nothing
 * when they haven't changed or the list was never posted. Never throws.
 */
export async function refreshVoicePanel(channel: VoiceChannel): Promise<void> {
  const temp = getTempChannel(channel.id);
  if (!temp) return;
  try {
    const settings = await settingsEmbed(channel, temp);
    const rendered = JSON.stringify(settings);
    if (panels.get(channel.id)?.settings === rendered) return;

    const message = await findPanel(channel);
    const help = message?.embeds[0];
    if (!message || !help) return;
    // The buttons go along every time, so a list pinned before they existed gets them too.
    await message.edit({ embeds: [help, settings], components: [buildVoicePanelButtons()], allowedMentions: { parse: [] } });
    panels.set(channel.id, { messageId: message.id, settings: rendered });
  } catch (error) {
    reportVoiceError(error, "discord-bot voice: update settings message", { guildId: channel.guild.id, channelId: channel.id });
  }
}

/** Everyone in the channel except the owner and bots: who a lock or hide lets back in. */
export function presentGuestIds(channel: VoiceChannel, ownerId: string): string[] {
  return channel.members.filter((m) => !m.user.bot && m.id !== ownerId).map((m) => m.id);
}

export function isInChannel(member: GuildMember | null | undefined, channelId: string): boolean {
  return member?.voice.channelId === channelId;
}

const deleting = new Set<string>();

/**
 * Deletes the channel in Discord (when it still exists) and forgets it. Safe
 * to call twice: a second call while the first runs does nothing, and a
 * channel Discord already lost counts as deleted.
 */
export async function deleteTempChannel(guild: Guild, channelId: string, reason: string): Promise<void> {
  if (deleting.has(channelId)) return;
  deleting.add(channelId);
  try {
    const channel = guild.channels.cache.get(channelId);
    if (channel) {
      await channel.delete(reason).catch((error: unknown) => {
        if (!(error instanceof DiscordAPIError && error.code === RESTJSONErrorCodes.UnknownChannel)) throw error;
      });
    }
    await forgetChannel(guild.id, channelId);
  } finally {
    deleting.delete(channelId);
  }
}

/** The channel is gone from Discord: drops everything the bot keeps about it. */
export async function forgetChannel(guildId: string, channelId: string): Promise<void> {
  await forgetTempChannels(guildId, [channelId]);
  forgetRenameHistory(channelId);
  forgetChannelInvites(channelId);
  panels.delete(channelId);
}
