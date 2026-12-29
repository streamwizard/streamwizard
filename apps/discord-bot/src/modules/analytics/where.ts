import { ChannelType, PermissionFlagsBits, type Guild, type GuildBasedChannel } from "discord.js";
import { supabase } from "@repo/supabase";
import { getCountedChannels } from "@repo/supabase/queries/discord/servers/analytics";
import { TtlCache } from "@repo/ttl-cache";
import { isOpenTicketChannel } from "@/lib/tickets/ticket-activity";
import { ensureLoaded, getTempChannel, loadHubs } from "@/lib/voice/store";
import { mayStart, type ServerAccess, type StreamerServerAccess } from "@/modules/servers/access";

// Under which channel something counts, if it counts at all.
//
//   a thread or forum post      under the channel it is in; a private one never
//   a voice channel we made     under its lobby, unless its owner hid it
//   the channel of a ticket     never
//   any other channel           what the streamer chose; without a choice, only
//                               when every member can see it

const TTL_MS = 60_000;
const choicesCache = new TtlCache<Map<string, boolean>>({ ttlMs: TTL_MS });

const loadChoices = async (guildId: string) => (await choicesCache.fetch(guildId, () => getCountedChannels(supabase, guildId))) ?? new Map<string, boolean>();

/** The streamer saved something: the next question reads it again. */
export const forgetCountedChannels = (guildId: string): void => choicesCache.delete(guildId);

/** Whether the bot counts in this server. */
export const countsHere = (access: ServerAccess | null): access is StreamerServerAccess =>
  access?.kind === "active" && mayStart(access, "analytics");

/** Whether the bot also counts per member there. */
export const countsPeople = (access: ServerAccess): boolean => mayStart(access, "analytics_members");

/** The roles every member has: @everyone, and the one the bot gives to whoever joins. */
function rolesOfEverybody(guild: Guild, { server: { settings } }: StreamerServerAccess): string[] {
  return settings.join_role_enabled && settings.join_role_id ? [guild.id, settings.join_role_id] : [guild.id];
}

/** Whether every member can see the channel. */
function isPublic(channel: GuildBasedChannel, access: StreamerServerAccess): boolean {
  return rolesOfEverybody(channel.guild, access).some((roleId) => {
    const role = channel.guild.roles.cache.get(roleId);
    return role !== undefined && channel.permissionsFor(role).has(PermissionFlagsBits.ViewChannel);
  });
}

/** The channel something counts under, or null when it doesn't count. */
export async function countedUnder(channel: GuildBasedChannel, access: StreamerServerAccess): Promise<string | null> {
  const { guild } = channel;
  if (channel.type === ChannelType.PrivateThread || (await isOpenTicketChannel(guild.id, channel.id))) return null;
  if (channel.isThread()) return channel.parent ? countedUnder(channel.parent, access) : null;

  await ensureLoaded();
  const temporary = getTempChannel(channel.id);
  if (temporary) {
    if (temporary.hidden) return null;
    const hub = (await loadHubs(guild.id)).find(({ id }) => id === temporary.hubId);
    const lobby = hub && guild.channels.cache.get(hub.lobby_channel_id);
    return lobby ? countedUnder(lobby, access) : null;
  }

  const counts = (await loadChoices(guild.id)).get(channel.id) ?? isPublic(channel, access);
  return counts ? channel.id : null;
}
