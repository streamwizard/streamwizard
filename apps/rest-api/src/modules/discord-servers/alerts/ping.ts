import { DiscordApi, DiscordApiError, getDiscordChannelMemberPermissions } from "@repo/discord-api";
import { DiscordPermission, hasPermission } from "@repo/discord-api/permissions";
import type { AlertPing } from "@repo/discord-message/alerts";
import { reportError } from "@repo/sentry";
import { supabase } from "@repo/supabase";
import type { DiscordAlertTarget } from "@repo/supabase/queries/discord/servers/alerts";
import { reportProblem } from "@repo/supabase/queries/discord/servers/problems";
import { botUserId } from "@/modules/discord-servers/bot-user";
import { clearCodes } from "@/modules/discord-servers/posting-problems";

// Discord posts a ping that isn't allowed as plain text and notifies nobody,
// without an error. So this is looked up before an alert that pings goes out.
const PING_PROBLEMS = {
  ping_role_gone: "The role this alert pings was deleted in Discord. Pick another one, or none.",
  ping_not_allowed: "The bot may not ping here. Give it Mention Everyone in this channel, or let everyone mention the role.",
} as const;

type PingProblem = keyof typeof PING_PROBLEMS;

async function findPingProblem({ guild_id: guildId, channel_id: channelId, ping }: DiscordAlertTarget): Promise<PingProblem | null> {
  if (!ping) return null;
  if (ping !== "everyone" && ping !== "here") {
    const role = (await new DiscordApi({ guildId }).guilds.listRoles()).find(({ id }) => id === ping);
    if (!role) return "ping_role_gone";
    if (role.mentionable) return null;
  }
  const botId = botUserId();
  if (!botId) return null;
  const permissions = await getDiscordChannelMemberPermissions(channelId, botId);
  return hasPermission(permissions, DiscordPermission.MentionEveryone) ? null : "ping_not_allowed";
}

/**
 * Who the alert pings: what the streamer chose, or nobody when the ping can't
 * work, with the reason on the dashboard. Never throws: when Discord can't be
 * asked, the alert goes out as it was set.
 */
export async function pingFor(target: DiscordAlertTarget): Promise<AlertPing> {
  try {
    const { guild_id: guildId, id: subjectId } = target;
    const problem = await findPingProblem(target);
    if (problem) {
      await reportProblem(supabase, { guildId, feature: "alerts", subjectId, code: problem, detail: PING_PROBLEMS[problem] });
      return null;
    }
    await clearCodes({ guildId, feature: "alerts", subjectId }, Object.keys(PING_PROBLEMS));
  } catch (error) {
    if (!(error instanceof DiscordApiError)) reportError(error, "discord-servers.alert-ping", { guildId: target.guild_id });
  }
  return target.ping;
}
