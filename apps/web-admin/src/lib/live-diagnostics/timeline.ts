import type { PhoneEvent } from "@/lib/live-diagnostics/phone-events";
import type { ServerEvent, ServerEventKind } from "@/lib/live-diagnostics/server-events";

// One timeline for the bundle page (SWIRL-506): the server events and the
// kept phone event-log lines, oldest first, with filter chips.

export type TimelineSource = "phone" | "ingest" | "switcher" | "obs" | "api";
export type TimelineGroup = "switches" | "sessions" | "api" | "obs" | "phone";
export type TimelineFilter = "problems" | TimelineGroup;

export interface TimelineItem {
  timeMs: number;
  source: TimelineSource;
  group: TimelineGroup;
  title: string;
  detail: string | null;
  problem: boolean;
  sessionId: string | null;
}

export const TIMELINE_FILTERS: { value: TimelineFilter; label: string }[] = [
  { value: "problems", label: "Problems" },
  { value: "switches", label: "Switches" },
  { value: "sessions", label: "Sessions" },
  { value: "api", label: "API" },
  { value: "obs", label: "OBS" },
  { value: "phone", label: "Phone" },
];

// Sessions are made by the rest-api; the feed state comes from the ingest.
const FROM_KIND: Record<ServerEventKind, [TimelineSource, TimelineGroup]> = {
  session: ["api", "sessions"],
  connection: ["ingest", "sessions"],
  feed: ["ingest", "sessions"],
  switch: ["switcher", "switches"],
  obs: ["obs", "obs"],
  api: ["api", "api"],
};

export function buildTimeline(events: readonly ServerEvent[], phone: readonly PhoneEvent[]): TimelineItem[] {
  const items: TimelineItem[] = [
    ...events.map((e) => {
      const [source, group] = FROM_KIND[e.kind];
      return { timeMs: e.timeMs, source, group, title: e.title, detail: e.detail, problem: e.problem, sessionId: e.sessionId };
    }),
    ...phone.map((p) => ({ timeMs: p.timeMs, source: "phone" as const, group: "phone" as const, title: p.text, detail: null, problem: p.problem, sessionId: null })),
  ];
  return items.sort((a, b) => a.timeMs - b.timeMs);
}

const matches = (item: TimelineItem, filter: TimelineFilter) => (filter === "problems" ? item.problem : item.group === filter);

/** The items of any active chip; every item when none is active. */
export function filterTimeline(items: readonly TimelineItem[], active: ReadonlySet<TimelineFilter>): TimelineItem[] {
  return active.size === 0 ? [...items] : items.filter((item) => [...active].some((f) => matches(item, f)));
}

export function filterCounts(items: readonly TimelineItem[]): Record<TimelineFilter, number> {
  const counts = Object.fromEntries(TIMELINE_FILTERS.map((f) => [f.value, 0])) as Record<TimelineFilter, number>;
  for (const item of items) {
    counts[item.group]++;
    if (item.problem) counts.problems++;
  }
  return counts;
}

/** "Problems" when there are any, else everything. */
export const defaultFilters = (items: readonly TimelineItem[]): Set<TimelineFilter> => new Set(items.some((i) => i.problem) ? ["problems"] : []);
