import type { PhoneEvent } from "@/lib/live-diagnostics/phone-events";
import type { ServerEvent } from "@/lib/live-diagnostics/server-events";

// "What happened" on the bundle page (SWIRL-506): counts from the server
// events and the phone files, and the marks the charts draw (feed down or
// degraded periods, switches). Every count says what it is in words.

export interface SummaryItem {
  key: string;
  text: string;
  problem: boolean;
}

export interface FeedPeriod {
  state: "down" | "degraded";
  fromMs: number;
  toMs: number;
}

export interface SwitchMark {
  timeMs: number;
  /** One short word for the chart: "switch", "skipped", "failed". */
  label: string;
  problem: boolean;
}

/** A period ends at the next feed state, else when the session or connection ends, else at `endMs`. */
export function feedPeriods(events: readonly ServerEvent[], endMs: number): FeedPeriod[] {
  const periods: FeedPeriod[] = [];
  let open: { state: FeedPeriod["state"]; fromMs: number } | null = null;
  for (const e of events) {
    const ends = e.kind === "feed" || e.tag === "session:end" || e.tag === "connection:disconnect";
    if (open && ends) {
      periods.push({ ...open, toMs: e.timeMs });
      open = null;
    }
    if (e.tag === "feed:down" || e.tag === "feed:degraded") open = { state: e.tag === "feed:down" ? "down" : "degraded", fromMs: e.timeMs };
  }
  if (open) periods.push({ ...open, toMs: Math.max(open.fromMs, endMs) });
  return periods;
}

export function switchMarks(events: readonly ServerEvent[]): SwitchMark[] {
  return events
    .filter((e) => e.kind === "switch")
    .map((e) => {
      const outcome = e.tag.slice("switch:".length);
      return { timeMs: e.timeMs, label: outcome === "skipped" || outcome === "failed" ? outcome : "switch", problem: e.problem };
    });
}

/** "25 s", "3 min 5 s", "1 h 2 min". */
export function formatDuration(ms: number): string {
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s} s`;
  if (s < 3600) return `${Math.floor(s / 60)} min${s % 60 ? ` ${s % 60} s` : ""}`;
  const m = Math.floor(s / 60);
  return `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ""}`;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export interface SummaryInput {
  /** null: the server side could not be loaded, so its counts are left out. */
  events: readonly ServerEvent[] | null;
  feed: readonly FeedPeriod[];
  phone: readonly PhoneEvent[];
  appCrashes: number;
}

export function buildSummary({ events, feed, phone, appCrashes }: SummaryInput): SummaryItem[] {
  const items: SummaryItem[] = [];
  const add = (key: string, n: number, problemText: string, fineText: string) => items.push({ key, text: n > 0 ? problemText : fineText, problem: n > 0 });

  if (events) {
    const count = (tag: string) => events.filter((e) => e.tag === tag).length;
    const down = feed.filter((p) => p.state === "down");
    const downMs = down.reduce((sum, p) => sum + p.toMs - p.fromMs, 0);
    const degraded = feed.filter((p) => p.state === "degraded").length;
    add("feed-down", down.length, `Feed down ${down.length}× (${formatDuration(downMs)})`, "Feed never down");
    add("feed-degraded", degraded, `Feed degraded ${degraded}×`, "Feed never degraded");
    add("reconnects", count("connection:reconnect"), plural(count("connection:reconnect"), "reconnect", "reconnects"), "No reconnects");
    add("skipped", count("switch:skipped"), plural(count("switch:skipped"), "switch skipped", "switches skipped"), "No skipped switches");
    add("failed", count("switch:failed"), plural(count("switch:failed"), "failed switch", "failed switches"), "No failed switches");
    const api = events.filter((e) => e.kind === "api").length;
    add("api", api, plural(api, "API error", "API errors"), "No API errors");
    const obs = events.filter((e) => e.kind === "obs" && e.problem).length;
    add("obs", obs, plural(obs, "Cloud OBS problem", "Cloud OBS problems"), "No Cloud OBS problems");
  }
  add("crashes", appCrashes, plural(appCrashes, "app crash", "app crashes"), "No app crashes");
  const phoneErrors = phone.filter((p) => p.problem).length;
  add("phone-errors", phoneErrors, plural(phoneErrors, "phone error", "phone errors"), "No phone errors");
  // Problems first; the sort is stable, so each group keeps its order.
  return items.sort((a, b) => Number(b.problem) - Number(a.problem));
}
