import { supabase } from "@repo/supabase";
import { failScheduleRun, type DiscordMessageSchedule } from "@repo/supabase/queries/discord/servers/message-schedules";
import { clearProblems, listProblems, reportProblem } from "@repo/supabase/queries/discord/servers/problems";

/**
 * Why a timed message didn't go out, by its code in discord_server_problems
 * (feature "messages", about one schedule):
 *   channel_gone        deleted, or not a channel for messages
 *   missing_permission  the bot may not post there
 *   design              the message can't be sent as it is saved
 *   message_refused     Discord didn't take it
 *   not_sent            no answer from Discord for 3 minutes, or the bot stopped halfway
 */
export type TimedMessageProblem = "channel_gone" | "missing_permission" | "design" | "message_refused" | "not_sent";

/** What fits in the database, for both places it is saved in. */
const DETAIL_MAX = 500;

/** Takes away what was wrong with a timed message, except what still is. */
export async function clearOldProblems({ guild_id: guildId, id: subjectId }: DiscordMessageSchedule, except?: TimedMessageProblem): Promise<void> {
  for (const { feature, subject_id, code } of await listProblems(supabase, guildId)) {
    if (feature === "messages" && subject_id === subjectId && code !== except) {
      await clearProblems(supabase, { guildId, feature, subjectId, code });
    }
  }
}

/** Not this time: on to the next moment, and the dashboard says why. `detail` is what the streamer can do about it. */
export async function giveUpRun(schedule: DiscordMessageSchedule, code: TimedMessageProblem, detail: string): Promise<void> {
  const reason = detail.slice(0, DETAIL_MAX);
  await failScheduleRun(supabase, schedule, reason);
  await reportProblem(supabase, { guildId: schedule.guild_id, feature: "messages", subjectId: schedule.id, code, detail: reason });
  await clearOldProblems(schedule, code);
}
