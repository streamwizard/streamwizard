import type { Guild } from "discord.js";
import { reportError } from "@repo/sentry";
import { supabase } from "@repo/supabase";
import { listOpenTicketRefs } from "@repo/supabase/queries/tickets/archive";
import { findMember } from "@/lib/find-member";
import { serialized } from "@/lib/serialized";
import { closeTicketsOfDepartedMember } from "@/lib/tickets/close/close";
import { getTicketConfig } from "@/lib/tickets/config";
import { mayFinish, readServerAccess } from "@/modules/servers/access";

// Whoever opened a ticket and left can't answer in it anymore. Servers that
// turned "close when the opener leaves" on get those tickets saved and closed.

/** Somebody left. */
export async function ticketOpenerLeft(guild: Guild, userId: string): Promise<void> {
  if (mayFinish(await readServerAccess(guild.id))) await closeTicketsOfDepartedMember(guild, userId);
}

/** Whoever left while the bot was away was never told to it, so this asks Discord for each opener. One server at a time: after an outage they all come back at once. */
export const closeTicketsOfMissedLeavers = (guild: Guild): Promise<void> =>
  serialized("tickets:missed-leaves", async () => {
    if (!mayFinish(await readServerAccess(guild.id))) return;
    if (!(await getTicketConfig(guild.id)).settings?.close_on_member_leave) return;
    const refs = await listOpenTicketRefs(supabase, guild.id);
    for (const openerId of new Set([...refs.values()].map((ref) => ref.openerId))) {
      // They deleted their data, so nobody knows whether they are still here.
      if (openerId === "deleted") continue;
      try {
        if (!(await findMember(guild, openerId))) await closeTicketsOfDepartedMember(guild, openerId);
      } catch (error) {
        reportError(error, "discord-bot tickets: look for the opener", { guildId: guild.id });
      }
    }
  });
