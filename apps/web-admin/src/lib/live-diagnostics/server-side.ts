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
import { getLiveServerSideRows, listSceneSwitchEvents, type LiveServerSideRows } from "@repo/supabase/queries/live/server-side";
import { getTwitchUserIdByUserIdMaybe } from "@repo/supabase/queries/users/user";
import type { AdminContext } from "@/lib/auth/admin-context";
import { queryLokiLines, type LogLine } from "@/lib/live-diagnostics/loki";
import { listObsLogs, type ObsLogFile } from "@/lib/live-diagnostics/obs-logs";
import { serverRange, type ServerRange } from "@/lib/live-diagnostics/range";
import { buildEvents, MAX_EVENTS, type ServerEvent } from "@/lib/live-diagnostics/server-events";
import { feedPeriods, type FeedPeriod } from "@/lib/live-diagnostics/summary";

// The "Server side" section of one diagnostics bundle (SWIRL-498): every
// store read for the bundle's user and range, in parallel. A source that
// fails is null (the section says so) and goes to Sentry; the rest still
// show. Every free text is redacted here or in the reader it came from.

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

/** The slow part (SWIRL-506): loaded when staff open the Server logs tab. */
export interface ServerLogsData {
  /** "no_instance": the user has no Cloud OBS; null: the node could not be read. */
  obsLogs: ObsLogFile[] | "no_instance" | null;
  /** "not_configured": no LOKI_URL; null: Loki could not be read. */
  logs: LogLine[] | "not_configured" | null;
}

export interface BundleTimes {
  user_id: string;
  created_at: string;
  files: { from_ms: number | null; to_ms: number | null }[];
}

async function settle<T>(source: string, work: Promise<T>): Promise<T | null> {
  try {
    return await work;
  } catch (error) {
    reportError(error, `live-diagnostics.server-side: ${source}`);
    return null;
  }
}

function sessionRows(rows: LiveServerSideRows, nowMs: number): ServerSessionRow[] {
  return rows.liveSessions.map((s) => {
    const expired = Date.parse(s.expires_at) <= nowMs ? s.expires_at : null;
    const endedAt = s.ended_at ?? s.revoked_at ?? expired;
    return {
      id: s.id,
      keyLabel: rows.keyLabels[s.key_id] != null ? redact(rows.keyLabels[s.key_id]!) : null,
      nodeId: s.node_id,
      createdAt: s.created_at,
      endedAt,
      endKind: s.ended_at ? "ended" : s.revoked_at ? "revoked" : expired ? "expired" : null,
      latencyMs: s.latency_ms,
    };
  });
}

const isoRange = (range: ServerRange) => [new Date(range.fromMs).toISOString(), new Date(range.toMs).toISOString()] as const;

/** Sessions, Influx windows and events. Throws only when the bundle has no usable send time. */
export async function loadServerSide(ctx: AdminContext, bundle: BundleTimes, nowMs = Date.now()): Promise<ServerSideData> {
  const userId = bundle.user_id;
  const range = serverRange(bundle.files, bundle.created_at);
  const [fromIso, toIso] = isoRange(range);

  const [rows, ingest, obsOutput, feed, decisions, obsEvents, apiErrors] = await Promise.all([
    settle("sessions", getLiveServerSideRows(ctx.adminClient, userId, fromIso, toIso)),
    settle("ingest", queryLiveIngestWindows(userId, range)),
    settle("obs-output", queryLiveObsOutputWindows(userId, range)),
    settle("feed", queryLiveFeedStates(userId, range)),
    settle("decisions", queryLiveSwitchDecisions(userId, range)),
    settle("obs-events", queryLiveObsInstanceEvents(userId, range)),
    settle("api-errors", queryLiveApiErrors(userId, range)),
  ]);

  // Before B2 there were no decision points: the event log's switches instead.
  // undefined: not needed; null: needed and failed.
  let streamSwitches: Awaited<ReturnType<typeof listSceneSwitchEvents>> | null | undefined;
  if (decisions?.length === 0) {
    const twitchId = await getTwitchUserIdByUserIdMaybe(ctx.adminClient, userId);
    streamSwitches = twitchId ? await settle("scene-switches", listSceneSwitchEvents(ctx.adminClient, twitchId, fromIso, toIso)) : [];
  }

  const failed = Object.entries({ Sessions: rows, "Feed state": feed, "Scene switches": streamSwitches === null ? null : decisions, "OBS events": obsEvents, "API errors": apiErrors })
    .filter(([, value]) => value === null)
    .map(([name]) => name);

  const all = buildEvents({ rows, feed, decisions, streamSwitches: streamSwitches ?? null, obsEvents, apiErrors });
  const tagCounts: Record<string, number> = {};
  for (const e of all) tagCounts[e.tag] = (tagCounts[e.tag] ?? 0) + 1;
  const lastIngestMs = Math.max(...(ingest ?? []).map((r) => Date.parse(r.time)).filter(Number.isFinite));

  return {
    range,
    sessions: rows ? sessionRows(rows, nowMs) : null,
    ingest,
    obsOutput,
    events: all.slice(-MAX_EVENTS),
    eventsCut: Math.max(0, all.length - MAX_EVENTS),
    tagCounts,
    feed: feedPeriods(all, Number.isFinite(lastIngestMs) ? lastIngestMs : null),
    failedEventSources: failed,
  };
}

/** The Loki lines and the Cloud OBS log list. Each part is null when its source fails. */
export async function loadServerLogs(ctx: AdminContext, bundle: BundleTimes, lokiUrl: string | undefined): Promise<ServerLogsData> {
  const userId = bundle.user_id;
  const range = serverRange(bundle.files, bundle.created_at);
  const [fromIso, toIso] = isoRange(range);

  const [obsLogs, rows] = await Promise.all([
    settle("obs-logs", listObsLogs(ctx, userId, range)),
    lokiUrl ? settle("sessions", getLiveServerSideRows(ctx.adminClient, userId, fromIso, toIso)) : null,
  ]);
  let logs: ServerLogsData["logs"] = "not_configured";
  if (lokiUrl) {
    const sessionIds = rows
      ? [...rows.liveSessions.flatMap((s) => [s.id, s.wire_id]), ...rows.ingestSessions.map((s) => s.id)]
      : [];
    logs = await settle("loki", queryLokiLines(lokiUrl, userId, sessionIds, range));
  }
  return { obsLogs, logs };
}
