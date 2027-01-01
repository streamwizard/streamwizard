import "server-only";

import { ActionError } from "@/lib/action-error";
import type { CsvCell } from "@/lib/csv";
import { channelRows, dayRows, exportFileName, type ExportKind, inviteRows } from "@/lib/discord/analytics/export";
import { dayPoints } from "@/lib/discord/analytics/numbers";
import { type AnalyticsView, analyticsRange, periodOf } from "@/lib/discord/analytics/periods";
import { todayPoint, withToday } from "@/lib/discord/analytics/today";
import type { ActiveServer } from "@/server/discord/servers/page";
import { loadCountableChannels } from "./channels";
import { loadAnalytics, loadJoinsPerLink, loadToday } from "./load";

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

  const [data, today, names] = await Promise.all([
    view.key === "today" ? null : loadAnalytics(guildId, analyticsRange(view.key), { timeZone, withInvites }),
    loadToday(guildId, timeZone),
    kind === "channels" ? loadCountableChannels(server, settings) : null,
  ]);
  const from = data?.period.from ?? today.day;

  if (names) {
    // Without names nobody knows which number is of which channel.
    if (names.status === "unread") throw new ActionError(names.text);
    return named(from, today.day, channelRows(withToday(data?.channels ?? [], today.channels), names));
  }
  // Nothing was saved of today yet: that is not counted, and not zero.
  const last = today.row ? todayPoint(today.row, today.day) : dayPoints([], { from: today.day, to: today.day })[0]!;
  return named(from, today.day, dayRows([...(data?.points ?? []), last]));
}
