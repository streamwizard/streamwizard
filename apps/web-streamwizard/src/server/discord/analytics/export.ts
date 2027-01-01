import "server-only";

import { ActionError } from "@/lib/action-error";
import type { CsvCell } from "@/lib/csv";
import { channelRows, dayRows, exportFileName, type ExportKind, inviteRows } from "@/lib/discord/analytics/export";
import { dayPoints } from "@/lib/discord/analytics/numbers";
import { type AnalyticsView, analyticsRange, periodOf } from "@/lib/discord/analytics/periods";
import { todayPoint, withToday } from "@/lib/discord/analytics/today";
import type { ActiveServer } from "@/server/discord/servers/page";
import { loadCountableChannels } from "./channels";
import { loadAnalytics, loadHistory, loadJoinsPerLink, loadToday } from "./load";

export interface AnalyticsTable {
  name: string;
  rows: CsvCell[][];
}

/** The numbers of the period on the page as a table, read the way the page reads them. Today is in it, like there. */
export async function exportAnalytics({ server, settings }: ActiveServer, view: AnalyticsView, kind: ExportKind): Promise<AnalyticsTable> {
  const { guild_id: guildId } = server;
  const { analytics_time_zone: timeZone, invites_enabled: withInvites } = settings;
  const named = (from: string, to: string, rows: CsvCell[][]): AnalyticsTable => ({ name: exportFileName(kind, { from, to }, timeZone), rows });

  if (kind === "invites") {
    if (!withInvites) throw new ActionError("The invite tracker is off. Reload the page.");
    const { from, today } = periodOf(analyticsRange(view.key), timeZone);
    const first = view.key === "today" ? today : from;
    return named(first, today, inviteRows(await loadJoinsPerLink(guildId, first, timeZone)));
  }

  const whole = async () => {
    if (view.key === "today") return null;
    const channelsRead = (await loadHistory(guildId, timeZone))?.done ?? 0;
    return loadAnalytics(guildId, analyticsRange(view.key), { timeZone, withInvites, channelsRead });
  };
  const [data, today, names] = await Promise.all([whole(), loadToday(guildId, timeZone), kind === "channels" ? loadCountableChannels(server, settings) : null]);
  const from = data?.period.from ?? today.day;

  if (names) {
    // Without names nobody knows which number is of which channel.
    if (names.status === "unread") throw new ActionError(names.text);
    return named(from, today.day, channelRows(withToday(data?.channels ?? [], today.channels), names));
  }
  // Nothing was saved of today yet: that is not counted, and not zero.
  const last = today.row ? todayPoint(today.row, today.day) : dayPoints([], { from: today.day, to: today.day })[0]!;
  const startDays = (data?.rows ?? []).filter(({ counted_seconds, read_seconds }) => counted_seconds > 0 && read_seconds > 0).map(({ day }) => day);
  return named(from, today.day, dayRows([...(data?.points ?? []), last], startDays));
}
