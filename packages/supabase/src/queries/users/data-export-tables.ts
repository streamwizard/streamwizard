/**
 * What "Download my data" (GDPR Art. 15 and 20) exports, table by table, and
 * what it leaves out on purpose. data-export.test.ts fails when a migration
 * adds a table with a user_id or broadcaster_id column that is in neither
 * list, so a new table can't silently drop out of the export.
 */

/** Which of the user's ids a table's owner column holds. */
export type OwnerKind = "user" | "broadcaster" | "discord";

export interface ExportSpec {
  /** Key in the exported JSON. */
  key: string;
  table: string;
  /** Column that ties a row to the user. */
  column: string;
  owner: OwnerKind;
  /** Defaults to every column. Tables with secrets list theirs without them. */
  columns?: string;
}

const OVERLAY_SCENE_EXPORT_COLUMNS =
  "id, name, slug, width, height, is_active, is_favourite, render_mode, created_at, updated_at";

export const EXPORT_TABLES: ExportSpec[] = [
  // Account
  { key: "preferences", table: "user_preferences", column: "user_id", owner: "user" },
  { key: "marketing_consent", table: "marketing_consents", column: "user_id", owner: "user" },
  { key: "marketing_consent_history", table: "marketing_consent_events", column: "user_id", owner: "user" },
  { key: "analytics_opt_out", table: "analytics_opt_outs", column: "user_id", owner: "user" },
  { key: "inactivity_warning", table: "account_inactivity_warnings", column: "user_id", owner: "user" },
  { key: "roles", table: "user_roles", column: "user_id", owner: "user", columns: "role, created_at" },
  {
    key: "subscriptions",
    table: "user_subscriptions",
    column: "user_id",
    owner: "user",
    // granted_by is the staff member's id, not the user's data.
    columns:
      "id, plan_id, status, current_period_end, grant_note, stripe_customer_id, stripe_subscription_id, created_at, updated_at",
  },
  { key: "integrations", table: "integrations", column: "user_id", owner: "user" },
  {
    key: "twitch_integration",
    table: "integrations_twitch",
    column: "user_id",
    owner: "user",
    columns:
      "twitch_user_id, twitch_username, broadcaster_type, description, profile_image_url, created_at, updated_at",
  },
  {
    key: "discord_integration",
    table: "integrations_discord",
    column: "user_id",
    owner: "user",
    columns: "discord_user_id, discord_username, avatar, server_id, roles, token_expires_at, created_at, updated_at",
  },
  { key: "feedback", table: "feedback", column: "user_id", owner: "user" },
  { key: "obs_beta_feedback", table: "obs_beta_feedback", column: "user_id", owner: "user" },
  { key: "setup_blocker_response", table: "setup_blocker_responses", column: "user_id", owner: "user" },
  { key: "testimonials", table: "testimonials", column: "user_id", owner: "user" },

  // Comments on the blog and guides. moderated_by and blocked_by are the staff
  // member's id, not the user's data.
  {
    key: "reader_comments",
    table: "reader_comments",
    column: "user_id",
    owner: "user",
    columns: "id, content_id, body, status, created_at, moderated_at",
  },
  {
    key: "reader_comment_standing",
    table: "reader_commenters",
    column: "user_id",
    owner: "user",
    columns: "trusted_at, blocked_at, recent_posts",
  },
  { key: "reader_comment_reports", table: "reader_comment_reports", column: "user_id", owner: "user" },

  // Overlays and widgets
  {
    key: "overlay_scenes",
    table: "overlay_scenes",
    column: "user_id",
    owner: "user",
    // Everything but subscriber_token, the overlay URL's credential.
    columns: OVERLAY_SCENE_EXPORT_COLUMNS,
  },
  { key: "widgets", table: "overlay_widgets", column: "user_id", owner: "user" },
  { key: "widget_instances", table: "overlay_widget_instances", column: "user_id", owner: "user" },
  { key: "widget_library", table: "overlay_widget_library_entries", column: "user_id", owner: "user" },
  { key: "widget_library_installs", table: "overlay_widget_library_installs", column: "user_id", owner: "user" },
  { key: "user_states", table: "user_states", column: "user_id", owner: "user" },
  { key: "user_state_definitions", table: "user_state_definitions", column: "user_id", owner: "user" },
  { key: "stream_labels", table: "stream_labels", column: "broadcaster_id", owner: "broadcaster" },

  // Media library (the files themselves stay downloadable from the library)
  {
    key: "media_library",
    table: "user_assets",
    column: "user_id",
    owner: "user",
    columns: "id, file_name, kind, mime_type, size_bytes, status, created_at",
  },
  { key: "storage_usage", table: "user_storage_usage", column: "user_id", owner: "user" },

  // Clips, VODs and stream data
  { key: "clips", table: "clips", column: "user_id", owner: "user" },
  { key: "clip_folders", table: "clip_folders", column: "user_id", owner: "user" },
  { key: "clip_folder_junction", table: "clip_folder_junction", column: "user_id", owner: "user" },
  { key: "twitch_clip_syncs", table: "twitch_clip_syncs", column: "user_id", owner: "user" },
  { key: "pending_clips", table: "pending_clips", column: "broadcaster_id", owner: "broadcaster" },
  { key: "commands", table: "commands", column: "channel_id", owner: "broadcaster" },
  { key: "vods", table: "vods", column: "broadcaster_id", owner: "broadcaster" },
  { key: "stream_events", table: "stream_events", column: "broadcaster_id", owner: "broadcaster" },
  { key: "stream_viewer_counts", table: "stream_viewer_counts", column: "broadcaster_id", owner: "broadcaster" },
  { key: "live_status", table: "broadcaster_live_status", column: "broadcaster_id", owner: "broadcaster" },
  { key: "system_events", table: "system_events", column: "broadcaster_id", owner: "broadcaster" },
  { key: "irl_geo_track", table: "irl_geo_track", column: "user_id", owner: "user" },

  // Cloud OBS and IRL ingest
  {
    key: "obs_instances",
    table: "obs_instances",
    column: "user_id",
    owner: "user",
    columns: "id, resolution, status, config_template, storage_quota_mb, used_storage_bytes, created_at, updated_at",
  },
  { key: "obs_auto_switcher", table: "obs_auto_switcher_configs", column: "user_id", owner: "user" },
  {
    key: "ingest_stream_keys",
    table: "ingest_stream_keys",
    column: "user_id",
    owner: "user",
    columns: "id, label, is_active, created_at, last_used_at",
  },
  {
    key: "ingest_output_keys",
    table: "ingest_output_keys",
    column: "user_id",
    owner: "user",
    columns: "id, key_id, label, is_active, created_at, last_used_at",
  },
  {
    key: "ingest_sessions",
    table: "ingest_sessions",
    column: "user_id",
    owner: "user",
    // Without stream_key_prefix, like the keys above.
    columns: "id, user_id, key_id, node_id, protocol, remote_ip, started_at, ended_at, last_bitrate_kbps",
  },
  { key: "ingest_session_stats", table: "ingest_session_stats", column: "user_id", owner: "user" },

  // Discord: live notifications for the user's channel
  { key: "discord_live_posts", table: "discord_live_posts", column: "user_id", owner: "user" },
  { key: "discord_live_roles", table: "discord_live_roles", column: "user_id", owner: "user" },

  // Discord community activity of the linked Discord account (keyed by Discord id)
  { key: "discord_activity_opt_outs", table: "discord_activity_opt_outs", column: "user_id", owner: "discord" },
  { key: "discord_daily_activity", table: "discord_daily_activity", column: "user_id", owner: "discord" },
  { key: "discord_voice_sessions", table: "discord_voice_sessions", column: "user_id", owner: "discord" },
  { key: "discord_server_membership", table: "discord_guild_members", column: "user_id", owner: "discord" },
  { key: "discord_voice_preferences", table: "discord_voice_owner_prefs", column: "discord_user_id", owner: "discord" },
  { key: "discord_voice_rename_blocks", table: "discord_voice_rename_blocks", column: "discord_user_id", owner: "discord" },
  { key: "discord_tickets", table: "discord_tickets", column: "opener_discord_user_id", owner: "discord" },
  { key: "discord_ticket_messages", table: "discord_ticket_messages", column: "author_discord_id", owner: "discord" },
];

/** Tables with a user_id or broadcaster_id column that the export leaves out, and why. */
export const EXPORT_EXCLUSIONS: Record<string, string> = {
  banned_accounts: "A banned account can't sign in to use the download; handled by hand on request.",
  cms_agent_keys: "Keys of admins' AI agents, not streamer accounts; the admin page lists them.",
  cms_authors: "Staff author profiles for the blog, not streamer accounts; handled by hand on request.",
};

/** Secrets that exist for the account but are never put in the file. */
export const SECRETS_NOT_EXPORTED = [
  "Twitch access and refresh tokens (encrypted)",
  "Discord access and refresh tokens (encrypted), if Discord is linked",
  "Cloud OBS WebSocket and viewer passwords (encrypted)",
  "IRL ingest stream keys and output keys",
] as const;
