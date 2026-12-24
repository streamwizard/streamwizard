"use server";

import type { z } from "zod";
import { supabaseAdmin } from "@repo/supabase/next/admin";
import { getTicketSettings } from "@repo/supabase/queries/tickets/tickets";
import { NO_DAYS, toStoredHours } from "@/lib/discord/tickets/hours";
import { toStoredTexts } from "@/lib/discord/tickets/texts";
import { ticketHoursSchema } from "@/schemas/discord/tickets";
import { type DiscordActionResult, discordServerAction } from "@/server/discord/servers/action";
import { saveTicketSettings } from "@/server/discord/tickets/save-settings";

/** Saves when the team is there, and what people read when it isn't. */
export async function saveDiscordTicketHours(input: z.input<typeof ticketHoursSchema>): Promise<DiscordActionResult<{ botKnows: boolean }>> {
  return discordServerAction(
    input,
    { schema: ticketHoursSchema, tag: "discord.tickets-hours", failed: "Couldn't save that. Try again in a minute." },
    async (_, { guildId, enabled, timeZone, days, notice }) => {
      const saved = await getTicketSettings(supabaseAdmin, guildId);
      return saveTicketSettings(guildId, {
        // Without a single time the bot never says that somebody is away.
        working_hours: toStoredHours(timeZone, enabled ? days : NO_DAYS),
        messages: toStoredTexts(saved?.messages, { workingHoursNotice: notice }),
      });
    },
  );
}
