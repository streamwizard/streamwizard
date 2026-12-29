import type { LeaderboardMetric } from "@repo/supabase/queries/discord/activity";

export type Timeframe = "7d" | "30d" | "year" | "12m";

export const TIMEFRAME_CHOICES: { name: string; value: Timeframe }[] = [
  { name: "Last 7 days", value: "7d" },
  { name: "Last 30 days", value: "30d" },
  { name: "This year", value: "year" },
  { name: "Last 12 months", value: "12m" },
];

export const METRIC_CHOICES: { name: string; value: LeaderboardMetric }[] = [
  { name: "Messages", value: "messages" },
  { name: "Voice time", value: "voice" },
  { name: "Reactions given", value: "reactions" },
];

export const METRIC_LABEL: Record<LeaderboardMetric, string> = {
  messages: "messages",
  voice: "voice time",
  reactions: "reactions given",
};

function utcDate(d: Date): string {
  return d.toISOString().slice(0, 10);
}

// Resolves a timeframe to an inclusive [from, to] date range (UTC) plus a label.
export function resolveTimeframe(tf: Timeframe): { from: string; to: string; label: string } {
  const today = new Date();
  const to = utcDate(today);

  switch (tf) {
    case "7d": {
      const from = new Date(today);
      from.setUTCDate(from.getUTCDate() - 6);
      return { from: utcDate(from), to, label: "the last 7 days" };
    }
    case "year": {
      const year = today.getUTCFullYear();
      return { from: `${year}-01-01`, to, label: `${year}` };
    }
    case "12m": {
      const from = new Date(today);
      from.setUTCFullYear(from.getUTCFullYear() - 1);
      return { from: utcDate(from), to, label: "the last 12 months" };
    }
    default: {
      const from = new Date(today);
      from.setUTCDate(from.getUTCDate() - 29);
      return { from: utcDate(from), to, label: "the last 30 days" };
    }
  }
}

/** How long our own server keeps what it counts: all of last year is still there in January. purge_discord_analytics() has the same number. */
const KEPT_MONTHS = 13;

/** The first day that can still be there. Older ones were deleted. */
export function oldestKeptDay(today = new Date()): string {
  const day = new Date(today);
  day.setUTCMonth(day.getUTCMonth() - KEPT_MONTHS);
  return utcDate(day);
}

export function yearRange(year: number): { from: string; to: string } {
  return { from: `${year}-01-01`, to: `${year}-12-31` };
}

// e.g. 4530 -> "1h 15m", 90 -> "1m 30s", 0 -> "0m"
export function formatDuration(seconds: number): string {
  if (seconds <= 0) return "0m";
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  if (h > 0) return m > 0 ? `${h}h ${m}m` : `${h}h`;
  const s = seconds % 60;
  return m > 0 ? `${m}m ${s}s` : `${s}s`;
}

export function formatNumber(n: number): string {
  return n.toLocaleString("en-US");
}

// Formats a leaderboard/rank total for display, depending on the metric.
export function formatMetricValue(metric: LeaderboardMetric, value: number): string {
  return metric === "voice" ? formatDuration(value) : formatNumber(value);
}

export const MEDALS = ["🥇", "🥈", "🥉"];
