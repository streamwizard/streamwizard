/**
 * The Discord part of "Download my data": EXPORT_TABLES in
 * data-export-tables.ts includes this list. Rows about somebody as a member are
 * found by their Discord ids. Rows of a server somebody added our bot to are
 * found by that server (owner "server").
 */

import type { ExportSpec } from "./data-export-tables";

/** What the user set up in their own Discord servers, and what the bot posted there. */
const OWN_SERVER_TABLES: ExportSpec[] = [
  {
    key: "discord_servers",
    table: "discord_servers",
    column: "user_id",
    owner: "user",
    // Without who added the bot: that can be someone else's id.
    columns: "guild_id, name, icon_hash, added_at, access_lost_at, ended_at, removed_at, created_at, updated_at",
    orderBy: ["guild_id"],
  },
  { key: "discord_server_settings", table: "discord_server_settings", column: "guild_id", owner: "server", orderBy: ["guild_id"] },
  {
    key: "discord_server_problems",
    table: "discord_server_problems",
    column: "guild_id",
    owner: "server",
    orderBy: ["guild_id", "feature", "code", "subject_id"],
  },
  { key: "discord_alert_targets", table: "discord_alert_targets", column: "guild_id", owner: "server", orderBy: ["id"] },
  { key: "discord_alert_posts", table: "discord_alert_posts", column: "guild_id", owner: "server", orderBy: ["id"] },
  { key: "discord_clip_rules", table: "discord_clip_rules", column: "guild_id", owner: "server", orderBy: ["id"] },
  { key: "discord_clip_posts", table: "discord_clip_posts", column: "guild_id", owner: "server", orderBy: ["rule_id", "twitch_clip_id"] },
  { key: "discord_recap_posts", table: "discord_recap_posts", column: "guild_id", owner: "server", orderBy: ["guild_id", "stream_id"] },
  {
    key: "discord_schedule_events",
    table: "discord_schedule_events",
    column: "guild_id",
    owner: "server",
    orderBy: ["guild_id", "twitch_segment_id"],
  },
  { key: "discord_role_rules", table: "discord_role_rules", column: "guild_id", owner: "server", orderBy: ["id"] },
  { key: "discord_message_schedules", table: "discord_message_schedules", column: "guild_id", owner: "server", orderBy: ["id"] },
  { key: "discord_stat_channels", table: "discord_stat_channels", column: "guild_id", owner: "server", orderBy: ["id"] },
  { key: "discord_queue_cards", table: "discord_queue_cards", column: "guild_id", owner: "server", orderBy: ["guild_id"] },
  { key: "discord_ticket_panels", table: "discord_ticket_panels", column: "guild_id", owner: "server", orderBy: ["id"] },
  {
    key: "discord_invite_links",
    table: "discord_invite_links",
    column: "guild_id",
    owner: "server",
    // Without who made the link: that is someone else's id.
    columns:
      "guild_id, code, name, source, channel_id, last_uses, max_uses, invite_created_at, expires_at, gone_at, created_at, updated_at",
    orderBy: ["guild_id", "code"],
  },
  // Only how many people came through a link: the joins themselves are other people's.
  {
    key: "discord_invite_crowds",
    table: "discord_invite_crowds",
    column: "guild_id",
    owner: "server",
    orderBy: ["guild_id", "code", "crowd_at"],
  },
  // Totals of the server, without anybody's id.
  { key: "discord_analytics_days", table: "discord_analytics_days", column: "guild_id", owner: "server", orderBy: ["guild_id", "day"] },
  { key: "discord_analytics_hours", table: "discord_analytics_hours", column: "guild_id", owner: "server", orderBy: ["guild_id", "hour_at"] },
  {
    key: "discord_analytics_channel_days",
    table: "discord_analytics_channel_days",
    column: "guild_id",
    owner: "server",
    orderBy: ["guild_id", "day", "channel_id"],
  },
  { key: "discord_analytics_history", table: "discord_analytics_history", column: "guild_id", owner: "server", orderBy: ["guild_id"] },
  { key: "discord_analytics_emoji_days", table: "discord_analytics_emoji_days", column: "guild_id", owner: "server", orderBy: ["guild_id", "day", "emoji"] },
  {
    key: "discord_analytics_streams",
    table: "discord_analytics_streams",
    column: "guild_id",
    owner: "server",
    orderBy: ["guild_id", "stream_id"],
  },
  {
    key: "discord_analytics_channels",
    table: "discord_analytics_channels",
    column: "guild_id",
    owner: "server",
    orderBy: ["guild_id", "channel_id"],
  },
  {
    key: "discord_workflow_messages",
    table: "discord_workflow_messages",
    column: "user_id",
    owner: "user",
    orderBy: ["channel_id", "message_id"],
  },

  // The same tables hold how StreamWizard's own server is set up. That one has
  // no owner among the accounts, so it is in nobody's export.
  { key: "discord_guild_settings", table: "discord_guild_settings", column: "guild_id", owner: "server", orderBy: ["id"] },
  { key: "discord_command_permissions", table: "discord_command_permissions", column: "guild_id", owner: "server", orderBy: ["id"] },
  {
    key: "discord_log_event_settings",
    table: "discord_log_event_settings",
    column: "guild_id",
    owner: "server",
    orderBy: ["guild_id", "event_type"],
  },
  {
    key: "discord_settings_changes",
    table: "discord_settings_audit",
    column: "guild_id",
    owner: "server",
    // Without who made the change: that can be someone else.
    columns: "id, guild_id, section, action, old_value, new_value, created_at",
    orderBy: ["created_at", "id"],
  },
  { key: "discord_built_messages", table: "discord_built_messages", column: "guild_id", owner: "server", orderBy: ["id"], pageSize: 100 },
  {
    key: "discord_announcements",
    table: "discord_announcements",
    column: "guild_id",
    owner: "server",
    // Without who wrote it: that can be someone else.
    columns:
      "id, guild_id, draft, posted, channel_id, status, scheduled_for, message_id, posted_at, last_error, created_at, updated_at",
    orderBy: ["id"],
    pageSize: 100,
  },
  { key: "discord_activity_settings", table: "discord_activity_settings", column: "guild_id", owner: "server", orderBy: ["id"] },
  {
    key: "discord_activity_ignored_channels",
    table: "discord_activity_ignored_channels",
    column: "guild_id",
    owner: "server",
    orderBy: ["id"],
  },
  { key: "discord_ticket_settings", table: "discord_ticket_settings", column: "guild_id", owner: "server", orderBy: ["id"] },
  { key: "discord_ticket_categories", table: "discord_ticket_categories", column: "guild_id", owner: "server", orderBy: ["id"] },
  {
    key: "discord_ticket_form_fields",
    table: "discord_ticket_form_fields",
    column: "category_id",
    owner: "server",
    embed: "discord_ticket_categories!discord_ticket_form_fields_category_id_fkey!inner()",
    ownerThrough: "discord_ticket_categories.guild_id",
    orderBy: ["category_id", "id"],
  },
  { key: "discord_ticket_products", table: "discord_ticket_products", column: "guild_id", owner: "server", orderBy: ["id"] },
  { key: "discord_ticket_tags", table: "discord_ticket_tags", column: "guild_id", owner: "server", orderBy: ["id"] },
  { key: "discord_voice_settings", table: "discord_voice_settings", column: "guild_id", owner: "server", orderBy: ["guild_id"] },
  { key: "discord_voice_hubs", table: "discord_voice_hubs", column: "guild_id", owner: "server", orderBy: ["id"] },
];

/** The user as a viewer in other streamers' servers. */
const VIEWER_TABLES: ExportSpec[] = [
  // Also a server of another account.
  {
    key: "discord_servers_bot_added_to",
    table: "discord_servers",
    column: "added_by_discord_user_id",
    owner: "discord",
    columns: "guild_id, name, added_by_discord_user_id, added_at, removed_at",
    orderBy: ["guild_id"],
  },
  { key: "discord_viewer_link", table: "discord_viewer_links", column: "discord_user_id", owner: "discord", orderBy: ["discord_user_id"] },
  {
    key: "discord_viewer_servers",
    table: "discord_server_viewers",
    column: "discord_user_id",
    owner: "discord",
    orderBy: ["guild_id", "discord_user_id"],
  },
  { key: "discord_roles_given", table: "discord_role_grants", column: "discord_user_id", owner: "discord", orderBy: ["id"] },
  // Also the roles that wait for a link, which only know the Twitch account.
  { key: "discord_roles_given_by_twitch", table: "discord_role_grants", column: "twitch_user_id", owner: "broadcaster", orderBy: ["id"] },
  { key: "discord_queue_places", table: "viewer_queue_entries", column: "discord_user_id", owner: "discord", orderBy: ["created_at", "id"] },
  { key: "discord_invite_joins", table: "discord_invite_joins", column: "discord_user_id", owner: "discord", orderBy: ["id"] },
  {
    key: "discord_invite_links_made",
    table: "discord_invite_links",
    column: "inviter_discord_user_id",
    owner: "discord",
    columns: "guild_id, code, source, channel_id, inviter_discord_user_id, invite_created_at, expires_at, gone_at",
    orderBy: ["guild_id", "code"],
  },
];

export const DISCORD_EXPORT_TABLES: ExportSpec[] = [
  // Discord: live notifications for the user's channel
  { key: "discord_live_posts", table: "discord_live_posts", column: "user_id", owner: "user", orderBy: ["created_at", "id"] },
  { key: "discord_live_roles", table: "discord_live_roles", column: "user_id", owner: "user", orderBy: ["discord_user_id"] },

  // Activity in Discord servers: our own, and streamers' who count per member (keyed by Discord id)
  { key: "discord_activity_opt_outs", table: "discord_activity_opt_outs", column: "user_id", owner: "discord", orderBy: ["guild_id", "user_id"] },
  { key: "discord_daily_activity", table: "discord_daily_activity", column: "user_id", owner: "discord", orderBy: ["activity_date", "id"] },
  { key: "discord_voice_sessions", table: "discord_voice_sessions", column: "user_id", owner: "discord", orderBy: ["joined_at", "id"] },
  { key: "discord_server_membership", table: "discord_guild_members", column: "user_id", owner: "discord", orderBy: ["id"] },
  { key: "discord_birthday", table: "discord_birthdays", column: "discord_user_id", owner: "discord", orderBy: ["guild_id", "discord_user_id"] },
  { key: "discord_voice_preferences", table: "discord_voice_owner_prefs", column: "discord_user_id", owner: "discord", orderBy: ["hub_id", "discord_user_id"] },
  { key: "discord_voice_rename_blocks", table: "discord_voice_rename_blocks", column: "discord_user_id", owner: "discord", orderBy: ["guild_id", "discord_user_id"] },
  // A ticket can be handed to somebody else. What its form holds belongs to the
  // person it was opened for (the next three), the rest to the opener now.
  {
    key: "discord_ticket_forms",
    table: "discord_tickets",
    column: "form_discord_user_id",
    owner: "discord",
    columns:
      "id, guild_id, ticket_number, form_discord_user_id, form_user_id, category, product, subject, description, references_message_url, created_at",
    orderBy: ["created_at", "id"],
  },
  {
    key: "discord_ticket_answers",
    table: "discord_ticket_answers",
    column: "ticket_id",
    owner: "discord",
    embed: "discord_tickets!discord_ticket_answers_ticket_id_fkey!inner()",
    ownerThrough: "discord_tickets.form_discord_user_id",
    orderBy: ["ticket_id", "position", "id"],
  },
  {
    key: "discord_ticket_form_files",
    table: "discord_ticket_messages",
    column: "ticket_id",
    owner: "discord",
    // The bot posts the files of a form, and no others.
    only: [
      ["author_is_bot", "eq", true],
      ["attachments", "neq", "[]"],
    ],
    columns: "ticket_id, attachments, created_at",
    embed: "discord_tickets!discord_ticket_messages_ticket_id_fkey!inner()",
    ownerThrough: "discord_tickets.form_discord_user_id",
    orderBy: ["created_at", "id"],
  },
  {
    key: "discord_tickets",
    table: "discord_tickets",
    column: "opener_discord_user_id",
    owner: "discord",
    // Everything but the form.
    columns:
      "id, guild_id, ticket_number, channel_id, opener_discord_user_id, opener_user_id, opener_name, category, status, priority, created_at, updated_at, created_by_discord_user_id, claimed_by_discord_user_id, claimed_by_name, claimed_at, first_response_at, last_message_at, last_message_by_staff, stale_warned_at, stale_closes_at, close_requested_at, close_requested_by, close_request_expires_at, closed_by_discord_user_id, closed_by_name, closed_at, close_code, close_reason, feedback_rating, feedback_comment, feedback_at, github_issue_number, github_issue_url, transcript_saved_at, transcript_message_count, transcript_purged_at, transcript_files_purged_at",
    orderBy: ["created_at", "id"],
  },
  { key: "discord_ticket_messages", table: "discord_ticket_messages", column: "author_discord_id", owner: "discord", orderBy: ["created_at", "id"] },
  {
    key: "discord_ticket_memberships",
    table: "discord_ticket_members",
    column: "discord_user_id",
    owner: "discord",
    // Without who added them: that is someone else's id.
    columns: "ticket_id, name, added_at",
    orderBy: ["ticket_id", "discord_user_id"],
  },
  {
    key: "discord_ticket_actions",
    table: "discord_ticket_events",
    column: "actor_discord_id",
    owner: "discord",
    // What they did themselves. The target is someone else.
    columns: "id, ticket_id, type, detail, created_at",
    orderBy: ["created_at", "id"],
  },
  {
    key: "discord_voice_channels",
    table: "discord_voice_channels",
    column: "owner_discord_user_id",
    owner: "discord",
    // Without banned_user_ids, which are other people.
    columns: "channel_id, guild_id, locked, hidden, created_at, updated_at",
    orderBy: ["channel_id"],
  },

  ...VIEWER_TABLES,
  ...OWN_SERVER_TABLES,
];
