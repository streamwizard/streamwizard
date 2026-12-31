import type { DiscordTicket } from "@repo/supabase/queries/tickets/tickets";

/** The opener deleted their account: the ticket stays, without their Discord id. */
export const isOpenerDeleted = (ticket: Pick<DiscordTicket, "opener_discord_user_id">): boolean => ticket.opener_discord_user_id === "deleted";

/** The opener in a message, as a mention for as long as there is somebody to mention. */
export const openerMention = (ticket: Pick<DiscordTicket, "opener_discord_user_id" | "opener_name">): string =>
  isOpenerDeleted(ticket) ? (ticket.opener_name ?? "there") : `<@${ticket.opener_discord_user_id}>`;
