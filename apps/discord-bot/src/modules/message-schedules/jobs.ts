import type { Client } from "discord.js";
import { supabase } from "@repo/supabase";
import { claimMessageSchedules, type DiscordMessageSchedule } from "@repo/supabase/queries/discord/servers/message-schedules";
import { startWorkLoop, type WorkLoop } from "@repo/work-loop";
import { reportTimedMessageError } from "@/modules/message-schedules/report";
import { ROUND_MS, sendTimedMessage, type ServerOfSchedule } from "@/modules/message-schedules/send-timed-message";
import { getServerAccess } from "@/modules/servers/access";

// The timed messages of streamers' servers. Every round claims the ones that
// are due. What isn't finished when the bot stops comes back after a minute,
// for this bot or the next one.

/** Per round. Most people pick a whole hour, so they come together. */
const CLAIMED_AT_ONCE = 100;
/** How many are sent at the same moment. A slow server only holds up its own place. */
const SENT_AT_ONCE = 8;
const STOP_MS = 5000;

/** Null when the bot can't post there right now: Discord has an outage in that server, or it was added or ended a moment ago. */
async function findServer(client: Client<true>, guildId: string): Promise<ServerOfSchedule | null> {
  const access = await getServerAccess(guildId);
  const guild = client.guilds.cache.get(guildId);
  return access.kind === "active" && guild?.available ? { guild, userId: access.server.server.user_id } : null;
}

/** One round. */
export async function sendDueMessages(client: Client<true>, signal: AbortSignal): Promise<void> {
  const left = (await claimMessageSchedules(supabase, CLAIMED_AT_ONCE)).values();
  const sendOneByOne = async () => {
    for (const schedule of left) {
      if (signal.aborted) return;
      await sendOnItsOwn(client, schedule);
    }
  };
  await Promise.all(Array.from({ length: SENT_AT_ONCE }, sendOneByOne));
}

/** One that fails doesn't stop the others. Its claim runs out, and then it is tried again. */
async function sendOnItsOwn(client: Client<true>, schedule: DiscordMessageSchedule): Promise<void> {
  try {
    await sendTimedMessage(schedule, await findServer(client, schedule.guild_id));
  } catch (error) {
    reportTimedMessageError(error, schedule.guild_id);
  }
}

let loop: WorkLoop | null = null;

/** Once the bot is connected. A second call does nothing. */
export function startMessageSchedules(client: Client<true>): void {
  loop ??= startWorkLoop({
    intervalMs: ROUND_MS,
    pass: (signal) => sendDueMessages(client, signal),
    onError: (error) => reportTimedMessageError(error),
  });
}

/** Resolves when the messages that were being sent are done. One that Discord holds up longer than 5 seconds is left for the next bot. */
export async function stopMessageSchedules(): Promise<void> {
  const stopped = loop?.stop();
  loop = null;
  if (stopped) await Promise.race([stopped, Bun.sleep(STOP_MS)]);
}
