"use server";

import type { z } from "zod";
import { supabaseAdmin } from "@repo/supabase/next/admin";
import { getTicketSettings } from "@repo/supabase/queries/tickets/tickets";
import { toStoredTexts } from "@/lib/discord/tickets/texts";
import { ticketClosingSchema } from "@/schemas/discord/tickets";
import { type DiscordActionResult, discordServerAction } from "@/server/discord/servers/action";
import { saveTicketSettings } from "@/server/discord/tickets/save-settings";

/** Saves who closes a ticket, when one closes by itself, and what the bot says around it. */
export async function saveDiscordTicketClosing(input: z.input<typeof ticketClosingSchema>): Promise<DiscordActionResult<{ botKnows: boolean }>> {
  return discordServerAction(
    input,
    { schema: ticketClosingSchema, tag: "discord.tickets-closing", failed: "Couldn't save that. Try again in a minute." },
    async (_, { guildId, texts, ...closing }) => {
      const saved = await getTicketSettings(supabaseAdmin, guildId);
      return saveTicketSettings(guildId, {
        close_mode: closing.closeMode,
        close_request_hours: closing.questionHours,
        stale_after_hours: closing.remindAfterHours,
        // It counts from the reminder.
        auto_close_after_hours: closing.remindAfterHours === null ? null : closing.closeAfterHours,
        close_on_member_leave: closing.closeWhenMemberLeaves,
        dm_on_close: closing.sendCopy,
        messages: toStoredTexts(saved?.messages, texts),
      });
    },
  );
}
