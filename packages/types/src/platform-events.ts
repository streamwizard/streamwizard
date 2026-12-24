/**
 * Platform event payloads (SW-334), keyed by event type. The event tables,
 * `PlatformEventType` and the lookup helpers live in `@repo/schemas/platform-events`;
 * see the header there for how to add an event type.
 */

/** `twitch_revoked`: 7 days after they disconnected StreamWizard on Twitch. `admin`: removed from web-admin's /users page. `inactive`: no activity for 24 months (rest-api's inactive-accounts job). */
export type UserDeletedReason = "requested" | "twitch_revoked" | "admin" | "inactive";
/**
 * `stream_not_found`: Twitch never listed the stream, even after retrying.
 * `ended_before_tracked`: stream.offline arrived while we were still waiting.
 */
export type StreamOnlineFailureReason = "stream_not_found" | "ended_before_tracked";
/** Where a ticket action came from: a Discord button or command, the web-admin dashboard, or the bot on its own (the stale sweeper). */
export type TicketEventSource = "discord" | "dashboard" | "system";

// ── Payloads ────────────────────────────────────────────────────────────────

/** Who a platform event is about. Every field is optional: older rows or a user without Twitch. */
interface SubjectIdentity {
  /** StreamWizard display name, only when there's no Twitch username. Never an email. */
  display_name?: string | null;
  twitch_username?: string | null;
  twitch_user_id?: string | null;
  discord_user_id?: string | null;
  /** Twitch profile picture, else the StreamWizard avatar. https only. */
  avatar_url?: string | null;
}

/** The admin behind a dashboard action, by Twitch username (users.name can hold an email). */
interface ActorIdentity {
  actor_twitch_username?: string | null;
  actor_avatar_url?: string | null;
}

/** A blog post, guide or Minecraft challenge, as the CMS admin actions report it. */
interface ContentEvent extends ActorIdentity {
  content_id: string;
  /** Same values as ContentType in @repo/cms. Null when the scheduler couldn't look the post up. */
  content_type: "blog" | "guide" | "challenge" | null;
  /** Empty for a post without one. Null when the scheduler couldn't look it up. */
  title: string | null;
  slug: string;
  /** The public page, when the post is (still) on the site. */
  url?: string | null;
}

/** A live post that nobody updated for a long time. */
export interface OutdatedPost {
  content_id: string;
  content_type: ContentEvent["content_type"];
  title: string;
  url: string | null;
  updated_at: string;
  /** In the last 30 days. */
  views: number;
}

interface SubscriptionFields {
  subscription_id?: string | null;
  product_id: string;
  plan_id: string;
  plan_name?: string | null;
  status?: string | null;
  expires_at?: string | null;
}

/**
 * The bot's own EventSub websocket, not a user. `service` names the process
 * that emitted it (streamwizard-bot today); `session_id` is Twitch's session.
 */
interface EventSubEvent {
  service: string;
  session_id?: string | null;
  /** Conduit shard the socket is bound to; missing on rows from before the bot ran shards */
  shard_id?: string;
  /**
   * Set instead of `shard_id` when one row stands for several shards that hit
   * the same thing within seconds of each other (a deploy, a network blip).
   * Per-shard details are merged: no `session_id`, the longest `downtime_ms`,
   * the highest `attempts`, every distinct `reason`.
   */
  shard_ids?: string[];
}

/** A Discord user as seen by the bot. */
export interface DiscordUserRef {
  id: string;
  username?: string | null;
  /** Server nickname or global display name. */
  display_name?: string | null;
  avatar_url?: string | null;
  bot?: boolean;
}

export interface DiscordChannelRef {
  id: string;
  name?: string | null;
  type?: string | null;
  parent_name?: string | null;
}

export interface DiscordRoleRef {
  id: string;
  name?: string | null;
  /** Hex, e.g. "#9146ff". */
  color?: string | null;
}

/** From the audit log. Null when the bot can't read it or found no entry. */
interface Moderation {
  moderator?: DiscordUserRef | null;
  reason?: string | null;
}

type Change<T = unknown> = { from: T; to: T };

/**
 * Every Discord server event. `discord_user_id` repeats `member.id` so the
 * dashboard and account deletion can match rows the same way as platform
 * events; the Twitch fields are set when the member linked StreamWizard.
 */
interface ServerEvent extends SubjectIdentity {
  guild_id: string;
}

interface MemberEvent extends ServerEvent {
  member: DiscordUserRef;
}

/** A ticket as the log sees it. `channel` is gone after close; the embed links the dashboard page. */
interface TicketEvent extends ServerEvent {
  ticket_id: string;
  ticket_number: number;
  /** Truncated to 100 characters. */
  subject: string;
  category: string;
  product?: string | null;
  opener: DiscordUserRef;
  channel: DiscordChannelRef;
  /** Where the action was taken: a Discord button, or the web-admin dashboard. */
  source: TicketEventSource;
  /** web-admin page for the ticket, when the bot knows the dashboard URL. */
  dashboard_url?: string | null;
}

export interface PlatformEventPayloads {
  "user.created": SubjectIdentity;
  "user.deleted": SubjectIdentity & ActorIdentity & { reason?: UserDeletedReason | null };
  "user.banned": SubjectIdentity &
    ActorIdentity & {
      /** Internal note from the admin. Shown in the log channel, never to the user. */
      reason?: string | null;
      /** Whether the linked Discord account was banned from the server too. */
      discord_banned?: boolean | null;
    };
  "user.unbanned": SubjectIdentity & ActorIdentity & { discord_unbanned?: boolean | null };
  /** Signup whose Twitch id another account already holds: no Twitch integration was created. */
  "user.twitch_conflict": SubjectIdentity & { existing_user_id?: string | null };
  /** Written by the trigger on user_roles. The actor is set for changes made in the dashboard. */
  "admin.role_granted": SubjectIdentity & ActorIdentity & { role: string };
  "admin.role_revoked": SubjectIdentity & ActorIdentity & { role: string };
  "feedback.submitted": SubjectIdentity & {
    feedback_id: string;
    title: string;
    category?: string | null;
    priority?: string | null;
    /** First 300 characters. */
    description?: string | null;
    /** The free-text contact field. Shown as plain text, never a mention. */
    contact?: string | null;
  };

  "clips.sync_started": SubjectIdentity & { sync_id: string; last_sync?: string | null };
  "clips.sync_completed": SubjectIdentity & { sync_id: string; clip_count: number; duration_seconds?: number | null };
  "clips.sync_failed": SubjectIdentity & { sync_id: string; duration_seconds?: number | null; error?: string | null };
  "twitch.token_refresh_failed": SubjectIdentity & { error: string; status?: number | null };
  "stream.online_failed": SubjectIdentity & {
    reason: StreamOnlineFailureReason;
    stream_id?: string | null;
    /** How long rest-api kept asking Twitch before giving up. */
    waited_seconds?: number | null;
  };

  /** First session after the bot started. */
  "eventsub.connected": EventSubEvent & { session_id: string | null };
  /** The socket died. `close_code` is Twitch's close code when there was one; `keepalive_silent_ms` when the bot gave up waiting for a keepalive. */
  "eventsub.connection_lost": EventSubEvent & { reason: string; close_code?: number | null; keepalive_silent_ms?: number | null };
  /** Back after an outage. `attempts` counts the reconnects it took. */
  "eventsub.reconnected": EventSubEvent & { session_id: string | null; downtime_ms: number; attempts: number };
  /** Twitch asked the bot to move to a new session and it did, with no gap. */
  "eventsub.session_migrated": EventSubEvent & { session_id: string | null };
  "eventsub.subscription_revoked": EventSubEvent & { subscription_type: string; status: string; reason: string };
  /** Connected, but the conduit shard could not be bound to the session after retries. Twitch may not deliver events. */
  "eventsub.conduit_update_failed": EventSubEvent & { error: string };

  "ticket.opened": TicketEvent;
  "ticket.claimed": TicketEvent & { actor: DiscordUserRef };
  "ticket.closed": TicketEvent & {
    /** Null when no person closed it: the channel was deleted, the opener left. */
    actor: DiscordUserRef | null;
    /** manual, inactivity, member_left, channel_deleted or force. */
    close_code?: string | null;
    close_reason?: string | null;
    claimer?: DiscordUserRef | null;
    duration_seconds?: number | null;
    message_count?: number | null;
  };
  "ticket.replied": TicketEvent & { author_name: string };
  /** The opener rated the closed ticket from its closing DM. `comment` is their own words, first 300 characters. */
  "ticket.feedback": TicketEvent & { rating: number; comment?: string | null };
  /**
   * A staff action on an open ticket. `change` is the timeline event type
   * (unclaimed, priority_changed, member_added, member_removed, moved,
   * transferred, renamed); `target` is the member it was about, `from`/`to`
   * the old and new value (a priority, a category name, a subject).
   */
  "ticket.updated": TicketEvent & {
    actor: DiscordUserRef | null;
    change: string;
    target?: DiscordUserRef | null;
    from?: string | null;
    to?: string | null;
  };
  "discord.linked": SubjectIdentity & { discord_username?: string | null; previous_discord_user_id?: string | null };
  "discord.unlinked": SubjectIdentity;
  "subscription.granted": SubjectIdentity & ActorIdentity & SubscriptionFields & { replaced_plan_ids?: string[] };
  "subscription.changed": SubjectIdentity &
    ActorIdentity &
    SubscriptionFields & {
      changes: Record<string, { from: string | null; to: string | null }>;
    };
  "subscription.revoked": SubjectIdentity & ActorIdentity & SubscriptionFields;
  "discord_settings.changed": ActorIdentity & {
    guild_id: string;
    section: string;
    action: string;
    /** Changed fields only. Values are channel ids, role ids, flags and lists of those. */
    changes: Record<string, { from: unknown; to: unknown }>;
  };
  "log.test": ActorIdentity;

  /** `scheduled`: the rest-api scheduler published it at its time, for the admin who scheduled it. */
  "content.published": ContentEvent & { first_publish: boolean; scheduled?: boolean };
  /** `scheduled`: a planned update that went live at its time. */
  "content.updated": ContentEvent & { minor_edit: boolean; scheduled?: boolean };
  "content.unpublished": ContentEvent;
  "content.archived": ContentEvent;
  "content.trashed": ContentEvent & { was_public: boolean };
  /** Emitted by cms_report_old_posts, at most once a month. */
  "content.outdated": {
    /** Not updated for this many days. */
    days: number;
    /** How many posts there are; `posts` holds the most read ones. */
    total: number;
    posts: OutdatedPost[];
  };
  /** `update`: it is about a planned update to a live post, here and in the two below. */
  "content.scheduled": ContentEvent & { publish_at: string; update?: boolean };
  "content.unscheduled": ContentEvent & { update?: boolean };
  /** The post went back to a draft, or stays live as it was; `publish_at` is the time it missed, `error` says why, in words for a person. */
  "content.schedule_failed": ContentEvent & { publish_at?: string | null; error: string; update?: boolean };
  /** Emitted by cms_add_comment, once per comment. */
  "content.commented": ContentEvent & {
    comment_id: string;
    /** A reply in a thread, not a new one. */
    reply: boolean;
    /** The heading it is about, when it is about one. */
    section?: string | null;
    /** The text of the post it is about, when it is about one. First 200 characters. */
    quote?: string | null;
    /** First 200 characters. */
    excerpt: string;
    /**
     * Discord ids of the admins it mentions, looked up by the database. The
     * only accounts a log message ever notifies.
     */
    mention_discord_ids: string[];
  };
  /**
   * Emitted by cms_set_review_state, and by cms_agent_create_draft for a draft
   * an admin's AI agent made. Only the states that ask something of someone.
   */
  "content.review_changed": ContentEvent & { state: "requested" | "changes"; agent_name?: string | null };
  /**
   * A reader of the site commented and an admin has to approve it. Emitted by
   * post_reader_comment, once until nothing waits on that post anymore. Neither
   * this one nor the next says who it was or what they wrote.
   */
  "content.reader_comment_waiting": ContentEvent;
  /** Emitted by report_reader_comment for the first open report on a comment. */
  "content.reader_comment_reported": ContentEvent;

  "member.joined": MemberEvent & { account_created_at?: string | null; member_count?: number | null };
  "member.left": MemberEvent & { joined_at?: string | null; roles?: DiscordRoleRef[]; member_count?: number | null };
  "member.kicked": MemberEvent & Moderation & { joined_at?: string | null; roles?: DiscordRoleRef[] };
  "member.banned": MemberEvent & Moderation;
  "member.unbanned": MemberEvent & Moderation;
  "member.timed_out": MemberEvent & Moderation & { until: string };
  "member.timeout_removed": MemberEvent & Moderation;
  "member.nickname_changed": MemberEvent & Moderation & { before: string | null; after: string | null };
  "member.roles_changed": MemberEvent & Moderation & { added: DiscordRoleRef[]; removed: DiscordRoleRef[] };

  "message.edited": MemberEvent & {
    channel: DiscordChannelRef;
    message_id: string;
    url: string;
    /** Null when the old version wasn't cached. */
    before: string | null;
    after: string | null;
  };
  "message.deleted": ServerEvent &
    Moderation & {
      /** Missing when the message wasn't cached. */
      member?: DiscordUserRef | null;
      channel: DiscordChannelRef;
      message_id: string;
      content: string | null;
      attachments?: string[];
      sent_at?: string | null;
    };
  "message.bulk_deleted": ServerEvent &
    Moderation & {
      channel: DiscordChannelRef;
      count: number;
      /** Cached messages only, oldest first, as "name: text". */
      lines: string[];
    };

  "role.created": ServerEvent & Moderation & { role: DiscordRoleRef; permissions?: string[] };
  "role.updated": ServerEvent &
    Moderation & {
      role: DiscordRoleRef;
      changes: Record<string, Change>;
      permissions_added?: string[];
      permissions_removed?: string[];
    };
  "role.deleted": ServerEvent & Moderation & { role: DiscordRoleRef };

  "channel.created": ServerEvent & Moderation & { channel: DiscordChannelRef };
  "channel.updated": ServerEvent &
    Moderation & { channel: DiscordChannelRef; changes: Record<string, Change>; overwrites_changed?: boolean };
  "channel.deleted": ServerEvent & Moderation & { channel: DiscordChannelRef };

  "server.updated": ServerEvent & Moderation & { changes: Record<string, Change> };

  "invite.created": ServerEvent & {
    code: string;
    channel?: DiscordChannelRef | null;
    inviter?: DiscordUserRef | null;
    max_uses?: number | null;
    expires_at?: string | null;
    temporary?: boolean;
  };
  "invite.deleted": ServerEvent & { code: string; channel?: DiscordChannelRef | null };

  "voice.joined": MemberEvent & { channel: DiscordChannelRef };
  "voice.left": MemberEvent & { channel: DiscordChannelRef };
  "voice.moved": MemberEvent & { from: DiscordChannelRef; to: DiscordChannelRef };
}
