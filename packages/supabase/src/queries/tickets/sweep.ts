import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../types/supabase";

type DBClient = SupabaseClient<Database>;

// What the bot's sweeper reads and claims. Every claim here is conditional on
// the ticket still being as it was read, and returns whether it won: two
// sweeper runs (a restart mid-run, an overlapping tick) can't both warn or both
// act on the same ticket.

/** An open ticket as the sweeper sees it: when it was last alive and what has already been done about it. */
export interface SweepTicketRow {
  id: string;
  ticket_number: number;
  channel_id: string;
  opener_discord_user_id: string;
  category: string;
  created_at: string;
  last_message_at: string | null;
  stale_warned_at: string | null;
  /** When the ticket closes by itself, as that reminder said. Null: it didn't say. */
  stale_closes_at: string | null;
  close_request_expires_at: string | null;
}

export async function listOpenTicketsForSweep(client: DBClient, guildId: string): Promise<SweepTicketRow[]> {
  const { data, error } = await client
    .from("discord_tickets")
    .select(
      "id, ticket_number, channel_id, opener_discord_user_id, category, created_at, last_message_at, stale_warned_at, stale_closes_at, close_request_expires_at",
    )
    .eq("guild_id", guildId)
    .eq("status", "open");
  if (error) throw error;
  return data;
}

/**
 * Claims the stale reminder for a ticket, before it is posted. A ticket whose
 * last reminder didn't say when it closes can get one more. False when another
 * run was first, or somebody wrote since.
 */
export async function claimStaleWarning(
  client: DBClient,
  ticket: Pick<SweepTicketRow, "id" | "stale_warned_at">,
  at: Date,
): Promise<boolean> {
  const claim = client
    .from("discord_tickets")
    .update({ stale_warned_at: at.toISOString(), stale_closes_at: null })
    .eq("id", ticket.id)
    .eq("status", "open");
  const { data, error } = await (
    ticket.stale_warned_at === null ? claim.is("stale_warned_at", null) : claim.eq("stale_warned_at", ticket.stale_warned_at)
  ).select("id");
  if (error) throw error;
  return data.length > 0;
}

/** Saves when the ticket closes, as the reminder claimed at `at` said. Only once Discord has that reminder: a ticket closes on nothing else. */
export async function setStaleClosesAt(client: DBClient, ticketId: string, { at, closesAt }: { at: Date; closesAt: Date }): Promise<void> {
  const { error } = await client
    .from("discord_tickets")
    .update({ stale_closes_at: closesAt.toISOString() })
    .eq("id", ticketId)
    .eq("status", "open")
    .eq("stale_warned_at", at.toISOString());
  if (error) throw error;
}

/** Takes a ticket off the stale list without a message, e.g. when staff act on it from the dashboard. */
export async function clearStaleWarning(client: DBClient, ticketId: string): Promise<void> {
  const { error } = await client
    .from("discord_tickets")
    .update({ stale_warned_at: null, stale_closes_at: null })
    .eq("id", ticketId)
    .eq("status", "open");
  if (error) throw error;
}
