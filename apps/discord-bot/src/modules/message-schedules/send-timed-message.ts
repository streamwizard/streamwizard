import type { Guild } from "discord.js";
import { discordNonce } from "@repo/discord-api/nonce";
import { parseBuiltMessage, type BuiltMessage } from "@repo/discord-message";
import { supabase } from "@repo/supabase";
import { getBuiltMessage } from "@repo/supabase/queries/discord/built-messages";
import {
  finishScheduleRun,
  mayRetryScheduleRun,
  retryScheduleRun,
  type DiscordMessageSchedule,
} from "@repo/supabase/queries/discord/servers/message-schedules";
import { BuiltMessageError, BuiltMessageSendError, publishBuiltMessage } from "@/lib/built-message";
import type { MessageChannel } from "@/lib/channel-checks";
import { clearOldProblems, giveUpRun, type TimedMessageProblem } from "@/modules/message-schedules/problems";
import { reportTimedMessageError } from "@/modules/message-schedules/report";
import { deletePosts } from "@/modules/messages/delete-posts";
import { fillMessage } from "@/modules/messages/fill-message";
import { mediaBaseOf, readMessageFacts, serverPictures } from "@/modules/messages/message-facts";
import { checkPostChannel } from "@/modules/messages/post-channel";
import { sendOnce } from "@/modules/messages/send-once";
import { postProblem } from "@/modules/welcome/post-place";

// One run of a timed message, claimed in the database by the caller. It sends
// the message as it is saved at that moment. Whatever comes of it is written
// in the schedule's row before this returns; when it throws, the claim runs
// out after a minute and the run is tried again.

/** The wait between two rounds, so also until a run that failed is tried again. */
export const ROUND_MS = 20_000;

/** What the row can hold. The oldest ones go. */
const LAST_MESSAGES_MAX = 50;

/** For the streamer, when Discord didn't take the message. */
const NOT_SENT: Record<Exclude<TimedMessageProblem, "design">, string> = {
  channel_gone: "That channel is gone. Pick another one.",
  missing_permission: "Discord doesn't let the bot post in that channel. Check its permissions there.",
  message_refused: "Discord didn't take this message. Check its links and images, then save it again.",
  not_sent: "Discord had trouble for 3 minutes, so this message wasn't sent.",
};

export interface ServerOfSchedule {
  guild: Guild;
  /** The account the server belongs to. */
  userId: string;
}

/**
 * Sends the message of a claimed schedule. `server` is null when the bot can't
 * post in it right now: Discord has an outage there, or it is being added.
 */
export async function sendTimedMessage(schedule: DiscordMessageSchedule, server: ServerOfSchedule | null): Promise<void> {
  if (!mayRetryScheduleRun(schedule)) {
    return giveUpRun(schedule, "not_sent", "Discord didn't confirm this message for 3 minutes, so it may be missing. Check the channel.");
  }
  if (!server) return retryScheduleRun(supabase, schedule);

  const row = await getBuiltMessage(supabase, schedule.guild_id, schedule.message_id);
  // Deleted just now, and the schedule with it.
  if (!row) return;
  const design = parseBuiltMessage(row.draft);
  if (!design) return giveUpRun(schedule, "design", "The bot can't read this message. Open it, check it and save it again.");

  try {
    const place = await checkPostChannel(server.guild, schedule.channel_id, design);
    if ("problem" in place) return await giveUpRun(schedule, place.problem, place.error);
    const sent = await post(schedule, server, place.channel, design);
    if (sent instanceof BuiltMessageSendError) await handleSendError(schedule, place.channel, sent);
    else await finish(schedule, place.channel, sent.messageIds);
  } catch (error) {
    if (!(error instanceof BuiltMessageError)) throw error;
    await giveUpRun(schedule, "design", error.message);
  }
}

/** The same run always gives the same nonces, so a second try gets back what the first one posted. */
async function post(schedule: DiscordMessageSchedule, { guild, userId }: ServerOfSchedule, channel: MessageChannel, design: BuiltMessage) {
  const message = fillMessage(design, await readMessageFacts(guild, userId));
  return publishBuiltMessage({
    channel: sendOnce(channel, (index) => discordNonce("messages.timed", schedule.id, schedule.next_run_at, String(index))),
    message,
    values: {},
    pictures: serverPictures(guild),
    allowedUploadBase: mediaBaseOf(userId),
  }).catch((error: unknown) => {
    if (error instanceof BuiltMessageSendError) return error;
    throw error;
  });
}

async function handleSendError(schedule: DiscordMessageSchedule, channel: MessageChannel, { cause, messageIds }: BuiltMessageSendError): Promise<void> {
  const problem = postProblem(cause);
  const hasTimeLeft = mayRetryScheduleRun(schedule, new Date(Date.now() + ROUND_MS));
  if (!problem && hasTimeLeft) return retryScheduleRun(supabase, schedule);

  // The bot is fine with these two: they are the streamer's to fix.
  if (problem !== "channel_gone" && problem !== "missing_permission") reportTimedMessageError(cause, schedule.guild_id);
  // Nobody finishes this one, and half a message is worse than none.
  const { error } = await deletePosts(channel, messageIds);
  if (error) reportTimedMessageError(error, schedule.guild_id);
  await giveUpRun(schedule, problem ?? "not_sent", NOT_SENT[problem ?? "not_sent"]);
}

async function finish(schedule: DiscordMessageSchedule, channel: MessageChannel, messageIds: string[]): Promise<void> {
  // After a crash the row can name the messages of this very run already.
  const previous = schedule.last_message_ids.filter((id) => !messageIds.includes(id));
  const { left, error } = schedule.delete_previous ? await deletePosts(channel, previous) : { left: [], error: null };
  if (error) reportTimedMessageError(error, schedule.guild_id);
  // What couldn't be deleted now goes with the next one.
  await finishScheduleRun(supabase, schedule, [...left, ...messageIds].slice(-LAST_MESSAGES_MAX));
  await clearOldProblems(schedule);
}
