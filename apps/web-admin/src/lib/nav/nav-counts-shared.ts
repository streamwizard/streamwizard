// Client-safe half of nav-counts.ts (that file pulls in the service-role client).

/** The counters next to Tickets, Alerts, Widget review, Workflow review and Reader comments. */
export interface NavCounts {
  /** Open tickets where the opener wrote last. */
  tickets: number;
  /** Firing alerts that aren't silenced. */
  alerts: number;
  /** Widget submissions waiting for a review. */
  widgets: number;
  /** Shared workflows waiting for a review. */
  workflows: number;
  /** Reader comments waiting for approval, and showing ones with an open report. */
  readerComments: number;
}

export const EMPTY_NAV_COUNTS: NavCounts = { tickets: 0, alerts: 0, widgets: 0, workflows: 0, readerComments: 0 };
