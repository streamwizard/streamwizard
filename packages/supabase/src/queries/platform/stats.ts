import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../types/supabase";
import { POSTGREST_MAX_ROWS } from "../../lib/fetch-all-pages";

/**
 * Platform-wide row counts for the admin dashboard. Service-role only — these
 * deliberately ignore RLS, since the point is totals across every user.
 */

type DBClient = SupabaseClient<Database>;

/** Head-only count query: no rows come back over the wire, just the total. */
async function countRows(
  client: DBClient,
  table: keyof Database["public"]["Tables"],
  filter?: { column: string; value: string | boolean },
): Promise<number> {
  // Untyped client on purpose: instantiating the query builder over the union
  // of every table name is too deep for TypeScript, and a head-only count
  // returns no rows to type anyway.
  const query = (client as SupabaseClient).from(table).select("*", { count: "exact", head: true });
  const { count, error } = await (filter ? query.eq(filter.column, filter.value) : query);
  if (error) throw error;
  return count ?? 0;
}

export interface PlatformStats {
  clips: number;
  clipSyncs: number;
  activeClipSyncs: number;
  failedClipSyncs: number;
  lastClipSyncAt: string | null;
  clipFolders: number;
  enabledCommands: number;
  customCommands: number;
  overlayScenes: number;
  activeOverlayScenes: number;
  overlayItems: number;
  customWidgets: number;
  approvedLibraryWidgets: number;
  twitchIntegrations: number;
}

export async function getPlatformStats(client: DBClient): Promise<PlatformStats> {
  const [
    clips,
    clipSyncs,
    activeClipSyncs,
    failedClipSyncs,
    lastSyncRow,
    clipFolders,
    enabledCommands,
    customCommands,
    overlayScenes,
    activeOverlayScenes,
    overlayItems,
    customWidgets,
    approvedLibraryWidgets,
    twitchIntegrations,
  ] = await Promise.all([
    countRows(client, "clips"),
    countRows(client, "twitch_clip_syncs"),
    countRows(client, "twitch_clip_syncs", { column: "sync_status", value: "syncing" }),
    countRows(client, "twitch_clip_syncs", { column: "sync_status", value: "failed" }),
    client.from("twitch_clip_syncs").select("last_sync").order("last_sync", { ascending: false }).limit(1).maybeSingle(),
    countRows(client, "clip_folders"),
    countRows(client, "commands", { column: "enabled", value: true }),
    countRows(client, "custom_commands"),
    countRows(client, "overlay_scenes"),
    countRows(client, "overlay_scenes", { column: "is_active", value: true }),
    countRows(client, "overlay_items"),
    countRows(client, "overlay_widgets"),
    countRows(client, "overlay_widget_library_entries", { column: "is_approved", value: true }),
    countRows(client, "integrations_twitch"),
  ]);
  if (lastSyncRow.error) throw lastSyncRow.error;

  return {
    clips,
    clipSyncs,
    activeClipSyncs,
    failedClipSyncs,
    lastClipSyncAt: lastSyncRow.data?.last_sync ?? null,
    clipFolders,
    enabledCommands,
    customCommands,
    overlayScenes,
    activeOverlayScenes,
    overlayItems,
    customWidgets,
    approvedLibraryWidgets,
    twitchIntegrations,
  };
}

export interface LiveStreamerRow {
  broadcaster_id: string;
  /** What the channel is called now, not at the start of the stream. */
  name: string | null;
  title: string | null;
  category_name: string | null;
  stream_started_at: string | null;
}

export interface OverviewStats {
  liveStreamers: LiveStreamerRow[];
  /** Latest viewer count per live broadcaster. */
  viewerCounts: Map<string, number>;
  clips: number;
  failedClipSyncs: number;
  activeOverlayScenes: number;
  enabledCommands: number;
}

/**
 * How far back the overview looks for a live streamer's latest viewer count:
 * three ticks of rest-api's 5-minute viewer-count poller, so one missed tick
 * doesn't blank the number.
 */
const LATEST_VIEWER_COUNT_WINDOW_MS = 15 * 60 * 1000;

/** Snapshot for the admin overview dashboard. */
export async function getOverviewStats(client: DBClient): Promise<OverviewStats> {
  const [liveStreamers, clips, failedClipSyncs, activeOverlayScenes, enabledCommands] = await Promise.all([
    client
      .from("broadcaster_live_status")
      .select("broadcaster_id, title, category_name, stream_started_at, integrations_twitch(twitch_username)")
      .eq("is_live", true),
    countRows(client, "clips"),
    countRows(client, "twitch_clip_syncs", { column: "sync_status", value: "failed" }),
    countRows(client, "overlay_scenes", { column: "is_active", value: true }),
    countRows(client, "commands", { column: "enabled", value: true }),
  ]);

  if (liveStreamers.error) throw liveStreamers.error;
  const streamers = liveStreamers.data.map(({ integrations_twitch: channel, ...streamer }) => ({ ...streamer, name: channel?.twitch_username ?? null }));
  const viewerCounts = new Map<string, number>();

  if (streamers.length > 0) {
    // Newest first, so the first row seen per broadcaster is their latest
    // count. Only the last few poll ticks: a live stream has a sample in that
    // window, and the read stays a few rows per streamer instead of every
    // sample ever recorded.
    const since = new Date(Date.now() - LATEST_VIEWER_COUNT_WINDOW_MS).toISOString();
    const { data: viewerRows, error } = await client
      .from("stream_viewer_counts")
      .select("broadcaster_id, viewer_count")
      .in(
        "broadcaster_id",
        streamers.map((s) => s.broadcaster_id),
      )
      .gte("recorded_at", since)
      .order("recorded_at", { ascending: false })
      .limit(POSTGREST_MAX_ROWS);

    if (error) throw error;
    for (const row of viewerRows) {
      if (!viewerCounts.has(row.broadcaster_id)) viewerCounts.set(row.broadcaster_id, row.viewer_count);
    }
  }

  return { liveStreamers: streamers, viewerCounts, clips, failedClipSyncs, activeOverlayScenes, enabledCommands };
}

/** Ids of every node registered in the DB, used to filter metrics down to known nodes. */
export async function selectRegisteredNodeIds(client: DBClient, table: "ingest_nodes" | "obs_nodes") {
  return client.from(table).select("id");
}
