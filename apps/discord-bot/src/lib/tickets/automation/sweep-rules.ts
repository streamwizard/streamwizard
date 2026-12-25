// The stale sweeper's decisions, with no I/O: given the server's two timers
// and the open tickets, which ones get the reminder now and which ones close.
// Everything about time lives here so it can be tested against a fixed clock.

export interface SweepSettings {
  /** Hours without a person's message before the reminder. Null: never. */
  staleAfterHours: number | null;
  /** Hours after the reminder, still with nobody writing, before the ticket closes. Null: never. The reminder has to say so. */
  autoCloseAfterHours: number | null;
}

export interface SweepCandidate {
  id: string;
  created_at: string;
  last_message_at: string | null;
  stale_warned_at: string | null;
  /** When it closes by itself, as the reminder said. Null: it didn't say. */
  stale_closes_at: string | null;
  /** When a pending close request stops waiting for staff. */
  close_request_expires_at?: string | null;
}

export interface SweepPlan<T extends SweepCandidate> {
  /** Quiet for long enough and not warned yet, or not told yet that it closes. */
  warn: T[];
  /** Told that it closes, that time has passed, and still nobody wrote: close as inactivity. */
  close: T[];
  /** Close requests nobody answered in time: cleared, ticket stays open. */
  expire: T[];
}

const HOUR_MS = 60 * 60 * 1000;
const timeOf = (iso: string) => new Date(iso).getTime();

/** When the ticket was last alive: the last person's message, or its opening. */
export const lastActivityAt = (ticket: SweepCandidate): number => timeOf(ticket.last_message_at ?? ticket.created_at);

/**
 * How many hours after its reminder a ticket closes: what the reminder said, or
 * the setting when that is longer by now. Null while no reminder said that it closes.
 */
export function closeHours(ticket: SweepCandidate, autoCloseAfterHours: number): number | null {
  if (ticket.stale_warned_at === null || ticket.stale_closes_at === null) return null;
  const said = (timeOf(ticket.stale_closes_at) - timeOf(ticket.stale_warned_at)) / HOUR_MS;
  // A time before the reminder is what an earlier one said.
  return said > 0 ? Math.max(said, autoCloseAfterHours) : null;
}

export function selectDueTickets<T extends SweepCandidate>(
  settings: SweepSettings,
  tickets: readonly T[],
  now: Date = new Date(),
): SweepPlan<T> {
  const plan: SweepPlan<T> = { warn: [], close: [], expire: [] };
  for (const ticket of tickets) {
    const expires = ticket.close_request_expires_at ? new Date(ticket.close_request_expires_at).getTime() : null;
    if (expires !== null && expires <= now.getTime()) plan.expire.push(ticket);
  }
  if (!settings.staleAfterHours || settings.staleAfterHours <= 0) return plan;

  const staleBefore = now.getTime() - settings.staleAfterHours * HOUR_MS;
  for (const ticket of tickets) {
    const activity = lastActivityAt(ticket);
    if (ticket.stale_warned_at === null) {
      if (activity <= staleBefore) plan.warn.push(ticket);
      continue;
    }
    if (!settings.autoCloseAfterHours || settings.autoCloseAfterHours <= 0) continue;
    const warnedAt = timeOf(ticket.stale_warned_at);
    // The archive clears the warning on a reply, so activity after it is only
    // seen here when that write was missed; it still means the ticket is alive.
    if (activity > warnedAt) continue;
    const hours = closeHours(ticket, settings.autoCloseAfterHours);
    if (hours === null) {
      if (activity <= staleBefore) plan.warn.push(ticket);
    } else if (warnedAt + hours * HOUR_MS <= now.getTime()) {
      plan.close.push(ticket);
    }
  }
  return plan;
}
