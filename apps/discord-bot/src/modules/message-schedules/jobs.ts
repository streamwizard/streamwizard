import { supabase } from "@repo/supabase";
import { claimMessageSchedules } from "@repo/supabase/queries/discord/servers/message-schedules";
import { reportTimedMessageError } from "@/modules/message-schedules/report";
import { ROUND_MS, sendTimedMessage } from "@/modules/message-schedules/send-timed-message";
import { createDuePosts, findPostingServer } from "@/modules/servers/due-posts";

/** Per round. Most people pick a whole hour, so they come together. */
const CLAIMED_AT_ONCE = 100;

/** The timed messages of streamers' servers. */
export const {
  sendDue: sendDueMessages,
  start: startMessageSchedules,
  stop: stopMessageSchedules,
} = createDuePosts({
  roundMs: ROUND_MS,
  claim: () => claimMessageSchedules(supabase, CLAIMED_AT_ONCE),
  async send(client, schedule) {
    const found = await findPostingServer(client, schedule.guild_id);
    await sendTimedMessage(schedule, found && { guild: found.guild, userId: found.server.server.user_id });
  },
  report: reportTimedMessageError,
});
