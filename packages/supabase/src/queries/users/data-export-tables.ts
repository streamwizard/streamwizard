/**
 * What "Download my data" (GDPR Art. 15 and 20) exports, table by table, and
 * what it leaves out on purpose. Every table in the database has a place in
 * one of the three lists below, whatever its columns are called: a user's data
 * also sits in tables that only point at another row of theirs.
 * data-export.test.ts fails for a table that is in none of them, so a new
 * table can't silently drop out of the export.
 */

import { maskDiscordWebhookUrl } from "@repo/schemas/discord-webhook";
import { DISCORD_EXPORT_TABLES } from "./data-export-discord-tables";

/**
 * Which of the user's ids a table's owner column holds. "discord": their
 * Discord accounts, the one on their profile and the one linked to their Twitch
 * account. "server": the Discord servers they added our bot to.
 */
export type OwnerKind = "user" | "broadcaster" | "discord" | "server";

export interface ExportSpec {
  /** Key in the exported JSON. */
  key: string;
  table: string;
  /** Column that ties a row to the user. */
  column: string;
  owner: OwnerKind;
  /** Defaults to every column. Tables with secrets list theirs without them. */
  columns?: string;
  /** For a table without the user's id: the column of a joined row that holds it. `embed` does the join. */
  ownerThrough?: string;
  /** Joined rows to select along, in PostgREST's syntax. */
  embed?: string;
  /** For a table where only some of those rows belong in the export. */
  only?: [column: string, operator: "eq" | "neq", value: string | boolean][];
  /**
   * Unique together, so no row repeats or goes missing between pages: the full
   * primary key. A table that fills up by itself has a time in front, so a row
   * that is added during the export joins at the end.
   */
  orderBy: [string, ...string[]];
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

const OVERLAY_SCENE_EXPORT_COLUMNS =
  "id, name, slug, width, height, is_active, is_favourite, render_mode, created_at, updated_at";

export const EXPORT_TABLES: ExportSpec[] = [
  // Account
  { key: "preferences", table: "user_preferences", column: "user_id", owner: "user", orderBy: ["id"] },
  { key: "marketing_consent", table: "marketing_consents", column: "user_id", owner: "user", orderBy: ["user_id"] },
  { key: "marketing_consent_history", table: "marketing_consent_events", column: "user_id", owner: "user", orderBy: ["id"] },
  { key: "analytics_opt_out", table: "analytics_opt_outs", column: "user_id", owner: "user", orderBy: ["user_id"] },
  { key: "inactivity_warning", table: "account_inactivity_warnings", column: "user_id", owner: "user", orderBy: ["user_id"] },
  { key: "twitch_disconnect", table: "twitch_disconnects", column: "user_id", owner: "user", orderBy: ["user_id"] },
  { key: "last_dashboard_visit", table: "account_visits", column: "user_id", owner: "user", orderBy: ["user_id"] },
  { key: "roles", table: "user_roles", column: "user_id", owner: "user", columns: "role, created_at", orderBy: ["id"] },
  {
    key: "subscriptions",
    table: "user_subscriptions",
    column: "user_id",
    owner: "user",
    // granted_by is the staff member's id, not the user's data.
    columns:
      "id, plan_id, status, current_period_end, grant_note, stripe_customer_id, stripe_subscription_id, created_at, updated_at",
    orderBy: ["id"],
  },
  {
    key: "admin_actions",
    table: "admin_actions",
    column: "subject_user_id",
    owner: "user",
    // What our team did to the account. actor_user_id is the staff member's id, not the user's data.
    columns: "id, created_at, action, result",
    orderBy: ["id"],
  },
  { key: "integrations", table: "integrations", column: "user_id", owner: "user", orderBy: ["id"] },
  {
    key: "twitch_integration",
    table: "integrations_twitch",
    column: "user_id",
    owner: "user",
    columns:
      "twitch_user_id, twitch_username, broadcaster_type, description, profile_image_url, login_refused_at, created_at, updated_at",
    orderBy: ["id"],
  },
  {
    key: "discord_integration",
    table: "integrations_discord",
    column: "user_id",
    owner: "user",
    columns: "discord_user_id, discord_username, avatar, server_id, roles, token_expires_at, created_at, updated_at",
    orderBy: ["id"],
  },
  { key: "feedback", table: "feedback", column: "user_id", owner: "user", orderBy: ["id"] },
  { key: "obs_beta_feedback", table: "obs_beta_feedback", column: "user_id", owner: "user", orderBy: ["user_id"] },
  { key: "setup_blocker_response", table: "setup_blocker_responses", column: "user_id", owner: "user", orderBy: ["user_id"] },
  { key: "testimonials", table: "testimonials", column: "user_id", owner: "user", orderBy: ["id"] },

  // Comments on the blog and guides. moderated_by and blocked_by are the staff
  // member's id, not the user's data.
  {
    key: "reader_comments",
    table: "reader_comments",
    column: "user_id",
    owner: "user",
    columns: "id, content_id, body, status, created_at, moderated_at",
    orderBy: ["id"],
  },
  {
    key: "reader_comment_standing",
    table: "reader_commenters",
    column: "user_id",
    owner: "user",
    columns: "trusted_at, blocked_at, recent_posts",
    orderBy: ["user_id"],
  },
  { key: "reader_comment_reports", table: "reader_comment_reports", column: "user_id", owner: "user", orderBy: ["comment_id", "user_id"] },

  // Overlays and widgets
  {
    key: "overlay_scenes",
    table: "overlay_scenes",
    column: "user_id",
    owner: "user",
    // Everything but subscriber_token, the overlay URL's credential.
    columns: OVERLAY_SCENE_EXPORT_COLUMNS,
    orderBy: ["id"],
  },
  // What is on each overlay. The foreign keys these embeds name are checked in
  // supabase/tests/database/data_export_joins.test.sql.
  {
    key: "overlay_items",
    table: "overlay_items",
    column: "scene_id",
    owner: "user",
    embed: "overlay_scenes!overlay_items_scene_id_fkey!inner()",
    ownerThrough: "overlay_scenes.user_id",
    orderBy: ["scene_id", "id"],
    pageSize: 200,
  },
  {
    key: "overlay_item_groups",
    table: "overlay_item_groups",
    column: "scene_id",
    owner: "user",
    embed: "overlay_scenes!overlay_item_groups_scene_id_fkey!inner()",
    ownerThrough: "overlay_scenes.user_id",
    orderBy: ["scene_id", "id"],
  },
  {
    key: "overlay_obs_loads",
    table: "overlay_scene_obs_loads",
    column: "scene_id",
    owner: "user",
    embed: "overlay_scenes!overlay_scene_obs_loads_scene_id_fkey!inner()",
    ownerThrough: "overlay_scenes.user_id",
    orderBy: ["scene_id"],
  },
  { key: "widgets", table: "overlay_widgets", column: "user_id", owner: "user", orderBy: ["id"] },
  { key: "widget_instances", table: "overlay_widget_instances", column: "user_id", owner: "user", orderBy: ["id"] },
  { key: "widget_library", table: "overlay_widget_library_entries", column: "user_id", owner: "user", orderBy: ["id"] },
  { key: "widget_library_installs", table: "overlay_widget_library_installs", column: "user_id", owner: "user", orderBy: ["entry_id", "user_id"] },
  { key: "user_states", table: "user_states", column: "user_id", owner: "user", orderBy: ["user_id", "key"] },
  { key: "user_state_definitions", table: "user_state_definitions", column: "user_id", owner: "user", orderBy: ["user_id", "key"] },
  { key: "viewer_states", table: "viewer_states", column: "user_id", owner: "user", orderBy: ["user_id", "key", "viewer_id"] },
  { key: "viewer_state_definitions", table: "viewer_state_definitions", column: "user_id", owner: "user", orderBy: ["user_id", "key"] },
  { key: "overlay_live_changes", table: "overlay_item_live_states", column: "user_id", owner: "user", orderBy: ["item_id"] },
  { key: "stream_labels", table: "stream_labels", column: "broadcaster_id", owner: "broadcaster", orderBy: ["broadcaster_id"] },

  // Workflows
  { key: "workflows", table: "workflows", column: "user_id", owner: "user", orderBy: ["created_at", "id"] },
  {
    key: "workflow_revisions",
    table: "workflow_revisions",
    column: "workflow_id",
    owner: "user",
    // The FK is named because workflows also points back at its current revision.
    embed: "workflows!workflow_revisions_workflow_id_fkey!inner()",
    ownerThrough: "workflows.user_id",
    orderBy: ["workflow_id", "version"],
    pageSize: 50,
    prepare: (row) => maskWebhooks(row),
  },
  { key: "workflow_triggers", table: "workflow_triggers", column: "user_id", owner: "user", orderBy: ["workflow_id"] },
  { key: "shared_workflows", table: "shared_workflows", column: "user_id", owner: "user", orderBy: ["workflow_id"], pageSize: 50 },
  {
    key: "workflow_runs",
    table: "workflow_runs",
    column: "user_id",
    owner: "user",
    // A run has at most a few hundred steps, so they never reach the 1000 rows a response may nest.
    embed: "workflow_run_steps(seq, node_id, step_type, outcome, message, detail, at)",
    // Oldest first: a run that starts during the export joins at the end.
    orderBy: ["started_at", "id"],
  },

  // Media library (the files themselves stay downloadable from the library)
  {
    key: "media_library",
    table: "user_assets",
    column: "user_id",
    owner: "user",
    columns: "id, file_name, kind, mime_type, size_bytes, status, created_at, folder_id",
    orderBy: ["id"],
  },
  { key: "media_library_folders", table: "user_asset_folders", column: "user_id", owner: "user", orderBy: ["id"] },
  { key: "storage_usage", table: "user_storage_usage", column: "user_id", owner: "user", orderBy: ["user_id"] },

  // Clips, VODs and stream data
  { key: "clips", table: "clips", column: "user_id", owner: "user", orderBy: ["created_at", "id"] },
  { key: "clip_folders", table: "clip_folders", column: "user_id", owner: "user", orderBy: ["id"] },
  { key: "clip_folder_junction", table: "clip_folder_junction", column: "user_id", owner: "user", orderBy: ["id"] },
  { key: "twitch_clip_syncs", table: "twitch_clip_syncs", column: "user_id", owner: "user", orderBy: ["id"] },
  { key: "pending_clips", table: "pending_clips", column: "broadcaster_id", owner: "broadcaster", orderBy: ["id"] },
  {
    key: "commands",
    table: "commands",
    column: "channel_id",
    owner: "broadcaster",
    // The text of a command they wrote themselves is in a table of its own.
    embed: "custom_commands!commands_custom_command_id_fkey(command, message, action, created_at)",
    orderBy: ["id"],
  },
  { key: "chat_commands", table: "chat_commands", column: "user_id", owner: "user", orderBy: ["created_at", "id"] },
  { key: "chat_command_uses", table: "chat_command_uses", column: "user_id", owner: "user", orderBy: ["day", "command_id", "platform"] },
  { key: "quotes", table: "quotes", column: "user_id", owner: "user", orderBy: ["number"] },
  { key: "chat_timers", table: "chat_timers", column: "user_id", owner: "user", orderBy: ["created_at", "id"] },
  { key: "viewer_queues", table: "viewer_queues", column: "user_id", owner: "user", orderBy: ["user_id"] },
  {
    key: "viewer_queue_entries",
    table: "viewer_queue_entries",
    column: "user_id",
    owner: "user",
    // Without the Discord account of who is in it.
    columns: "id, twitch_user_id, name, game_name, is_subscriber, joined_at, moved_up_at, playing_round, games_played, created_at",
    orderBy: ["created_at", "id"],
  },
  { key: "vods", table: "vods", column: "broadcaster_id", owner: "broadcaster", orderBy: ["created_at", "id"] },
  { key: "stream_events", table: "stream_events", column: "broadcaster_id", owner: "broadcaster", orderBy: ["created_at", "id"] },
  { key: "stream_viewer_counts", table: "stream_viewer_counts", column: "broadcaster_id", owner: "broadcaster", orderBy: ["recorded_at", "id"] },
  { key: "live_status", table: "broadcaster_live_status", column: "broadcaster_id", owner: "broadcaster", orderBy: ["id"] },
  { key: "system_events", table: "system_events", column: "broadcaster_id", owner: "broadcaster", orderBy: ["created_at", "id"] },
  { key: "irl_geo_track", table: "irl_geo_track", column: "user_id", owner: "user", orderBy: ["recorded_at", "id"] },

  // Cloud OBS and IRL ingest
  {
    key: "obs_instances",
    table: "obs_instances",
    column: "user_id",
    owner: "user",
    columns: "id, resolution, status, config_template, storage_quota_mb, used_storage_bytes, created_at, updated_at",
    orderBy: ["id"],
  },
  { key: "obs_auto_switcher", table: "obs_auto_switcher_configs", column: "user_id", owner: "user", orderBy: ["user_id"] },
  {
    key: "ingest_stream_keys",
    table: "ingest_stream_keys",
    column: "user_id",
    owner: "user",
    columns: "id, label, is_active, created_at, last_used_at, outage_degraded_ms, outage_down_ms, outage_back_ms",
    orderBy: ["id"],
  },
  {
    key: "ingest_output_keys",
    table: "ingest_output_keys",
    column: "user_id",
    owner: "user",
    // Named after its ingest key (key_id), which is in the export too.
    columns: "id, key_id, is_active, created_at, last_used_at",
    orderBy: ["id"],
  },
  {
    key: "ingest_sessions",
    table: "ingest_sessions",
    column: "user_id",
    owner: "user",
    // Without stream_key_prefix, like the keys above.
    columns: "id, user_id, key_id, node_id, live_session_id, protocol, remote_ip, started_at, ended_at, last_bitrate_kbps",
    orderBy: ["started_at", "id"],
  },
  { key: "ingest_session_stats", table: "ingest_session_stats", column: "user_id", owner: "user", orderBy: ["recorded_at", "id"] },
  {
    key: "live_sessions",
    table: "live_sessions",
    column: "user_id",
    owner: "user",
    columns:
      "id, key_id, node_id, protocol_version, latency_ms, latency_max_ms, created_ip, created_at, expires_at, ended_at, revoked_at",
    orderBy: ["id"],
  },
  {
    key: "obs_plugin_instances",
    table: "obs_plugin_instances",
    column: "user_id",
    owner: "user",
    columns: "id, kind, name, obs_instance_id, plugin_version, os, last_ip, created_at, last_used_at, revoked_at",
    orderBy: ["id"],
  },
  {
    key: "plugin_sessions",
    table: "plugin_sessions",
    column: "user_id",
    owner: "user",
    columns: "id, instance_id, node_id, protocol_version, client_build, created_ip, created_at, expires_at, ended_at, revoked_at",
    orderBy: ["id"],
  },

  // The diagnostics they sent from the phone app. What is in the files was on
  // their phone already.
  {
    key: "live_diagnostics",
    table: "live_diagnostics",
    column: "user_id",
    owner: "user",
    columns: "id, ref, app_version, device, android, note, includes_location, files, size_bytes, created_at, expires_at",
    orderBy: ["id"],
  },

  // What happened to the account, kept for 30 days. Without the payload, which
  // names the staff member who did it and what they noted.
  {
    key: "account_events",
    table: "platform_events",
    column: "subject_user_id",
    owner: "user",
    columns: "id, event_type, created_at",
    orderBy: ["created_at", "id"],
  },

  ...DISCORD_EXPORT_TABLES,
];

/** Tables with data about users that the export leaves out, and why. */
export const EXPORT_EXCLUSIONS: Record<string, string> = {
  banned_accounts: "A banned account can't sign in to use the download; handled by hand on request.",
  cms_agent_keys: "Keys of admins' AI agents, not streamer accounts; the admin page lists them.",
  reported_plans: "A copy of which plan runs, kept to notice a change; the plans themselves are in user_subscriptions.",
  workflow_waits: "Where a run waits for its next event, kept for minutes; the run itself is in workflow_runs.",
  obs_auto_switcher_outages: "Since when the stream is gone, kept only until it is back or stopped.",
  chat_command_names: "Keeps every command name there once; the names themselves are in chat_commands.",
  cms_authors: "Staff author profiles for the blog, not streamer accounts; handled by hand on request.",
  banned_identities: "The sign-in ids of a banned account; same reason as banned_accounts.",
  discord_blocked_servers: "Which Discord servers staff switched the bot off for, and why; handled by hand on request.",
  discord_role_marks: "A note our bot keeps for a day about a role it just changed; the roles themselves are in discord_role_grants.",
  user_state_op_log: "Which workflow steps already saved their value, kept for two days so a retried step counts once.",
  users: "Read on its own by exportUserData: it is the profile at the top of the file.",
  workflow_resource_refs: "An index of what a workflow's steps point at; the steps themselves are in workflow_revisions.",
};

/** Tables that hold nothing about users, and why. */
export const TABLES_WITHOUT_USER_DATA: { why: string; tables: string[] }[] = [
  {
    why: "Our catalog: what every account can pick from, the same for everyone.",
    tables: [
      "default_chat_commands",
      "discord_plan_limits",
      "overlay_template_items",
      "overlay_templates",
      "overlay_widget_templates",
      "plans",
      "products",
      "workflow_plan_limits",
      "workflow_templates",
    ],
  },
  {
    why: "Posts and guides our team writes, with their files, drafts, notes and numbers. The people named in them are staff.",
    tables: [
      "cms_agent_writes",
      "cms_assets",
      "cms_categories",
      "cms_comments",
      "cms_content",
      "cms_content_authors",
      "cms_content_categories",
      "cms_content_published",
      "cms_content_stats",
      "cms_content_tags",
      "cms_guide_sections",
      "cms_merged_tags",
      "cms_old_posts_reports",
      "cms_page_redirects",
      "cms_preview_tokens",
      "cms_proposals",
      "cms_related_content",
      "cms_replaced_files",
      "cms_revalidate_queue",
      "cms_revisions",
      "cms_schedule_failures",
      "cms_slug_redirects",
      "cms_tags",
      "reader_comment_posts",
    ],
  },
  {
    why: "Our servers, their keys, backups and alerts.",
    tables: [
      "alert_events",
      "alert_locks",
      "alert_notification_config",
      "alert_rule_config",
      "alert_state",
      "backup_events",
      "backup_poll_state",
      "ingest_node_api_keys",
      "ingest_nodes",
      "ingest_regions",
      "obs_node_api_keys",
      "obs_nodes",
      "proxmox_vm_alert_settings",
      "twitch_app_token",
    ],
  },
  {
    why: "Numbers of StreamWizard's own social channels.",
    tables: ["social_channel_days", "social_channel_snapshots", "social_post_snapshots", "social_posts", "social_traffic_days"],
  },
  {
    why: "Public answers from Twitch, kept for a few days and not tied to an account.",
    tables: ["twitch_asset_cache"],
  },
  {
    why: "Ids of what our Discord bot saved already, kept for two days so nothing is added up twice.",
    tables: ["discord_analytics_batches"],
  },
  {
    why: "Ids of the Twitch messages our bot handled, kept for a day so it handles each one once.",
    tables: ["twitch_event_messages"],
  },
];

/** Secrets that exist for the account but are never put in the file. */
export const SECRETS_NOT_EXPORTED = [
  "Twitch access and refresh tokens (encrypted)",
  "Discord access and refresh tokens (encrypted), if Discord is linked",
  "Cloud OBS WebSocket and viewer passwords (encrypted)",
  "IRL ingest stream keys and output keys",
  "SRT passphrases of stream keys (encrypted)",
  "Secrets of StreamWizard Live and OBS plugin sessions (encrypted), and OBS plugin tokens",
] as const;
