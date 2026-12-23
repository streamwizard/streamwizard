import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../types/supabase";

type DBClient = SupabaseClient<Database>;

// The copies of a ticket's images in the bucket. The bot writes them while the
// ticket is open; the 12-month purge deletes the messages that list them, so
// rest-api deletes the ticket's whole folder afterwards and stamps the ticket.

/** A purged ticket whose image copies are still in the bucket. */
export interface TicketWithFilesToPurge {
  id: string;
  guild_id: string;
}

/** The folder that holds every image copied from one ticket. Ends in a slash, so one ticket's id never matches another's. */
export function ticketFilesPrefix(guildId: string, ticketId: string): string {
  return `discord-tickets/${guildId}/${ticketId}/`;
}

/** Tickets whose transcript is purged and whose files are not yet deleted, the longest-waiting first. */
export async function listTicketsWithFilesToPurge(client: DBClient, limit: number): Promise<TicketWithFilesToPurge[]> {
  const { data, error } = await client
    .from("discord_tickets")
    .select("id, guild_id")
    .not("transcript_purged_at", "is", null)
    .is("transcript_files_purged_at", null)
    .order("transcript_purged_at")
    .order("id")
    .limit(limit);
  if (error) throw error;
  return data;
}

/** Records that the ticket's files are gone. Only a purged ticket can be stamped, and only once. */
export async function markTicketFilesPurged(client: DBClient, ticketId: string, at = new Date()): Promise<void> {
  const { error } = await client
    .from("discord_tickets")
    .update({ transcript_files_purged_at: at.toISOString() })
    .eq("id", ticketId)
    .not("transcript_purged_at", "is", null)
    .is("transcript_files_purged_at", null);
  if (error) throw error;
}
