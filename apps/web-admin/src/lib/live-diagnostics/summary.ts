import { GAP_WINDOWS, WINDOW_MS } from "@/lib/live-diagnostics/chart-gaps";
import type { PhoneEvent } from "@/lib/live-diagnostics/phone-events";
import type { ServerEvent } from "@/lib/live-diagnostics/server-events";

// "What happened" on the bundle page: counts from the server events and the
// phone files, and the marks the charts draw (feed down or degraded periods,
// switches). Every count says what it is in words.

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
  /** The event's title, for the chart tooltip. */
  title: string;
  problem: boolean;
}

/**
 * The down and degraded periods in the feed state per 10 s window (oldest
 * first, `time` is where a window starts). A period ends at the next window with
 * another state. When the windows stop the stream was over, so it ends there: the
 * time until the next stream isn't down time. Only when the phone came back to the
 * same live session was the feed down all that time.
 */
export function feedPeriods(windows: readonly { time: string; state: string }[], events: readonly ServerEvent[]): FeedPeriod[] {
  const reconnects = events.filter((e) => e.tag === "connection:reconnect").map((e) => e.timeMs);
  const periods: FeedPeriod[] = [];
  let open: FeedPeriod | null = null;
  let previous = 0;
  for (const { time, state } of windows) {
    const t = Date.parse(time);
    const stopped = t - previous > GAP_WINDOWS * WINDOW_MS && !reconnects.some((r) => r >= previous && r < t + WINDOW_MS);
    if (open && !stopped) open.toMs = state === open.state ? t + WINDOW_MS : t;
    if (open && (stopped || state !== open.state)) open = null;
    if (!open && (state === "down" || state === "degraded")) {
      open = { state, fromMs: t, toMs: t + WINDOW_MS };
      periods.push(open);
    }
    previous = t;
  }
  return periods;
}

export function switchMarks(events: readonly ServerEvent[]): SwitchMark[] {
  return events
    .filter((e) => e.kind === "switch")
    .map((e) => ({ timeMs: e.timeMs, title: e.title, problem: e.problem }));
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
  /** Events per tag and feed periods, from every server event; null: the server side could not be loaded. */
  server: { tagCounts: Readonly<Record<string, number>>; feed: readonly FeedPeriod[] } | null;
  phone: readonly PhoneEvent[];
  appCrashes: number;
  /** Names of the sources that weren't read ("Feed state", "event log"): nothing counted there doesn't mean nothing happened. */
  unread: readonly string[];
}

export function buildSummary({ server, phone, appCrashes, unread }: SummaryInput): SummaryItem[] {
  const items: SummaryItem[] = [];
  const add = (source: string, key: string, n: number, problemText: string, fineText: string) => {
    if (n > 0 || !unread.includes(source)) items.push({ key, text: n > 0 ? problemText : fineText, problem: n > 0 });
  };

  if (server) {
    const tags = Object.entries(server.tagCounts);
    const count = (tag: string) => server.tagCounts[tag] ?? 0;
    const sum = (match: (tag: string) => boolean) => tags.reduce((n, [tag, c]) => (match(tag) ? n + c : n), 0);
    const down = server.feed.filter((p) => p.state === "down");
    const downMs = down.reduce((total, p) => total + p.toMs - p.fromMs, 0);
    const degraded = server.feed.filter((p) => p.state === "degraded").length;
    add("Feed state", "feed-down", down.length, `Feed down ${down.length}× (about ${formatDuration(downMs)})`, "Feed never down");
    add("Feed state", "feed-degraded", degraded, `Feed degraded ${degraded}×`, "Feed never degraded");
    add("Sessions", "reconnects", count("connection:reconnect"), plural(count("connection:reconnect"), "reconnect", "reconnects"), "No reconnects");
    add("Sessions", "revoked", count("session:revoked"), plural(count("session:revoked"), "session revoked", "sessions revoked"), "No revoked sessions");
    add("Scene switches", "skipped", count("switch:skipped"), plural(count("switch:skipped"), "switch skipped", "switches skipped"), "No skipped switches");
    add("Scene switches", "failed", count("switch:failed"), plural(count("switch:failed"), "failed switch", "failed switches"), "No failed switches");
    const api = sum((tag) => tag.startsWith("api:"));
    add("API errors", "api", api, plural(api, "API error", "API errors"), "No API errors");
    // Every Cloud OBS event but an automatic restart is a problem (server-events.ts).
    const obs = sum((tag) => tag.startsWith("obs:") && tag !== "obs:auto_restarted");
    add("OBS events", "obs", obs, plural(obs, "Cloud OBS problem", "Cloud OBS problems"), "No Cloud OBS problems");
  }
  add("exit reasons", "crashes", appCrashes, `${plural(appCrashes, "app crash", "app crashes")} during this time`, "No app crashes during this time");
  const phoneErrors = phone.filter((p) => p.problem).length;
  add("event log", "phone-errors", phoneErrors, plural(phoneErrors, "phone error", "phone errors"), "No phone errors");
  // Problems first; the sort is stable, so each group keeps its order.
  return items.sort((a, b) => Number(b.problem) - Number(a.problem));
}
