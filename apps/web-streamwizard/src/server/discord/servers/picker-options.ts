import "server-only";

import type { DiscordChannel } from "@repo/discord-api";
import type { DiscordServer } from "@repo/supabase/queries/discord/servers/servers";
import { channelKind, type ChannelKind } from "@repo/ui/components/discord/channel-kind";
import { toChannelOptions, toRoleOptions } from "@repo/ui/components/discord/options";
import { type ChannelOption, DISCORD_NOT_ANSWERING, type RoleOption, type ServerOptions } from "@/lib/discord/picker-options";
import { ROLE_REFUSALS } from "@/lib/workflows/discord-choices";
import { lookAtServer, type ServerLists } from "@/server/workflows/discord-lists";

const EVERY_KIND: ChannelKind[] = ["text", "announcement", "voice", "category"];

function channelOptions(channels: DiscordChannel[]): ChannelOption[] {
  const byId = new Map(channels.map((channel) => [channel.id, channel]));
  return toChannelOptions(channels, EVERY_KIND).flatMap((option) => {
    const channel = byId.get(option.value);
    const kind = channel && channelKind(channel.type);
    if (!channel || !kind) return [];
    // Discord shows no # in front of a voice channel.
    return [{ ...option, kind, label: kind === "voice" ? channel.name : option.label }];
  });
}

function roleOptions(guildId: string, { roles, whyNotGive }: ServerLists): RoleOption[] {
  // @everyone has the server's own id.
  const listed = roles.filter((role) => role.id !== guildId);
  const mentionable = new Set(listed.filter((role) => role.mentionable).map((role) => role.id));
  const reason = (roleId: string, forModerators: boolean) => {
    const refusal = whyNotGive(roleId, { forModerators });
    return refusal && ROLE_REFUSALS[refusal];
  };
  return toRoleOptions(listed).map(({ value, label, color }) => ({
    value,
    label,
    color,
    notGiven: reason(value, false),
    notGivenToMods: reason(value, true),
    mentionable: mentionable.has(value),
  }));
}

/**
 * The channels and roles of a server, for its pages. Never rejects, so hand it
 * to <ServerOptionsProvider> without waiting for it: a slow Discord then only
 * holds up the pickers. The answer is a few seconds old at most: they may come
 * straight from Discord, where they just made the channel.
 */
export async function loadServerOptions(server: Pick<DiscordServer, "guild_id" | "user_id">): Promise<ServerOptions> {
  const look = await lookAtServer(server.user_id, server.guild_id, { again: true });
  if (look.status === "stopped") return { status: "unread", text: look.text };
  if (look.status === "not_answering") return { status: "unread", text: DISCORD_NOT_ANSWERING };
  return { status: "ready", channels: channelOptions(look.lists.channels), roles: roleOptions(server.guild_id, look.lists) };
}
