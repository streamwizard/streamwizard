import type { GuildMember } from "discord.js";
import { trackServer } from "@repo/posthog/server";
import type { DiscordTicket, DiscordTicketEventType } from "@repo/supabase/queries/tickets/tickets";

/** Who ended the ticket: the opener, staff, or nobody (inactivity, the opener left, the channel was deleted). */
export function closedBy(ticket: DiscordTicket, actor: GuildMember | null): "opener" | "staff" | "system" {
  if (!actor) return "system";
  return actor.id === ticket.opener_discord_user_id ? "opener" : "staff";
}

/**
 * Sends a ticket moment to PostHog on the opener's StreamWizard account, so
 * the ticket sits next to their replays and events there. Openers without a
 * linked account are skipped: their Discord id has no place in our analytics.
 * Never the subject, description or messages. trackServer never throws.
 */
export function trackTicketEvent(
  ticket: DiscordTicket,
  type: DiscordTicketEventType,
  actor: GuildMember | null,
  detail: Record<string, unknown> = {},
): void {
  const userId = ticket.opener_user_id;
  if (!userId) return;
  const base = { ticket_number: ticket.ticket_number, category: ticket.category };

  if (type === "opened") {
    trackServer(userId, "support_ticket_opened", {
      ...base,
      product: ticket.product,
      opened_by_staff: !!actor && actor.id !== ticket.opener_discord_user_id,
    });
  } else if (type === "closed") {
    trackServer(userId, "support_ticket_closed", {
      ...base,
      product: ticket.product,
      close_code: ticket.close_code,
      closed_by: closedBy(ticket, actor),
      claimed: !!ticket.claimed_by_discord_user_id,
      duration_seconds: Math.max(0, Math.round((Date.now() - new Date(ticket.created_at).getTime()) / 1000)),
      message_count: ticket.transcript_message_count,
    });
  } else if (type === "feedback_submitted" && typeof detail.rating === "number" && !("comment" in detail)) {
    // The comment arrives later as a second feedback_submitted; only the rating is sent, once.
    trackServer(userId, "support_ticket_rated", { ...base, rating: detail.rating });
  }
}
