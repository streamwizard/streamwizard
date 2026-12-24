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
 * A down or degraded period ends at the next feed state. A disconnect does
 * not end it (the feed is still down); when no feed state follows, the next
 * connect or reconnect ends it, else the last ingest window (`lastIngestMs`),
 * else it has no length. Never the end of the query range: that would count
 * the minutes after the stream as down.
 */
export function feedPeriods(events: readonly ServerEvent[], lastIngestMs: number | null): FeedPeriod[] {
  const periods: FeedPeriod[] = [];
  events.forEach((e, i) => {
    if (e.tag !== "feed:down" && e.tag !== "feed:degraded") return;
    const rest = events.slice(i + 1);
    const end =
      rest.find((n) => n.kind === "feed")?.timeMs ??
      rest.find((n) => n.tag === "connection:connect" || n.tag === "connection:reconnect")?.timeMs ??
      lastIngestMs ??
      e.timeMs;
    periods.push({ state: e.tag === "feed:down" ? "down" : "degraded", fromMs: e.timeMs, toMs: Math.max(e.timeMs, end) });
  });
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
    add("Feed state", "feed-down", down.length, `Feed down ${down.length}× (${formatDuration(downMs)})`, "Feed never down");
    add("Feed state", "feed-degraded", degraded, `Feed degraded ${degraded}×`, "Feed never degraded");
    add("Sessions", "reconnects", count("connection:reconnect"), plural(count("connection:reconnect"), "reconnect", "reconnects"), "No reconnects");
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
