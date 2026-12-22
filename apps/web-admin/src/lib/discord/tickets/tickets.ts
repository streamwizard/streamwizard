import type { DiscordTicket } from "@repo/supabase/queries/tickets/tickets";

// Why a ticket ended, for closes no person clicked for. "manual" has a closer
// to show instead, so it has no label here.
export const TICKET_CLOSE_CAUSES: Record<string, string> = {
  channel_deleted: "Channel was deleted",
  member_left: "Opener left the server",
  inactivity: "Went quiet",
  force: "Force closed",
};

/** How a ticket closed, as the list and its "How it closed" filter name it. */
export const TICKET_CLOSE_CODE_LABELS = {
  manual: "Closed by staff",
  inactivity: "Went quiet",
  member_left: "Opener left",
  channel_deleted: "Channel deleted",
  force: "Force closed",
} as const;

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export type TicketTone = "open" | "attention" | "quiet" | "closed";

/** The status dot for each tone, shared by the list and the ticket page. */
export const TICKET_TONE_DOT: Record<TicketTone, string> = {
  open: "bg-emerald-500",
  attention: "bg-amber-500",
  quiet: "border border-muted-foreground/60",
  closed: "border border-muted-foreground/40",
};

export interface TicketState {
  label: string;
  tone: TicketTone;
  hint?: string;
  /** When the hint happened, shown after it. */
  hintAt?: string;
}

/** One word for where a ticket stands, in the order staff care: who's waiting on them first. */
export function ticketState(
  ticket: Pick<DiscordTicket, "status" | "close_requested_at" | "last_message_by_staff" | "stale_warned_at">,
): TicketState {
  if (ticket.status !== "open") return { label: "Closed", tone: "closed" };
  if (ticket.close_requested_at) {
    return { label: "Close requested", tone: "attention", hint: "The opener asked to close it. Accept or reject on the ticket." };
  }
  if (ticket.last_message_by_staff !== true) return { label: "Needs reply", tone: "attention", hint: "The opener wrote last." };
  if (ticket.stale_warned_at) return { label: "Quiet", tone: "quiet", hint: "Reminded", hintAt: ticket.stale_warned_at };
  return { label: "Open", tone: "open" };
}

export const PRIORITY_LABELS: Record<string, string> = { low: "Low", medium: "Medium", high: "High" };

/** Text color for a priority: only High shouts. */
export function priorityClass(priority: string | null): string | undefined {
  if (priority === "high") return "font-medium text-red-600 dark:text-red-400";
  if (priority === "low") return "text-muted-foreground";
  return undefined;
}
