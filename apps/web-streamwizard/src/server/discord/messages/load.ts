import "server-only";

import { type BuiltMessage, createMessage, parseBuiltMessage } from "@repo/discord-message";
import { supabaseAdmin } from "@repo/supabase/next/admin";
import { getBuiltMessage, listBuiltMessages } from "@repo/supabase/queries/discord/built-messages";
import type { LimitUsage } from "@repo/supabase/queries/discord/servers/limits";
import { listMessageSchedules } from "@repo/supabase/queries/discord/servers/message-schedules";
import { listProblems } from "@repo/supabase/queries/discord/servers/problems";
import type { DiscordServerState } from "@repo/supabase/queries/discord/servers/servers";
import { getTwitchUsernameByUserId } from "@repo/supabase/queries/users/user";
import { type MessageSummary, type MessageTime, summaryOf, timesOf } from "@/lib/discord/messages/view";

/** All messages but the rules: those have a page of their own. The plan does count them. */
export async function loadMessageList({ server, settings, limits }: DiscordServerState): Promise<{ messages: MessageSummary[]; usage: LimitUsage }> {
  const [rows, schedules, problems] = await Promise.all([
    listBuiltMessages(supabaseAdmin, server.guild_id),
    listMessageSchedules(supabaseAdmin, server.guild_id),
    listProblems(supabaseAdmin, server.guild_id),
  ]);
  return {
    messages: rows.filter(({ id }) => id !== settings.rules_message_id).map((row) => summaryOf(row, timesOf(row.id, schedules, problems), settings)),
    usage: { used: rows.length, allowed: limits.max_messages },
  };
}

export interface MessagePageData {
  summary: MessageSummary;
  saved: { name: string; channelId: string | null; sendToFollowers: boolean; message: BuiltMessage };
  /** Where it is in Discord. Null when it isn't there. */
  posted: { channelId: string; url: string } | null;
  times: MessageTime[];
  /** Of all messages in the server together. */
  timesUsage: LimitUsage;
  streamerName: string | null;
}

/** Null when the server has no such message. */
export async function loadMessagePage({ server, settings, limits }: DiscordServerState, id: string): Promise<MessagePageData | null> {
  const guildId = server.guild_id;
  const [row, schedules, problems, streamerName] = await Promise.all([
    getBuiltMessage(supabaseAdmin, guildId, id),
    listMessageSchedules(supabaseAdmin, guildId),
    listProblems(supabaseAdmin, guildId),
    getTwitchUsernameByUserId(supabaseAdmin, server.user_id),
  ]);
  if (!row) return null;

  const times = timesOf(id, schedules, problems);
  const [firstMessage] = row.message_ids;
  return {
    summary: summaryOf(row, times, settings),
    saved: { name: row.name, channelId: row.draft_channel_id, sendToFollowers: row.send_to_followers, message: parseBuiltMessage(row.draft) ?? createMessage([]) },
    posted: row.channel_id && firstMessage ? { channelId: row.channel_id, url: `https://discord.com/channels/${guildId}/${row.channel_id}/${firstMessage}` } : null,
    times,
    timesUsage: { used: schedules.length, allowed: limits.max_message_schedules },
    streamerName,
  };
}
