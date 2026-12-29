import "server-only";

import { canViewChannel, type DiscordChannel } from "@repo/discord-api";
import type { DiscordServer } from "@repo/supabase/queries/discord/servers/servers";
import type { DiscordServerSettings } from "@repo/supabase/queries/discord/servers/settings";
import type { ChannelKind } from "@repo/ui/components/discord/channel-kind";
import { toChannelOptions } from "@repo/ui/components/discord/options";
import type { CountableChannel, CountableChannels } from "@/lib/discord/analytics/channels";
import { DISCORD_NOT_ANSWERING } from "@/lib/discord/picker-options";
import { lookAtServer, type ServerLists } from "@/server/workflows/discord-lists";

const COUNTABLE: ChannelKind[] = ["text", "announcement", "forum", "voice"];

type EverybodysRole = Pick<DiscordServerSettings, "join_role_enabled" | "join_role_id">;

/** Whether every member can see a channel, through @everyone or the role the bot gives to whoever joins. The bot asks the same (modules/analytics/where.ts). */
function everybodySees(channel: DiscordChannel, guildId: string, { roles }: ServerLists, { join_role_enabled, join_role_id }: EverybodysRole): boolean {
  const sees = (roleIds: string[]) => canViewChannel({ userId: "", roleIds }, channel, { guild: { id: guildId, owner_id: "none" }, roles });
  return sees([]) || (join_role_enabled && join_role_id !== null && sees([join_role_id]));
}

function countable(guildId: string, lists: ServerLists, everybody: EverybodysRole): CountableChannel[] {
  const byId = new Map(lists.channels.map((channel) => [channel.id, channel]));
  return toChannelOptions(lists.channels, COUNTABLE).flatMap(({ value, label, group = "" }) => {
    const channel = byId.get(value);
    return channel ? [{ id: value, name: label, group, isPrivate: !everybodySees(channel, guildId, lists, everybody) }] : [];
  });
}

/** The channels the bot can count in. Never rejects, so a page can go on without waiting for Discord. */
export async function loadCountableChannels(server: Pick<DiscordServer, "guild_id" | "user_id">, everybody: EverybodysRole): Promise<CountableChannels> {
  const look = await lookAtServer(server.user_id, server.guild_id, { again: true });
  if (look.status === "stopped") return { status: "unread", text: look.text };
  if (look.status === "not_answering") return { status: "unread", text: DISCORD_NOT_ANSWERING };
  return { status: "ready", channels: countable(server.guild_id, look.lists, everybody) };
}
