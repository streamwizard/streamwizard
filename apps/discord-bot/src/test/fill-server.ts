import { idsIn, MEMBER_ID, OWNER_ID } from "./fake-bot";
import { functions, rowsOf, type Row } from "./fake-database";

// Only for tests: everything somebody can have set up in a server, all of it
// switched on. What the bot leaves alone in a server, it leaves alone although
// the settings are there.

/** The open ticket that is there. */
export const ticketIdIn = (guildId: string) => `00000000-0000-4000-8000-0000000000${guildId.slice(-2)}`;

export function fillServer(guildId: string): void {
  const ids = idsIn(guildId);
  functions.emit_platform_event = () => 1;
  rowsOf("discord_guild_settings").push({
    guild_id: guildId,
    welcome_enabled: true,
    welcome_channel_id: ids.general,
    join_role_id: ids.memberRole,
    verified_role_id: null,
    live_role_id: null,
    log_channel_id: ids.talk,
    log_ignored_channel_ids: [],
  });
  for (const event_type of ["voice.joined", "voice.left", "voice.moved", "invite.created", "invite.deleted"]) {
    rowsOf("discord_log_event_settings").push({ guild_id: guildId, event_type, enabled: true, channel_id: null });
  }
  rowsOf("discord_ticket_settings").push({
    guild_id: guildId,
    enabled: true,
    staff_role_id: ids.managerRole,
    category_id: ids.category,
    blocked_role_ids: [],
    max_open_per_user: null,
    claim_hides_from_other_staff: false,
    close_mode: "staff_only",
    close_on_member_leave: true,
    dm_on_close: false,
    dm_open_enabled: true,
    stale_after_hours: null,
    auto_close_after_hours: null,
    messages: null,
    working_hours: null,
  });
  for (const slug of ["bug", "question"]) {
    rowsOf("discord_ticket_categories").push({
      id: `category-${guildId}-${slug}`,
      guild_id: guildId,
      slug,
      name: slug,
      description: "",
      emoji: null,
      enabled: true,
      archived_at: null,
      discord_category_id: null,
      staff_role_ids: [],
      ping_role_ids: [],
      required_role_ids: [],
      member_limit: null,
      total_limit: null,
      cooldown_seconds: 0,
      channel_name_template: "ticket-[ticket.number]",
    });
  }
  rowsOf("discord_tickets").push(openTicket(guildId));
  rowsOf("discord_voice_hubs").push({
    id: `hub-${guildId}`,
    guild_id: guildId,
    lobby_channel_id: ids.lobby,
    category_id: null,
    name_template: "{username}'s channel",
    default_user_limit: 0,
    staff_role_ids: null,
    remember_owner_settings: false,
  });
}

const openTicket = (guildId: string): Row => ({
  id: ticketIdIn(guildId),
  guild_id: guildId,
  ticket_number: 1,
  channel_id: idsIn(guildId).ticket,
  status: "open",
  subject: "It broke",
  category: "bug",
  product: null,
  opener_discord_user_id: MEMBER_ID,
  opener_name: "Member",
  opener_user_id: "account-of-the-opener",
  claimed_by_discord_user_id: null,
  claimed_by_name: null,
  transcript_message_count: null,
  feedback_rating: null,
  created_at: "2026-01-01T00:00:00.000Z",
});

/** Makes it a streamer's server, with every switch on. Without a plan it is one that has ended. */
export function linkServer(guildId: string, patch: Row = {}, switches: Row = {}): Row {
  const row: Row = {
    guild_id: guildId,
    user_id: `owner-of-${guildId}`,
    name: `Server ${guildId.slice(-1)}`,
    icon_hash: null,
    added_by_discord_user_id: OWNER_ID,
    added_at: "2026-01-01T00:00:00.000Z",
    access_lost_at: null,
    ended_at: null,
    removed_at: null,
    has_plan: true,
    ...patch,
  };
  rowsOf("discord_servers").push(row);
  rowsOf("discord_server_settings").push({
    guild_id: guildId,
    ...Object.fromEntries(["alerts", "clips", "recap", "live_role", "schedule", "twitch_roles", "welcome", "join_role", "stats", "voice", "invites"].map((name) => [`${name}_enabled`, true])),
    ...switches,
  });
  return row;
}
