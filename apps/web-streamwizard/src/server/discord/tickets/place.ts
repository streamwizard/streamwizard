import "server-only";

import type { DiscordServer } from "@repo/supabase/queries/discord/servers/servers";
import { checkChannel } from "@/server/discord/servers/checked-ids";
import { makeChannel } from "@/server/discord/servers/make-channel";

/**
 * The Discord category the ticket channels go in: the picked one, checked when
 * it isn't what was saved, or a new one when they picked none. Only the bot sees
 * a new one: each ticket's channel then lets in who it is for.
 */
export async function placeForTickets(server: DiscordServer, picked: string | null, saved: string | null): Promise<string> {
  if (picked === null) {
    return makeChannel(server.guild_id, { name: "Tickets", kind: "category", closed: "to_read", reason: "Tickets, set up in the StreamWizard dashboard" });
  }
  if (picked !== saved) await checkChannel(server, picked, ["category"]);
  return picked;
}
