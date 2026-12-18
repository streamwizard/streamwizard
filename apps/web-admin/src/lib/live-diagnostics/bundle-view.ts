import { DIAGNOSTICS_FILE_NAME } from "@repo/schemas/live-diagnostics";
import type { LiveDiagnosticsFile } from "@repo/supabase/queries/live/diagnostics";
import { dataDomain, type ChartMarks } from "@/lib/live-diagnostics/chart-gaps";
import { countAppCrashes, MAX_PHONE_EVENTS, parsePhoneEventLog, phoneUtcOffsetMs } from "@/lib/live-diagnostics/phone-events";
import { serverRange } from "@/lib/live-diagnostics/range";
import type { ServerSideData } from "@/lib/live-diagnostics/server-side";
import { buildSummary, switchMarks, type SummaryItem } from "@/lib/live-diagnostics/summary";
import { buildTimeline, type TimelineItem } from "@/lib/live-diagnostics/timeline";

// What the bundle page shows below its header (SWIRL-506), put together from
// the server side and the phone's event log and exit reasons.

/** The server side without its events: the page gets them as the timeline. */
export type ServerSideCore = Omit<ServerSideData, "events">;

export interface BundleView {
  server: ServerSideCore | null;
  summary: SummaryItem[];
  timeline: TimelineItem[];
  /** What the timeline leaves out, in words. */
  timelineNotes: string[];
  marks: ChartMarks | null;
  unreadPhoneFiles: string[];
}

/** Only files with a name a bundle may hold: they become storage paths. */
export const listedFiles = (files: readonly LiveDiagnosticsFile[]) => files.filter((f) => DIAGNOSTICS_FILE_NAME.test(f.name));

const TIMED_ELSEWHERE = new Set(["exit-reasons", "crash"]);

export function composeBundle(input: {
  files: readonly LiveDiagnosticsFile[];
  createdAt: string;
  server: ServerSideData | null;
  eventLogText: string | null;
  exitText: string | null;
  unreadPhoneFiles: string[];
}): BundleView {
  const { files, server } = input;
  const file = (kind: string) => files.find((f) => f.kind === kind) ?? null;
  const eventLog = file("event-log");

  const allPhone = input.eventLogText && eventLog ? parsePhoneEventLog(input.eventLogText, eventLog.to_ms) : [];
  const phone = allPhone.slice(-MAX_PHONE_EVENTS);
  // The time the bundle covers, from the files that are about it (exit reasons and crash reports reach back further).
  const covered = serverRange(
    files.filter((f) => !TIMED_ELSEWHERE.has(f.kind)),
    input.createdAt,
  );
  const offset = input.eventLogText && eventLog ? phoneUtcOffsetMs(input.eventLogText, eventLog.to_ms) : null;
  const appCrashes = countAppCrashes(input.exitText, file("crash"), covered, offset);

  const timelineNotes = [
    ...(server?.eventsCut ? [`Showing the newest 1000 server events; ${server.eventsCut} older ones are counted in the summary but not listed.`] : []),
    ...(allPhone.length > phone.length ? [`Showing the newest ${MAX_PHONE_EVENTS} phone lines; ${allPhone.length - phone.length} older ones are in the event log file.`] : []),
  ];

  let marks: ChartMarks | null = null;
  if (server) {
    const switches = switchMarks(server.events);
    const domain = dataDomain([server.ingest, server.obsOutput], { feed: server.feed, switches }, [server.range.fromMs, server.range.toMs]);
    marks = { domain, feed: server.feed, switches };
  }

  let core: ServerSideCore | null = null;
  if (server) {
    const { events, ...rest } = server;
    void events;
    core = rest;
  }
  return {
    server: core,
    summary: buildSummary({ server, phone: allPhone, appCrashes }),
    timeline: buildTimeline(server?.events ?? [], phone),
    timelineNotes,
    marks,
    unreadPhoneFiles: input.unreadPhoneFiles,
  };
}
