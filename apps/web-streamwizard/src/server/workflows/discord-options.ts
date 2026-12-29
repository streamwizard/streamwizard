import "server-only";

import { type DiscordChannel, DiscordChannelType, type DiscordRole, forumNeedsTag } from "@repo/discord-api";
import { reportError } from "@repo/sentry";
import { supabaseAdmin } from "@repo/supabase/next/admin";
import { listActiveServers } from "@repo/supabase/queries/discord/servers/servers";
import { toChannelOptions, toRoleOptions } from "@repo/ui/components/discord/options";
import {
  type ChannelChoice,
  type DiscordOptions,
  type DiscordServerChoices,
  type DiscordServerRef,
  type ForumChoice,
  ROLE_REFUSALS,
  type RoleChoice,
  type VoiceChoice,
} from "@/lib/workflows/discord-choices";
import { lookAtServer, type ServerLists } from "./discord-lists";

const NOT_ANSWERING = "Discord didn't answer, so we can't show its channels and roles right now. Try again in a minute.";

function channelChoices({ channels }: ServerLists): ChannelChoice[] {
  const announcements = new Set(channels.filter(({ type }) => type === DiscordChannelType.GuildAnnouncement).map(({ id }) => id));
  return toChannelOptions(channels, ["text", "announcement"]).map(({ value, label, group }) => ({
    id: value,
    name: label,
    category: group ?? null,
    isAnnouncement: announcements.has(value),
  }));
}

const voiceChoices = ({ channels }: ServerLists): VoiceChoice[] =>
  toChannelOptions(channels, ["voice"]).map(({ value, label, group }) => ({ id: value, name: label, category: group ?? null }));

/** In Discord's order: first the ones without a category, then category by category. */
function forumChoices({ channels }: ServerLists): ForumChoice[] {
  const parentOf = (channel: DiscordChannel) => channels.find(({ id }) => id === channel.parent_id);
  const place = (channel: DiscordChannel) => parentOf(channel)?.position ?? -1;
  return channels
    .filter(({ type }) => type === DiscordChannelType.GuildForum)
    .sort((a, b) => place(a) - place(b) || a.position - b.position)
    .map((forum) => ({
      id: forum.id,
      name: forum.name,
      category: parentOf(forum)?.name ?? null,
      tags: (forum.available_tags ?? []).map(({ id, name, moderated }) => ({ id, name, moderated })),
      needsTag: forumNeedsTag(forum),
    }));
}

function roleChoices(guildId: string, { roles, whyNotGive }: ServerLists): RoleChoice[] {
  // @everyone has the server's own id, and nobody gains or loses it.
  const listed = roles.filter((role) => role.id !== guildId);
  const whyNot = (role: DiscordRole) => {
    const refusal = whyNotGive(role.id);
    return refusal && ROLE_REFUSALS[refusal];
  };
  return toRoleOptions(listed, whyNot).map(({ value, label, color, disabledReason }) => ({
    id: value,
    name: label,
    color: color ?? null,
    notAllowed: disabledReason ?? null,
  }));
}

/** One server's lists. A server that can't be read says why, and never looks like one without channels. */
async function choicesOf(userId: string, server: DiscordServerRef, live: boolean): Promise<DiscordServerChoices> {
  const look = await lookAtServer(userId, server.id, { live, again: true });
  if (look.status !== "ready") {
    return { ...server, channels: [], forums: [], voices: [], roles: [], problem: look.status === "stopped" ? look.text : NOT_ANSWERING };
  }
  const { lists } = look;
  return { ...server, channels: channelChoices(lists), forums: forumChoices(lists), voices: voiceChoices(lists), roles: roleChoices(server.id, lists), problem: null };
}

/** The streamer's Discord servers, from our own database only. Null when that couldn't be read. */
export async function loadDiscordServers(userId: string, products: readonly string[]): Promise<DiscordOptions["servers"]> {
  if (!products.includes("discord_bot")) return [];
  try {
    return (await listActiveServers(supabaseAdmin, { userId })).map(({ server }) => ({ id: server.guild_id, name: server.name }));
  } catch (error) {
    reportError(error, "workflows.discord-servers", { userId });
    return null;
  }
}

/**
 * The streamer's Discord servers for the builder. The names come from our own
 * database. The channels and roles are a promise, so a slow Discord never holds
 * up the page. Without the bot's invite nothing is asked at all. `live`: with
 * what changed in Discord a moment ago.
 */
export async function loadDiscordOptions(userId: string, products: readonly string[], { live = false } = {}): Promise<DiscordOptions> {
  const servers = await loadDiscordServers(userId, products);
  return { servers, choices: Promise.all((servers ?? []).map((server) => choicesOf(userId, server, live))) };
}
