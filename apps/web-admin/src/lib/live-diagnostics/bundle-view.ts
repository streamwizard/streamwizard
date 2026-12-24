import { DIAGNOSTICS_FILE_NAME } from "@repo/schemas/live-diagnostics";
import type { LiveDiagnosticsFile } from "@repo/supabase/queries/live/diagnostics";
import { dataDomain, type ChartMarks } from "@/lib/live-diagnostics/chart-gaps";
import { countAppCrashes, MAX_PHONE_EVENTS, parsePhoneEventLog, phoneUtcOffsetMs } from "@/lib/live-diagnostics/phone-events";
import { serverRange } from "@/lib/live-diagnostics/range";
import type { ServerSideData } from "@/lib/live-diagnostics/server-side";
import { MAX_EVENTS } from "@/lib/live-diagnostics/server-events";
import { buildSummary, switchMarks, type SummaryItem } from "@/lib/live-diagnostics/summary";
import { buildTimeline, type TimelineItem } from "@/lib/live-diagnostics/timeline";

// What the bundle page shows below its header, put together from the server
// side and the phone's event log and exit reasons.

/** The part of the server side the page draws itself. The rest it gets as the summary, the timeline and the marks. */
export type ServerSideCore = Pick<ServerSideData, "range" | "sessions" | "ingest" | "obsOutput" | "failedEventSources">;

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

/** These reach back further than the time the bundle is about. */
const OTHER_TIMES = new Set(["exit-reasons", "crash"]);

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
  const covered = serverRange(
    files.filter((f) => !OTHER_TIMES.has(f.kind)),
    input.createdAt,
  );
  const offset = input.eventLogText && eventLog ? phoneUtcOffsetMs(input.eventLogText, eventLog.to_ms) : null;
  const appCrashes = countAppCrashes(input.exitText, file("crash"), covered, offset);

  const timelineNotes: string[] = [];
  const missing = [...(server ? server.failedEventSources : ["what the servers stored"]), ...input.unreadPhoneFiles.map((name) => `the phone's ${name}`)];
  if (missing.length > 0) timelineNotes.push(`Couldn't load: ${missing.join(", ")}. Not on this list.`);
  if (server?.eventsCut) {
    timelineNotes.push(`Showing the newest ${MAX_EVENTS} server events; ${server.eventsCut} older ones are counted in the summary but not listed.`);
  }
  if (allPhone.length > phone.length) {
    timelineNotes.push(`Showing the newest ${MAX_PHONE_EVENTS} phone lines; ${allPhone.length - phone.length} older ones are in the event log file.`);
  }

  // The bundle may also simply not have the file.
  const unread = [...(server?.failedEventSources ?? [])];
  if (input.eventLogText === null) unread.push("event log");
  if (input.exitText === null) unread.push("exit reasons");

  let marks: ChartMarks | null = null;
  if (server) {
    const switches = switchMarks(server.events);
    const domain = dataDomain([server.ingest, server.obsOutput], { feed: server.feed, switches }, [server.range.fromMs, server.range.toMs]);
    marks = { domain, feed: server.feed, switches };
  }

  return {
    server: server && {
      range: server.range,
      sessions: server.sessions,
      ingest: server.ingest,
      obsOutput: server.obsOutput,
      failedEventSources: server.failedEventSources,
    },
    summary: buildSummary({ server, phone: allPhone, appCrashes, unread }),
    timeline: buildTimeline(server?.events ?? [], phone),
    timelineNotes,
    marks,
    unreadPhoneFiles: input.unreadPhoneFiles,
  };
}
