import { maskDiscordWebhookUrl } from "@repo/schemas/discord-webhook";
import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * "Download my data" export. Every table a user owns rows in, paged out in full.
 *
 * Typed against a loose client on purpose: this walks ~18 tables generically,
 * and threading the generated Database union through a dynamic table name buys
 * nothing here — the rows go straight into a JSON blob.
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyClient = SupabaseClient<any, any, any>;

const PAGE_SIZE = 500;

/** Which column ties a table's rows to the requesting user. A dotted one is the parent row's. */
type OwnerColumn = "user_id" | "channel_id" | "broadcaster_id" | "workflows.user_id";

interface ExportSpec {
  /** Key in the exported JSON. */
  key: string;
  table: string;
  ownedBy: OwnerColumn;
  /** Defaults to every column. */
  columns?: string;
  /** Unique together, so no row repeats or goes missing between pages. */
  orderBy?: string[];
  /** For tables with large rows. Defaults to PAGE_SIZE. */
  pageSize?: number;
  /** Changes a row before it goes in the file, to leave a secret out. */
  prepare?: (row: unknown) => unknown;
}

const DISCORD_WEBHOOK_LINK = /(?:https?:\/\/)?[\w.-]*discord(?:app)?\.com\/api(?:\/v\d+)?\/webhooks\/\d+\/[\w-]+/gi;

/**
 * A copy with every Discord webhook URL masked: its last part works like a
 * password, and an export gets shared and mailed around. A "Post to Discord"
 * step's own field is masked whole, also when what's in it isn't a full URL.
 */
function maskWebhooks(value: unknown, key?: string): unknown {
  if (typeof value === "string") {
    if (key === "webhookUrl") return value && maskDiscordWebhookUrl(value);
    return value.replace(DISCORD_WEBHOOK_LINK, (url) => maskDiscordWebhookUrl(url));
  }
  if (Array.isArray(value)) return value.map((item) => maskWebhooks(item));
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, maskWebhooks(item, name)]));
  }
  return value;
}

const EXPORT_TABLES: ExportSpec[] = [
  { key: "preferences", table: "user_preferences", ownedBy: "user_id" },
  { key: "marketing_consent", table: "marketing_consents", ownedBy: "user_id" },
  {
    key: "twitch_integration",
    table: "integrations_twitch",
    ownedBy: "user_id",
    columns:
      "twitch_user_id, twitch_username, broadcaster_type, description, profile_image_url, email, created_at, updated_at",
  },
  { key: "overlay_scenes", table: "overlay_scenes", ownedBy: "user_id" },
  { key: "overlay_live_changes", table: "overlay_item_live_states", ownedBy: "user_id", orderBy: ["item_id"] },
  { key: "widgets", table: "overlay_widgets", ownedBy: "user_id" },
  { key: "widget_library", table: "overlay_widget_library_entries", ownedBy: "user_id" },
  { key: "clips", table: "clips", ownedBy: "user_id" },
  { key: "clip_folders", table: "clip_folders", ownedBy: "user_id" },
  { key: "clip_folder_junction", table: "clip_folder_junction", ownedBy: "user_id" },
  { key: "twitch_clip_syncs", table: "twitch_clip_syncs", ownedBy: "user_id" },
  { key: "commands", table: "commands", ownedBy: "channel_id" },
  { key: "vods", table: "vods", ownedBy: "broadcaster_id" },
  { key: "stream_events", table: "stream_events", ownedBy: "broadcaster_id" },
  { key: "stream_viewer_counts", table: "stream_viewer_counts", ownedBy: "broadcaster_id" },
  { key: "irl_geo_track", table: "irl_geo_track", ownedBy: "user_id" },
  { key: "feedback", table: "feedback", ownedBy: "user_id" },
  { key: "setup_blocker_response", table: "setup_blocker_responses", ownedBy: "user_id" },
  { key: "testimonials", table: "testimonials", ownedBy: "user_id" },
  { key: "workflows", table: "workflows", ownedBy: "user_id", orderBy: ["created_at", "id"] },
  {
    key: "workflow_revisions",
    table: "workflow_revisions",
    // Not left to RLS: an admin may read everyone's revisions. The FK is named
    // because workflows also points back at its current revision.
    ownedBy: "workflows.user_id",
    columns: "*, workflows!workflow_revisions_workflow_id_fkey!inner()",
    orderBy: ["workflow_id", "version"],
    pageSize: 50,
    prepare: (row) => maskWebhooks(row),
  },
  { key: "workflow_triggers", table: "workflow_triggers", ownedBy: "user_id", orderBy: ["workflow_id"] },
  { key: "shared_workflows", table: "shared_workflows", ownedBy: "user_id", orderBy: ["workflow_id"], pageSize: 50 },
  {
    // Each run with its steps. A run has at most a few hundred, so they never
    // reach the 1000 rows a response may nest.
    key: "workflow_runs",
    table: "workflow_runs",
    ownedBy: "user_id",
    columns: "*, workflow_run_steps(seq, node_id, step_type, outcome, message, detail, at)",
    // Oldest first: a run that starts during the export joins at the end.
    orderBy: ["started_at", "id"],
  },
];

/**
 * Throws on a failed page instead of breaking out: silently stopping used to
 * hand the user a truncated export presented as complete. Callers report the
 * throw and surface it as a retryable error.
 */
async function fetchAllPages(
  client: AnyClient,
  spec: ExportSpec,
  ownerValue: string,
): Promise<unknown[]> {
  const rows: unknown[] = [];
  const pageSize = spec.pageSize ?? PAGE_SIZE;
  let from = 0;

  while (true) {
    let query = client.from(spec.table).select(spec.columns ?? "*").eq(spec.ownedBy, ownerValue);
    for (const column of spec.orderBy ?? []) query = query.order(column);
    const { data, error } = await query.range(from, from + pageSize - 1);

    if (error) {
      throw new Error(`data export query failed for "${spec.table}" at offset ${from}`, { cause: error });
    }
    if (!data) break;
    rows.push(...(spec.prepare ? data.map(spec.prepare) : data));
    if (data.length < pageSize) break;
    from += pageSize;
  }

  return rows;
}

/**
 * Collects everything the user owns. Rejects if any table fails — a partial
 * export that looks complete is worse than none.
 */
export async function exportUserData(
  client: AnyClient,
  owner: { userId: string; broadcasterId: string },
): Promise<Record<string, unknown>> {
  const ownerValueFor = (ownedBy: OwnerColumn) =>
    ownedBy === "user_id" || ownedBy === "workflows.user_id" ? owner.userId : owner.broadcasterId;

  const profilePromise = client
    .from("users")
    .select("name, email, avatar_url, created_at")
    .eq("id", owner.userId)
    .single();
  const tablesPromise = Promise.all(
    EXPORT_TABLES.map((spec) => fetchAllPages(client, spec, ownerValueFor(spec.ownedBy))),
  );

  const [profile, tables] = await Promise.all([profilePromise, tablesPromise]);

  const exportData: Record<string, unknown> = {};
  if (profile.data) exportData.profile = profile.data;

  EXPORT_TABLES.forEach((spec, index) => {
    const rows = tables[index] ?? [];
    if (rows.length) exportData[spec.key] = rows;
  });

  return exportData;
}
