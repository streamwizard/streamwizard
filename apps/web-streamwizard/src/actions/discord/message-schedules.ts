"use server";

import type { z } from "zod";
import { parseBuiltMessage } from "@repo/discord-message";
import { supabaseAdmin } from "@repo/supabase/next/admin";
import {
  createMessageSchedule,
  deleteMessageSchedule,
  getMessageSchedule,
  type SavedMessageSchedule,
  updateMessageSchedule,
} from "@repo/supabase/queries/discord/servers/message-schedules";
import { clearProblems } from "@repo/supabase/queries/discord/servers/problems";
import { ActionError } from "@/lib/action-error";
import type { Refusal } from "@/lib/discord/messages/refusal";
import { firstRun, isSameTiming, type MessageTiming, timingOf } from "@/lib/discord/messages/timing";
import { oneMessageSchema, saveMessageScheduleSchema, switchMessageScheduleSchema } from "@/schemas/discord/messages";
import { refuseChannel, refusePosting } from "@/server/discord/messages/checks";
import { getMessage, MESSAGE_GONE, revalidateMessages } from "@/server/discord/messages/rows";
import { type DiscordActionResult, discordServerAction } from "@/server/discord/servers/action";
import type { ActiveServer } from "@/server/discord/servers/page";

const SCHEDULE_GONE = "That time was deleted. Reload the page.";
const PASSED: Refusal = { field: "timing", text: "That moment has passed. Pick a later one." };

async function getSchedule(guildId: string, id: string) {
  const schedule = await getMessageSchedule(supabaseAdmin, guildId, id);
  if (!schedule) throw new ActionError(SCHEDULE_GONE);
  return schedule;
}

/** Whether the message can go out by itself, in this channel. A channel that is kept isn't asked about again: null. */
async function refuseTimed(active: ActiveServer, messageId: string, newChannelId: string | null): Promise<Refusal | null> {
  const row = await getMessage(active.server.guild_id, messageId);
  const refused = await refusePosting(active, row);
  const message = parseBuiltMessage(row.draft);
  if (refused || !message || !newChannelId) return refused;
  return refuseChannel(active.server, newChannelId, message);
}

/** What was wrong with it was about how it was before. If it still is, the next run says so again. */
async function finish(saved: SavedMessageSchedule, guildId: string): Promise<{ refused: Refusal | null }> {
  if ("refused" in saved) {
    if (saved.refused === "in_the_past") return { refused: PASSED };
    throw new ActionError(saved.refused === "gone" ? SCHEDULE_GONE : MESSAGE_GONE);
  }
  await clearProblems(supabaseAdmin, { guildId, feature: "messages", subjectId: saved.schedule.id });
  revalidateMessages(guildId);
  return { refused: null };
}

/** When a message goes out by itself: a new time, or a change to one. The bot looks for what is due by itself. */
export async function saveDiscordMessageSchedule(
  input: z.input<typeof saveMessageScheduleSchema>,
): Promise<DiscordActionResult<{ refused: Refusal | null }>> {
  return discordServerAction(
    input,
    { schema: saveMessageScheduleSchema, tag: "discord.message-schedules.save", failed: "Couldn't save when it goes out. Try again in a minute." },
    async (active, { guildId, id, messageId, channelId, timing, deletePrevious }) => {
      const current = id === null ? null : await getSchedule(guildId, id);
      if (current && current.message_id !== messageId) throw new ActionError(SCHEDULE_GONE);

      const refused = await refuseTimed(active, messageId, channelId === current?.channel_id ? null : channelId);
      if (refused) return { refused };

      const nextRun = nextRunFor(timing, current);
      if (!nextRun) return { refused: PASSED };
      const values = {
        channel_id: channelId,
        every_minutes: timing.everyMinutes,
        timezone: timing.timeZone,
        next_run_at: nextRun,
        delete_previous: deletePrevious,
      };
      const saved = current
        ? await updateMessageSchedule(supabaseAdmin, guildId, current.id, values)
        : await createMessageSchedule(supabaseAdmin, guildId, { ...values, message_id: messageId, enabled: true });
      return finish(saved, guildId);
    },
  );
}

/** Unchanged, the next moment stays where it is: every two weeks doesn't jump to this week. Null: once, and that moment has passed. */
function nextRunFor(timing: MessageTiming, current: Parameters<typeof timingOf>[0] | null): string | null {
  const hasPassed = timing.everyMinutes === null && current !== null && Date.parse(current.next_run_at) <= Date.now();
  if (current && !hasPassed && isSameTiming(timingOf(current), timing)) return current.next_run_at;
  return firstRun(timing)?.toISOString() ?? null;
}

/** On or off. On again, it starts at its first moment from now: what it missed isn't sent. */
export async function switchDiscordMessageSchedule(
  input: z.input<typeof switchMessageScheduleSchema>,
): Promise<DiscordActionResult<{ refused: Refusal | null }>> {
  return discordServerAction(
    input,
    { schema: switchMessageScheduleSchema, tag: "discord.message-schedules.switch", failed: "Couldn't change that. Try again in a minute." },
    async (active, { guildId, id, enabled }) => {
      if (enabled) {
        const schedule = await getSchedule(guildId, id);
        const refused = await refuseTimed(active, schedule.message_id, schedule.channel_id);
        if (refused) return { refused };
      }
      return finish(await updateMessageSchedule(supabaseAdmin, guildId, id, { enabled }), guildId);
    },
  );
}

/** Stops sending it at that time. What it posted stays in Discord. */
export async function deleteDiscordMessageSchedule(input: z.input<typeof oneMessageSchema>): Promise<DiscordActionResult> {
  return discordServerAction(
    input,
    { schema: oneMessageSchema, tag: "discord.message-schedules.delete", failed: "Couldn't delete that time. Try again in a minute." },
    async (_active, { guildId, id }) => {
      await deleteMessageSchedule(supabaseAdmin, guildId, id);
      revalidateMessages(guildId);
      return {};
    },
  );
}
