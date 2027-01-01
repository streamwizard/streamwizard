import "server-only";

import { reportError } from "@repo/sentry";
import { supabaseAdmin } from "@repo/supabase/next/admin";
import {
  type AnalyticsChannel,
  type AnalyticsDay,
  type AnalyticsEmoji,
  type AnalyticsHour,
  type AnalyticsStream,
  getAnalyticsWeek,
  getCountedChannels,
  getFirstAnalyticsDay,
  listAnalyticsDays,
  listAnalyticsStreams,
  listChannelDays,
  listTopChannels,
  listTopEmoji,
} from "@repo/supabase/queries/discord/servers/analytics";
import { getDiscordHistory } from "@repo/supabase/queries/discord/servers/analytics-history";
import { getInviteStats, listInviteLinks } from "@repo/supabase/queries/discord/servers/invites";
import { TtlCache } from "@repo/ttl-cache";
import { zonedInstant } from "@repo/workflows/schedule/schedule";
import type { HistoryState } from "@/lib/discord/analytics/history";
import { type DayPoint, dayPoints, type HourPoint, hourPoints, type Totals, totalsOf, usualActive } from "@/lib/discord/analytics/numbers";
import { type InviteOverview, inviteOverview, inviteTitle } from "@/lib/discord/invites/overview";
import { addDays, type AnalyticsRange, dayIn, type Period, periodOf } from "@/lib/discord/analytics/periods";

export interface LoadedAnalytics {
  period: Period;
  /** The first day that was counted, which can be today. Null: nothing was counted yet. */
  firstDay: string | null;
  /** The last day something was counted, today included. */
  lastDay: string | null;
  /** The whole days of the period that were counted. Today is in TodayAnalytics. */
  rows: AnalyticsDay[];
  /** Every whole day of the period. */
  points: DayPoint[];
  now: Totals;
  /** The period before this one. Null when the counting started in it or later. */
  before: Totals | null;
  /** How many members did something on a usual day of the period before. Null when that isn't known. */
  activeBefore: number | null;
  members: number | null;
  channels: AnalyticsChannel[];
  /** The hours of the week and the emoji, today included. */
  hours: AnalyticsHour[];
  /** The last ones, the newest first, whatever the period is. */
  streams: AnalyticsStream[];
  /** What people react with, the most used first. */
  emoji: AnalyticsEmoji[];
  /** The invite links that brought in the most people. Null: the invite tracker is off. */
  invites: TopInvite[] | null;
}

export interface TopInvite {
  title: string;
  joined: number;
}

const STREAMS_SHOWN = 50;
const EMOJI_SHOWN = 12;
const INVITES_SHOWN = 3;
/** Whole days only change at midnight. Today isn't in here, see loadToday(). */
const cache = new TtlCache<LoadedAnalytics>({ ttlMs: 60_000, maxEntries: 500 });

/** Every link and who came in through it since the start of a day, on the clock of the server. */
export async function loadJoinsPerLink(guildId: string, from: string, timeZone: string): Promise<InviteOverview> {
  const [links, stats] = await Promise.all([listInviteLinks(supabaseAdmin, guildId), getInviteStats(supabaseAdmin, guildId, zonedInstant(from, "00:00", timeZone))]);
  return inviteOverview(links, stats);
}

async function topInvites(guildId: string, from: string, timeZone: string): Promise<TopInvite[]> {
  return (await loadJoinsPerLink(guildId, from, timeZone)).ranked
    .slice(0, INVITES_SHOWN)
    .map((row) => ({ title: inviteTitle(row), joined: row.joined }));
}

interface LoadOptions {
  timeZone: string;
  /** The invite tracker is on. */
  withInvites: boolean;
  /** How many channels were read back: with every one of them the days are different. */
  channelsRead: number;
}

async function read(guildId: string, range: AnalyticsRange, { timeZone, withInvites }: LoadOptions): Promise<LoadedAnalytics> {
  const period = periodOf(range, timeZone);
  const { before, from, to, today } = period;
  const [days, firstDay, channels, hours, streams, emoji, invites] = await Promise.all([
    listAnalyticsDays(supabaseAdmin, guildId, { from: before, to: today }),
    getFirstAnalyticsDay(supabaseAdmin, guildId),
    listTopChannels(supabaseAdmin, guildId, { before, from, to }),
    getAnalyticsWeek(supabaseAdmin, guildId, { from, to: today, timeZone }),
    listAnalyticsStreams(supabaseAdmin, guildId, STREAMS_SHOWN),
    listTopEmoji(supabaseAdmin, guildId, { from, to: today }, EMOJI_SHOWN),
    withInvites ? topInvites(guildId, from, timeZone) : null,
  ]);
  const rows = days.filter(({ day }) => day >= from && day <= to);
  const rowsBefore = days.filter(({ day }) => day < from);
  return {
    period,
    firstDay,
    lastDay: days.at(-1)?.day ?? null,
    rows,
    points: dayPoints(rows, period),
    now: totalsOf(rows),
    before: firstDay !== null && firstDay <= before ? totalsOf(rowsBefore) : null,
    // Only when all of it was counted per member.
    activeBefore: rowsBefore.length === range.days && rowsBefore.every(({ active_members }) => active_members !== null) ? usualActive(rowsBefore) : null,
    members: days.findLast(({ members }) => members !== null)?.members ?? null,
    channels,
    hours,
    streams,
    emoji,
    invites,
  };
}

/** The whole days of a range, and what goes with them. */
export async function loadAnalytics(guildId: string, range: AnalyticsRange, options: LoadOptions): Promise<LoadedAnalytics> {
  const load = () => read(guildId, range, options);
  return (await cache.fetch(`${guildId}:${range.key}:${options.timeZone}:${options.withInvites}:${options.channelsRead}`, load)) ?? load();
}

export interface ChannelPoint {
  day: string;
  messages: number;
  voice_seconds: number;
}

/** Every day of the range in one channel, also the quiet ones, and today. */
export async function loadChannelDays(guildId: string, channelId: string, range: AnalyticsRange, timeZone: string): Promise<ChannelPoint[]> {
  const { from, today } = periodOf(range, timeZone);
  const byDay = new Map((await listChannelDays(supabaseAdmin, guildId, channelId, { from, to: today })).map((row) => [row.day, row]));
  return Array.from({ length: range.days + 1 }, (_, index) => {
    const day = addDays(from, index);
    const { messages = 0, voice_seconds = 0 } = byDay.get(day) ?? {};
    return { day, messages, voice_seconds };
  });
}

export interface TodayAnalytics {
  day: string;
  /** What the database has of today. Null: nothing yet. */
  row: AnalyticsDay | null;
  now: Totals;
  members: number | null;
  /** How many did something. Null: they aren't counted one by one. */
  active: number | null;
  hours: HourPoint[];
  channels: AnalyticsChannel[];
}

/** Today up to now. Never cached: an open page asks for it because something was just saved. */
export async function loadToday(guildId: string, timeZone: string): Promise<TodayAnalytics> {
  const day = dayIn(timeZone, new Date());
  const range = { from: day, to: day };
  const [days, hours, channels] = await Promise.all([
    listAnalyticsDays(supabaseAdmin, guildId, range),
    getAnalyticsWeek(supabaseAdmin, guildId, { ...range, timeZone }),
    listTopChannels(supabaseAdmin, guildId, { ...range, before: addDays(day, -1) }),
  ]);
  return { day, row: days[0] ?? null, now: totalsOf(days), members: days[0]?.members ?? null, active: days[0]?.active_members ?? null, hours: hourPoints(hours), channels };
}

/** How far the bot is with the messages from before the counting started. Null: it didn't begin. */
export async function loadHistory(guildId: string, timeZone: string): Promise<HistoryState | null> {
  const history = await getDiscordHistory(supabaseAdmin, guildId);
  return (
    history && {
      since: dayIn(timeZone, new Date(history.until_at)),
      sinceAt: history.until_at,
      done: history.done_channels.length,
      total: history.channels_total,
      finished: history.finished_at !== null,
    }
  );
}

/** What the streamer chose about their channels, by id. */
export const loadCountedChannels = async (guildId: string): Promise<Record<string, boolean>> => Object.fromEntries(await getCountedChannels(supabaseAdmin, guildId));

/** Whether something was counted before, for a server that has it off. A failure isn't worth more than another sentence on the page. */
export async function hasAnalytics(guildId: string): Promise<boolean> {
  try {
    return (await getFirstAnalyticsDay(supabaseAdmin, guildId)) !== null;
  } catch (error) {
    reportError(error, "discord.analytics.first-day", { guildId });
    return false;
  }
}
