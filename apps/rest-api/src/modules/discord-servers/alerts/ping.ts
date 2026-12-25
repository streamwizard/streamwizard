import { DiscordApiError, whyPingNotAllowed, type PingRefusal } from "@repo/discord-api";
import type { AlertPing } from "@repo/discord-message/alerts";
import { reportError } from "@repo/sentry";
import { supabase } from "@repo/supabase";
import type { DiscordAlertTarget } from "@repo/supabase/queries/discord/servers/alerts";
import { reportProblem } from "@repo/supabase/queries/discord/servers/problems";
import { getServer } from "@repo/supabase/queries/discord/servers/servers";
import { botUserId } from "@/modules/discord-servers/bot-user";
import { takeTurn } from "@/modules/discord-servers/discord-pace";
import { clearCodes } from "@/modules/discord-servers/posting-problems";

const PING_PROBLEMS: Record<PingRefusal, { code: string; detail: string }> = {
  role_gone: { code: "ping_role_gone", detail: "The role this alert pings was deleted in Discord. Pick another one, or none." },
  adder_may_not: {
    code: "ping_not_allowed",
    detail: "The Discord account that added the bot may not ping everyone in this channel itself, so the alert goes out without the ping. Give that account Mention Everyone there, or pick a role or nobody.",
  },
  bot_may_not: {
    code: "ping_not_allowed",
    detail: "The bot may not ping here. Give it Mention Everyone in this channel, or let everyone mention the role.",
  },
};
const PING_CODES = [...new Set(Object.values(PING_PROBLEMS).map(({ code }) => code))];

/** There was no turn to ask Discord. It says nothing about the ping. */
class NoTurnError extends Error {}

async function beforeAsking(): Promise<void> {
  if (!(await takeTurn("start"))) throw new NoTurnError("No turn to ask Discord");
}

/**
 * Who the alert pings: what the streamer chose, or nobody when the ping isn't
 * allowed, with the reason on the dashboard. Never throws: when Discord can't
 * be asked, the alert goes out without the ping, and nothing is said about it.
 */
export async function pingFor({ id: subjectId, guild_id: guildId, channel_id: channelId, ping }: DiscordAlertTarget): Promise<AlertPing> {
  try {
    if (ping) {
      const addedBy = (await getServer(supabase, guildId))?.added_by_discord_user_id ?? null;
      const refusal = await whyPingNotAllowed({ guildId, channelId, ping, addedBy, botId: botUserId(), beforeAsking });
      if (refusal) {
        await reportProblem(supabase, { guildId, feature: "alerts", subjectId, ...PING_PROBLEMS[refusal] });
        return null;
      }
    }
    await clearCodes({ guildId, feature: "alerts", subjectId }, PING_CODES);
    return ping;
  } catch (error) {
    if (!(error instanceof DiscordApiError || error instanceof NoTurnError)) {
      reportError(error, "discord-servers.alert-ping", { guildId });
    }
    return null;
  }
}
