import {
  queryLiveApiErrors,
  queryLiveFeedStates,
  queryLiveIngestWindows,
  queryLiveObsInstanceEvents,
  queryLiveObsOutputWindows,
  queryLiveSwitchDecisions,
  type LiveWindowRow,
} from "@repo/metrics";
import { redact } from "@repo/schemas/redact";
import { reportError } from "@repo/sentry";
import type { LiveDiagnosticsBundle } from "@repo/supabase/queries/live/diagnostics";
import { getLiveServerSideRows, listSceneSwitchEvents, type LiveServerSideRows, type SceneSwitchEvent } from "@repo/supabase/queries/live/server-side";
import { getTwitchUserIdByUserId } from "@repo/supabase/queries/users/user";
import type { AdminContext } from "@/lib/auth/admin-context";
import { queryLokiLines, type LogLine } from "@/lib/live-diagnostics/loki";
import { listObsLogs, type ObsLogList } from "@/lib/live-diagnostics/obs-logs";
import { serverRange, type ServerRange } from "@/lib/live-diagnostics/range";
import { buildEvents, MAX_EVENTS, type ServerEvent } from "@/lib/live-diagnostics/server-events";
import { feedPeriods, type FeedPeriod } from "@/lib/live-diagnostics/summary";

// What our servers know about the streams of one diagnostics bundle: every
// store read for the bundle's user and range, in parallel. A source that fails
// is null (the page says so) and goes to Sentry; the rest still show. Every free
// text is redacted here or in the reader it came from.

export interface ServerSessionRow {
  id: string;
  keyLabel: string | null;
  nodeId: string | null;
  createdAt: string;
  endedAt: string | null;
  endKind: "ended" | "revoked" | "expired" | null;
  latencyMs: number | null;
}

export interface ServerSideData {
  range: ServerRange;
  sessions: ServerSessionRow[] | null;
  ingest: LiveWindowRow[] | null;
  obsOutput: LiveWindowRow[] | null;
  /** The newest MAX_EVENTS events, oldest first. */
  events: ServerEvent[];
  /** How many older events `events` leaves out. */
  eventsCut: number;
  /** Events per tag ("switch:skipped": 4), counted before the cut. */
  tagCounts: Record<string, number>;
  /** Feed down and degraded periods, from every event. */
  feed: FeedPeriod[];
  /** Names of the event sources that could not be read. */
  failedEventSources: string[];
}

/** The slow part, loaded when staff open the Server logs tab. */
export interface ServerLogsData {
  /** null: the node could not be read. */
  obsLogs: ObsLogList | null;
  /** "not_configured": no LOKI_URL; null: Loki could not be read. */
  logs: LogLine[] | "not_configured" | null;
}

async function settle<T>(source: string, work: Promise<T>): Promise<T | null> {
  try {
    return await work;
  } catch (error) {
    reportError(error, `live-diagnostics.${source}`);
    return null;
  }
}

function sessionRows(rows: LiveServerSideRows, nowMs: number): ServerSessionRow[] {
  return rows.liveSessions.map((session) => {
    const expired = Date.parse(session.expires_at) <= nowMs ? session.expires_at : null;
    const label = rows.keyLabels[session.key_id];
    return {
      id: session.id,
      keyLabel: label === undefined ? null : redact(label),
      nodeId: session.node_id,
      createdAt: session.created_at,
      endedAt: session.ended_at ?? session.revoked_at ?? expired,
      endKind: session.ended_at ? "ended" : session.revoked_at ? "revoked" : expired ? "expired" : null,
      latencyMs: session.latency_ms,
    };
  });
}

/** The switches the channel's event log has, for streams from before the switcher kept its decisions. */
async function sceneSwitches(ctx: AdminContext, userId: string, from: Date, to: Date): Promise<SceneSwitchEvent[]> {
  const twitchId = await getTwitchUserIdByUserId(ctx.adminClient, userId);
  return twitchId ? listSceneSwitchEvents(ctx.adminClient, twitchId, from, to) : [];
}

/** Sessions, Influx windows and events. Throws only when the bundle has no usable send time. */
export async function loadServerSide(ctx: AdminContext, bundle: LiveDiagnosticsBundle, nowMs = Date.now()): Promise<ServerSideData> {
  const userId = bundle.user_id;
  const range = serverRange(bundle.files, bundle.created_at);
  const [from, to] = [new Date(range.fromMs), new Date(range.toMs)];

  const [rows, ingest, obsOutput, feed, decisions, obsEvents, apiErrors] = await Promise.all([
    settle("sessions", getLiveServerSideRows(ctx.adminClient, userId, from, to)),
    settle("ingest", queryLiveIngestWindows(userId, range)),
    settle("obs-output", queryLiveObsOutputWindows(userId, range)),
    settle("feed", queryLiveFeedStates(userId, range)),
    settle("decisions", queryLiveSwitchDecisions(userId, range)),
    settle("obs-events", queryLiveObsInstanceEvents(userId, range)),
    settle("api-errors", queryLiveApiErrors(userId, range)),
  ]);
  const streamSwitches = decisions?.length === 0 ? await settle("scene-switches", sceneSwitches(ctx, userId, from, to)) : [];

  const sources = {
    Sessions: rows,
    "Feed state": feed,
    "Scene switches": decisions && streamSwitches,
    "OBS events": obsEvents,
    "API errors": apiErrors,
  };
  const all = buildEvents({ rows, feed, decisions, streamSwitches, obsEvents, apiErrors });
  const tagCounts: Record<string, number> = {};
  for (const event of all) tagCounts[event.tag] = (tagCounts[event.tag] ?? 0) + 1;
  const lastIngest = ingest?.at(-1);

  return {
    range,
    sessions: rows && sessionRows(rows, nowMs),
    ingest,
    obsOutput,
    events: all.slice(-MAX_EVENTS),
    eventsCut: Math.max(0, all.length - MAX_EVENTS),
    tagCounts,
    feed: feedPeriods(all, lastIngest ? Date.parse(lastIngest.time) : null),
    failedEventSources: Object.entries(sources).flatMap(([name, value]) => (value === null ? [name] : [])),
  };
}

/** The user's and their sessions' lines in Loki. Without the sessions, the lines that name the user. */
async function lokiLines(ctx: AdminContext, lokiUrl: string, userId: string, range: ServerRange): Promise<LogLine[]> {
  const rows = await settle("sessions", getLiveServerSideRows(ctx.adminClient, userId, new Date(range.fromMs), new Date(range.toMs)));
  const live = rows?.liveSessions.flatMap((session) => [session.id, session.wire_id]) ?? [];
  const ingest = rows?.ingestSessions.map((session) => session.id) ?? [];
  return queryLokiLines(lokiUrl, userId, [...live, ...ingest], range);
}

/** The Loki lines and the Cloud OBS log list. Each part is null when its source fails. */
export async function loadServerLogs(ctx: AdminContext, bundle: LiveDiagnosticsBundle, lokiUrl: string | undefined): Promise<ServerLogsData> {
  const userId = bundle.user_id;
  const range = serverRange(bundle.files, bundle.created_at);
  const [obsLogs, logs] = await Promise.all([
    settle("obs-logs", listObsLogs(ctx, userId, range)),
    lokiUrl ? settle("server-logs", lokiLines(ctx, lokiUrl, userId, range)) : ("not_configured" as const),
  ]);
  return { obsLogs, logs };
}
