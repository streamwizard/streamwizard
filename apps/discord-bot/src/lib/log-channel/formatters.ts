import { escapeMarkdown, type APIEmbedField, type EmbedBuilder } from "discord.js";
import { isPlatformEventType, type PlatformEventType } from "@repo/schemas/platform-events";
import type { PlatformEventPayloads } from "@repo/types/platform-events";
import type { PlatformEvent } from "@repo/supabase/queries/platform/events";
import { formatTicketNumber } from "@repo/supabase/queries/tickets/tickets";
import {
  DESCRIPTION_MAX,
  base,
  bold,
  changeLines,
  channelMention,
  code,
  codeList,
  describeLines,
  discordDate,
  discordDay,
  discordMention,
  discordUser,
  duration,
  field,
  formatNumber,
  httpsUrl,
  literal,
  plain,
  quote,
  sentenceCase,
  setAuthor,
  truncate,
  twitchLink,
  twitchUrl,
  withMember,
  type Formatter,
} from "./embed-kit";
import { scheduledText, scheduleFailedText, unscheduledText } from "./schedule-text";
import { SERVER_FORMATTERS } from "./server-formatters";

export { formatSettingValue } from "./embed-kit";

// One embed per event type (SW-334). Platform events live here; Discord
// server events in server-formatters.ts.
//
// Layout, top to bottom:
//   author     who it's about (the admin, for dashboard events), with avatar
//   title      emoji + event label
//   thumbnail  the user's profile picture
//   body       one sentence, then inline fields (identity, plan, who did it)
//   footer     event number, and when it happened (not when it was posted)

interface Identity {
  display_name?: string | null;
  twitch_username?: string | null;
  twitch_user_id?: string | null;
  discord_user_id?: string | null;
  avatar_url?: string | null;
  actor_twitch_username?: string | null;
  actor_avatar_url?: string | null;
}

/** Plain name for sentences and the author line: Twitch login, else display name. */
function subjectName(payload: Identity): string | null {
  return payload.twitch_username ?? payload.display_name ?? null;
}

/** Author line and thumbnail for the user the event is about. */
function withSubject(embed: EmbedBuilder, payload: Identity): EmbedBuilder {
  const avatar = httpsUrl(payload.avatar_url);
  setAuthor(embed, subjectName(payload), avatar, twitchUrl(payload.twitch_username));
  if (avatar) embed.setThumbnail(avatar);
  return embed;
}

/** Author line for the admin behind a dashboard action. */
function withActor(embed: EmbedBuilder, payload: Identity): EmbedBuilder {
  return setAuthor(
    embed,
    payload.actor_twitch_username,
    payload.actor_avatar_url,
    twitchUrl(payload.actor_twitch_username),
  );
}

/** Which conduit shard an EventSub row is about. */
type ShardOrigin = { shard_id?: string; shard_ids?: string[] };

// A row with `shard_ids` stands for several shards that hit the same thing
// together; the bot merges those so the channel gets one row, not one each.
function shardField(payload: ShardOrigin): APIEmbedField[] {
  if (payload.shard_ids?.length) return field(`Shards (${payload.shard_ids.length})`, codeList(payload.shard_ids));
  return field("Shard", payload.shard_id != null ? code(payload.shard_id) : null);
}

/** " on 4 shards" for a merged row, nothing for a single shard. */
function onShards(payload: ShardOrigin): string {
  return payload.shard_ids?.length ? ` on ${payload.shard_ids.length} shards` : "";
}

// The subject is always identifiable: Twitch, else display name, else the
// StreamWizard user id from the row.
function identityFields(payload: Identity, event: PlatformEvent): APIEmbedField[] {
  const twitch = twitchLink(payload.twitch_username);
  const account = twitch ? null : plain(payload.display_name);
  return [
    ...field("Twitch", twitch),
    ...field("Twitch ID", code(payload.twitch_user_id)),
    ...field("Account", account),
    ...field("User ID", !twitch && !account ? code(event.subject_user_id) : null),
    ...field("Discord", discordMention(payload.discord_user_id)),
  ];
}

interface PlanPayload extends Identity {
  product_id?: string;
  plan_id?: string;
  plan_name?: string | null;
  status?: string | null;
  expires_at?: string | null;
}

function planName(payload: PlanPayload): string {
  return escapeMarkdown(payload.plan_name ?? payload.plan_id ?? "a plan");
}

function planFields(payload: PlanPayload): APIEmbedField[] {
  return [
    ...field("Plan", plain(payload.plan_name) ?? code(payload.plan_id)),
    ...field("Product", code(payload.product_id)),
    ...field("Status", sentenceCase(payload.status)),
    ...field("Expires", discordDate(payload.expires_at), false),
  ];
}

function byField(label: string, payload: Identity): APIEmbedField[] {
  return field(label, twitchLink(payload.actor_twitch_username));
}

// A role changed in the dashboard names its admin: by Twitch, else by user id.
// A row written straight to the database has no actor.
function roleChangedBy(payload: Identity, event: PlatformEvent): APIEmbedField[] {
  return field("By", twitchLink(payload.actor_twitch_username) ?? code(event.actor_user_id) ?? "Database");
}

// ── Tickets ─────────────────────────────────────────────────────────────────

type TicketPayload = Partial<PlatformEventPayloads["ticket.opened"]>;

const ticketNumber = (payload: TicketPayload) =>
  payload.ticket_number ? formatTicketNumber(payload.ticket_number) : "a ticket";

/** "ticket #0012" linked to the dashboard page when the bot knows it, else the channel mention. */
function ticketLink(payload: TicketPayload): string {
  const label = `ticket ${ticketNumber(payload)}`;
  const url = httpsUrl(payload.dashboard_url);
  if (url) return `[${label}](${url})`;
  return channelMention(payload.channel?.id) ? `${label} (${channelMention(payload.channel?.id)})` : label;
}

const fromDashboard = (payload: TicketPayload) => (payload.source === "dashboard" ? " from the dashboard" : "");

// A close nobody clicked for has no actor, so the sentence says why instead of who.
const SYSTEM_CLOSE_CAUSES: Record<string, string> = {
  channel_deleted: " because its channel was deleted",
  member_left: " because the opener left the server",
  inactivity: " after going quiet",
};

/** "★★★★☆ (4/5)" for a rating; the number alone when it is out of range. */
function stars(rating: number | undefined): string {
  if (typeof rating !== "number" || rating < 1 || rating > 5) return String(rating ?? "?");
  return `${"★".repeat(rating)}${"☆".repeat(5 - rating)} (${rating}/5)`;
}

// Leaves a leading "[" alone, so a linked "[ticket #0012](…)" still starts with a capital.
const upperFirst = (text: string) => text.replace(/[a-z]/, (letter) => letter.toUpperCase());

function ticketFields(payload: TicketPayload, event: PlatformEvent): APIEmbedField[] {
  return [
    ...field("Subject", plain(payload.subject), false),
    ...field("Category", sentenceCase(payload.category)),
    ...field("Product", sentenceCase(payload.product)),
    ...field("Opened by", discordUser(payload.opener, "Unknown")),
    ...field(
      "StreamWizard",
      twitchLink(payload.twitch_username) ?? (payload.opener ? null : code(event.subject_user_id)),
    ),
  ];
}

// ── Blog, guides and challenges ─────────────────────────────────────────────

type ContentPayload = Partial<PlatformEventPayloads["content.unpublished"]>;

const CONTENT_KIND = { blog: "blog post", guide: "guide", challenge: "Minecraft challenge" } as const;

const contentKind = (payload: ContentPayload) =>
  payload.content_type ? CONTENT_KIND[payload.content_type] : "post";

// The title, linked to the live page when there is one. Brackets would end
// the markdown link early, so they're dropped from a linked title.
function contentTitle(payload: ContentPayload): string {
  // Looked up and not found: the admin's search finds a post by its id.
  if (payload.title === null && payload.content_id) return code(payload.content_id) ?? "Untitled";
  // A draft can hold a title of any length; an embed can't.
  const title = truncate(payload.title?.trim() || "Untitled", 200);
  const url = httpsUrl(payload.url);
  return url ? `[${escapeMarkdown(title).replace(/[[\]]/g, "")}](${url})` : bold(title, "Untitled");
}

const contentName = (payload: ContentPayload) => `${contentKind(payload)} ${contentTitle(payload)}`;

function contentFields(payload: ContentPayload): APIEmbedField[] {
  return [...field("Slug", code(payload.slug)), ...byField("By", payload)];
}

type PlatformOnly = Exclude<PlatformEventType, keyof typeof SERVER_FORMATTERS>;

const msToSeconds = (ms?: number | null): number | null =>
  typeof ms === "number" && Number.isFinite(ms) ? Math.round(ms / 1000) : null;

const PLATFORM_FORMATTERS: { [T in PlatformOnly]: Formatter<T> } = {
  "user.created": (payload, event) =>
    withSubject(base(event, "user.created"), payload)
      .setDescription(`${bold(subjectName(payload), "Someone")} just signed up for StreamWizard.`)
      .addFields(identityFields(payload, event)),

  "user.deleted": (payload, event) =>
    withSubject(base(event, "user.deleted"), payload)
      .setDescription(
        payload.reason === "twitch_revoked"
          ? `Removed ${bold(subjectName(payload), "a user")}'s account and data. They disconnected StreamWizard on Twitch.`
          : payload.reason === "admin"
            ? `An admin removed ${bold(subjectName(payload), "a user")}'s account and data.`
            : payload.reason === "inactive"
              ? `Removed ${bold(subjectName(payload), "a user")}'s account and data after 24 months without activity.`
              : `Removed ${bold(subjectName(payload), "a user")}'s account and data.`,
      )
      .addFields([
        ...identityFields(payload, event),
        ...field("Reason", sentenceCase(payload.reason)),
        ...byField("Deleted by", payload),
      ]),

  "user.banned": (payload, event) =>
    withSubject(base(event, "user.banned"), payload)
      .setDescription(
        payload.discord_banned
          ? `${bold(subjectName(payload), "A user")} is banned from StreamWizard and the Discord server.`
          : `${bold(subjectName(payload), "A user")} is banned from StreamWizard.`,
      )
      .addFields([
        ...field("Reason", plain(payload.reason), false),
        ...identityFields(payload, event),
        ...byField("Banned by", payload),
      ]),

  "user.unbanned": (payload, event) =>
    withSubject(base(event, "user.unbanned"), payload)
      .setDescription(
        payload.discord_unbanned
          ? `${bold(subjectName(payload), "A user")} can sign in again and rejoin the Discord server.`
          : `${bold(subjectName(payload), "A user")} can sign in again.`,
      )
      .addFields([...identityFields(payload, event), ...byField("Unbanned by", payload)]),

  "user.twitch_conflict": (payload, event) =>
    withSubject(base(event, "user.twitch_conflict"), payload)
      .setDescription(
        `${bold(subjectName(payload), "Someone")} signed up, but another account already holds this Twitch ID. ` +
          "Their account has no Twitch connection until an admin sorts it out.",
      )
      .addFields([...identityFields(payload, event), ...field("Account holding it", code(payload.existing_user_id))]),

  "admin.role_granted": (payload, event) =>
    withSubject(base(event, "admin.role_granted"), payload)
      .setDescription(`${bold(subjectName(payload), "A user")} is now **${escapeMarkdown(payload.role ?? "admin")}**.`)
      .addFields([...identityFields(payload, event), ...roleChangedBy(payload, event)]),

  "admin.role_revoked": (payload, event) =>
    withSubject(base(event, "admin.role_revoked"), payload)
      .setDescription(
        `${bold(subjectName(payload), "A user")} is no longer **${escapeMarkdown(payload.role ?? "admin")}**.`,
      )
      .addFields([...identityFields(payload, event), ...roleChangedBy(payload, event)]),

  "feedback.submitted": (payload, event) =>
    describeLines(withSubject(base(event, "feedback.submitted"), payload), [
      `${bold(subjectName(payload), "Someone")} sent feedback: **${escapeMarkdown(payload.title ?? "Untitled")}**`,
      payload.description ? quote(payload.description, "No description") : "",
    ]).addFields([
      ...field("Category", sentenceCase(payload.category)),
      ...field("Priority", sentenceCase(payload.priority)),
      ...field("Contact", plain(payload.contact)),
      ...identityFields(payload, event),
      ...field("Feedback ID", code(payload.feedback_id)),
    ]),

  "clips.sync_started": (payload, event) =>
    withSubject(base(event, "clips.sync_started"), payload)
      .setDescription(`Syncing ${bold(subjectName(payload), "a user")}'s Twitch clips.`)
      .addFields([
        ...identityFields(payload, event),
        ...field("Previous sync", discordDate(payload.last_sync, "First sync"), false),
      ]),

  "clips.sync_completed": (payload, event) =>
    withSubject(base(event, "clips.sync_completed"), payload)
      .setDescription(
        `Synced ${typeof payload.clip_count === "number" ? formatNumber(payload.clip_count) : "some"} clip${payload.clip_count === 1 ? "" : "s"} for ${bold(subjectName(payload), "a user")}.`,
      )
      .addFields([...identityFields(payload, event), ...field("Took", duration(payload.duration_seconds))]),

  "clips.sync_failed": (payload, event) =>
    withSubject(base(event, "clips.sync_failed"), payload)
      .setDescription(`Clip sync for ${bold(subjectName(payload), "a user")} failed.`)
      .addFields([
        ...field("Error", payload.error ? quote(payload.error, "Unknown") : "*Unknown*", false),
        ...identityFields(payload, event),
        ...field("Failed after", duration(payload.duration_seconds)),
      ]),

  "twitch.token_refresh_failed": (payload, event) =>
    withSubject(base(event, "twitch.token_refresh_failed"), payload)
      .setDescription(
        `Couldn't refresh ${bold(subjectName(payload), "a user")}'s Twitch token. Their StreamWizard features stop working until they log in again.`,
      )
      .addFields([
        ...field("Error", payload.error ? quote(payload.error, "Unknown") : "*Unknown*", false),
        ...field("Status", payload.status ? String(payload.status) : null),
        ...identityFields(payload, event),
      ]),

  "stream.online_failed": (payload, event) =>
    describeLines(withSubject(base(event, "stream.online_failed"), payload), [
      `${bold(subjectName(payload), "A user")} went live, but StreamWizard couldn't start tracking the stream.`,
      payload.reason === "stream_not_found"
        ? "Twitch reported the stream online, but still didn't list it after we kept checking."
        : payload.reason === "ended_before_tracked"
          ? "The stream ended before Twitch listed it. Probably a quick restart."
          : "",
    ]).addFields([
      ...field("Reason", code(payload.reason)),
      ...field("Stream ID", code(payload.stream_id)),
      ...field("Waited", payload.waited_seconds != null ? `${payload.waited_seconds}s` : null),
      ...identityFields(payload, event),
    ]),

  // EventSub connection events come from streamwizard-bot, not a user, so no
  // author or identity fields. `service` names the process, `shard_id` the
  // conduit shard (absent on rows from before the bot ran shards).
  "eventsub.connected": (payload, event) =>
    describeLines(base(event, "eventsub.connected"), [
      `${bold(payload.service, "The bot")} started and is listening for Twitch events again${onShards(payload)}.`,
    ]).addFields([...shardField(payload), ...field("Session", code(payload.session_id))]),

  "eventsub.connection_lost": (payload, event) =>
    describeLines(base(event, "eventsub.connection_lost"), [
      `${bold(payload.service, "The bot")} lost its EventSub connection to Twitch${onShards(payload)}. It reconnects on its own; a reconnected row follows once it's back.`,
    ]).addFields([
      ...shardField(payload),
      ...field("Reason", plain(payload.reason)),
      ...field("Close code", payload.close_code != null ? code(String(payload.close_code)) : null),
      ...field("Silent for", duration(msToSeconds(payload.keepalive_silent_ms))),
    ]),

  "eventsub.reconnected": (payload, event) => {
    const downFor = duration(msToSeconds(payload.downtime_ms));
    return describeLines(base(event, "eventsub.reconnected"), [
      `${bold(payload.service, "The bot")} is back on EventSub${onShards(payload)}${downFor ? ` after ${downFor}` : ""}. Events sent while it was down are gone; Twitch doesn't replay them.`,
    ]).addFields([
      ...shardField(payload),
      // On a merged row this is the shard that was down longest.
      ...field(payload.shard_ids?.length ? "Down for (longest)" : "Down for", downFor),
      ...field("Attempts", typeof payload.attempts === "number" ? formatNumber(payload.attempts) : null),
      ...field("Session", code(payload.session_id)),
    ]);
  },

  "eventsub.session_migrated": (payload, event) =>
    describeLines(base(event, "eventsub.session_migrated"), [
      `Twitch moved ${bold(payload.service, "the bot")} to a new EventSub session${onShards(payload)}. Routine, not an outage; nothing was missed.`,
    ]).addFields([...shardField(payload), ...field("Session", code(payload.session_id))]),

  "eventsub.subscription_revoked": (payload, event) =>
    describeLines(base(event, "eventsub.subscription_revoked"), [
      "Twitch revoked an EventSub subscription. That channel stops sending this event until the user logs in to StreamWizard again.",
    ]).addFields([
      ...shardField(payload),
      ...field("Subscription", code(payload.subscription_type)),
      ...field("Status", code(payload.status)),
      ...field("Reason", plain(payload.reason), false),
    ]),

  "eventsub.conduit_update_failed": (payload, event) =>
    describeLines(base(event, "eventsub.conduit_update_failed"), [
      `${bold(payload.service, "The bot")} is connected but couldn't bind the conduit shard to its session after retries. Twitch may not be delivering events. Check it now.`,
    ]).addFields([...shardField(payload), ...field("Error", quote(payload.error, "Unknown"), false)]),

  "ticket.opened": (payload, event) =>
    withMember(base(event, "ticket.opened"), payload.opener)
      .setDescription(`${discordUser(payload.opener, "Someone")} opened ${ticketLink(payload)}.`)
      .addFields(ticketFields(payload, event)),

  "ticket.claimed": (payload, event) =>
    withMember(base(event, "ticket.claimed"), payload.opener)
      .setDescription(
        `${discordUser(payload.actor, "Someone")} claimed ${ticketLink(payload)}${fromDashboard(payload)}.`,
      )
      .addFields(ticketFields(payload, event)),

  "ticket.closed": (payload, event) =>
    withMember(base(event, "ticket.closed"), payload.opener)
      .setDescription(
        payload.actor
          ? `${discordUser(payload.actor, "Someone")} closed ${ticketLink(payload)}${fromDashboard(payload)}.`
          : `${upperFirst(ticketLink(payload))} was closed${SYSTEM_CLOSE_CAUSES[payload.close_code ?? ""] ?? ""}.`,
      )
      .addFields([
        ...ticketFields(payload, event),
        ...field("Reason", plain(payload.close_reason), false),
        ...field("Claimed by", payload.claimer ? discordUser(payload.claimer, "Unknown") : "Unclaimed"),
        ...field("Open for", duration(payload.duration_seconds)),
        ...field("Messages", typeof payload.message_count === "number" ? formatNumber(payload.message_count) : null),
      ]),

  "ticket.replied": (payload, event) =>
    withMember(base(event, "ticket.replied"), payload.opener)
      .setDescription(`${bold(payload.author_name, "Staff")} replied to ${ticketLink(payload)} from the dashboard.`)
      .addFields(ticketFields(payload, event)),

  "ticket.feedback": (payload, event) =>
    withMember(base(event, "ticket.feedback"), payload.opener)
      .setDescription(`${discordUser(payload.opener, "The opener")} rated ${ticketLink(payload)} ${stars(payload.rating)}.`)
      // No comment means no field. quote() would turn a missing one into "**".
      .addFields([
        ...ticketFields(payload, event),
        ...field("Comment", payload.comment?.trim() ? quote(payload.comment, "") : null, false),
      ]),

  "ticket.updated": (payload, event) => {
    const actor = payload.actor ? discordUser(payload.actor, "Someone") : "StreamWizard";
    const ticket = ticketLink(payload);
    const target = discordUser(payload.target, "someone");
    const sentences: Record<string, string> = {
      unclaimed: `${actor} released ${ticket}`,
      priority_changed: payload.to
        ? `${actor} set ${ticket} to ${plain(payload.to)} priority`
        : `${actor} cleared the priority of ${ticket}`,
      member_added: `${actor} added ${target} to ${ticket}`,
      member_removed: `${actor} removed ${target} from ${ticket}`,
      moved: `${actor} moved ${ticket} to ${plain(payload.to) ?? "another category"}`,
      transferred: `${actor} handed ${ticket} to ${target}`,
      renamed: `${actor} changed the subject of ${ticket}`,
      close_requested: `${actor} asked to close ${ticket}`,
      close_request_accepted: `${actor} accepted the request to close ${ticket}`,
      close_request_rejected: `${actor} kept ${ticket} open after ${target} asked to close it`,
      close_request_expired: `Nobody answered the request to close ${ticket} in time; it stays open`,
    };
    return withMember(base(event, "ticket.updated"), payload.opener)
      .setDescription(`${sentences[payload.change ?? ""] ?? `${actor} changed ${ticket}`}${fromDashboard(payload)}.`)
      .addFields([
        ...ticketFields(payload, event),
        ...field("Was", payload.change === "unclaimed" ? null : plain(payload.from)),
      ]);
  },

  "discord.linked": (payload, event) =>
    withSubject(base(event, "discord.linked"), payload)
      .setDescription(
        `${bold(subjectName(payload), "A user")} linked ${discordMention(payload.discord_user_id) ?? "a Discord account"}.`,
      )
      .addFields([
        ...identityFields(payload, event),
        ...field("Replaced", discordMention(payload.previous_discord_user_id)),
      ]),

  "discord.unlinked": (payload, event) =>
    withSubject(base(event, "discord.unlinked"), payload)
      .setDescription(`${bold(subjectName(payload), "A user")} unlinked their Discord account.`)
      .addFields(identityFields(payload, event)),

  "subscription.granted": (payload, event) =>
    withSubject(base(event, "subscription.granted"), payload)
      .setDescription(`${bold(subjectName(payload), "A user")} now has **${planName(payload)}**.`)
      .addFields([
        ...identityFields(payload, event),
        ...planFields(payload),
        ...field("Replaced", codeList(payload.replaced_plan_ids)),
        ...byField("Granted by", payload),
      ]),

  "subscription.changed": (payload, event) => {
    const changes = Object.entries(payload.changes ?? {}).map(([key, change]) =>
      key === "expires_at"
        ? `**Expires** ${discordDate(change.from)} → ${discordDate(change.to)}`
        : `**${sentenceCase(key)}** ${sentenceCase(change.from) ?? "none"} → ${sentenceCase(change.to) ?? "none"}`,
    );
    const summary = `${bold(subjectName(payload), "A user")}'s **${planName(payload)}** plan changed.`;
    return describeLines(withSubject(base(event, "subscription.changed"), payload), [summary, ...changes]).addFields([
      ...identityFields(payload, event),
      ...planFields(payload),
      ...byField("Changed by", payload),
    ]);
  },

  "subscription.revoked": (payload, event) =>
    withSubject(base(event, "subscription.revoked"), payload)
      .setDescription(`${bold(subjectName(payload), "A user")} lost **${planName(payload)}**.`)
      .addFields([...identityFields(payload, event), ...planFields(payload), ...byField("Revoked by", payload)]),

  "discord_settings.changed": (payload, event) => {
    const who = bold(payload.actor_twitch_username, "Someone");
    const section = escapeMarkdown(payload.section ?? "dashboard");
    const changes = changeLines(payload.changes);
    const summary = changes.length
      ? `${who} changed the **${section}** settings.`
      : `${who} ran \`${payload.action}\` in **${section}**.`;
    return describeLines(withActor(base(event, "discord_settings.changed"), payload), [summary, ...changes]);
  },

  "content.published": (payload, event) =>
    withActor(base(event, "content.published"), payload)
      .setDescription(
        payload.first_publish === false
          ? `The ${contentKind(payload)} ${contentTitle(payload)} is back on the site.`
          : `New ${contentKind(payload)} on the site: ${contentTitle(payload)}.`,
      )
      .addFields([
        ...contentFields(payload),
        ...field("How", payload.scheduled ? "Scheduled" : null),
      ]),

  "content.updated": (payload, event) =>
    withActor(base(event, "content.updated"), payload)
      .setDescription(
        payload.minor_edit
          ? `Small fix to the ${contentKind(payload)} ${contentTitle(payload)}. The "Updated" date stays the same.`
          : `The ${contentKind(payload)} ${contentTitle(payload)} was updated on the site.`,
      )
      .addFields([...contentFields(payload), ...field("How", payload.scheduled ? "Scheduled" : null)]),

  "content.unpublished": (payload, event) =>
    withActor(base(event, "content.unpublished"), payload)
      .setDescription(`The ${contentKind(payload)} ${contentTitle(payload)} is off the site and back to a draft.`)
      .addFields(contentFields(payload)),

  "content.archived": (payload, event) =>
    withActor(base(event, "content.archived"), payload)
      .setDescription(`The ${contentKind(payload)} ${contentTitle(payload)} is archived and off the site.`)
      .addFields(contentFields(payload)),

  "content.trashed": (payload, event) =>
    withActor(base(event, "content.trashed"), payload)
      .setDescription(
        payload.was_public
          ? `The ${contentKind(payload)} ${contentTitle(payload)} was taken off the site and moved to the trash.`
          : `The draft ${contentKind(payload)} ${contentTitle(payload)} was moved to the trash.`,
      )
      .addFields(contentFields(payload)),

  "content.outdated": (payload, event) => {
    const posts = Array.isArray(payload.posts) ? payload.posts : [];
    const more = Math.max((payload.total ?? 0) - posts.length, 0);
    return base(event, "content.outdated").setDescription(
      truncate(
        [
          `People still open these posts, and nobody has updated them for ${payload.days ?? 180} days or more. Worth a check.`,
          "",
          ...posts.map(
            (post) =>
              `• ${contentTitle({ ...post, title: truncate(post.title, 80) })}: ${formatNumber(post.views)} ${post.views === 1 ? "view" : "views"} in 30 days, last updated ${discordDay(post.updated_at)}`,
          ),
          ...(more > 0 ? [`And ${formatNumber(more)} more.`] : []),
        ].join("\n"),
        DESCRIPTION_MAX,
      ),
    );
  },

  "content.scheduled": (payload, event) =>
    withActor(base(event, "content.scheduled"), payload)
      .setDescription(scheduledText(contentName(payload), payload))
      .addFields(contentFields(payload)),

  "content.unscheduled": (payload, event) =>
    withActor(base(event, "content.unscheduled"), payload)
      .setDescription(unscheduledText(contentName(payload), payload))
      .addFields(contentFields(payload)),

  "content.schedule_failed": (payload, event) =>
    withActor(base(event, "content.schedule_failed"), payload)
      .setDescription(scheduleFailedText(contentName(payload), payload))
      .addFields([...field("Why", plain(payload.error), false), ...contentFields(payload)]),

  // The mentions and the button are in message.ts: neither is part of the embed.
  "content.commented": (payload, event) =>
    withActor(base(event, "content.commented"), payload)
      .setDescription(
        `${bold(payload.actor_twitch_username, "An admin")} ${payload.reply ? "replied to a comment" : "commented"} on the ${contentKind(payload)} ${contentTitle(payload)}.`,
      )
      .addFields([
        ...field("Section", plain(payload.section), false),
        ...field("Quoted text", payload.quote ? quote(literal(payload.quote), "No text") : null, false),
        ...field("Comment", quote(payload.excerpt, "No text"), false),
      ]),

  "content.review_changed": (payload, event) =>
    withActor(base(event, "content.review_changed"), payload).setDescription(
      `${bold(payload.actor_twitch_username, "An admin")}${payload.agent_name ? `'s AI agent ${bold(payload.agent_name, "")}` : ""} asked for ${payload.state === "changes" ? "changes to" : "someone to read"} the ${contentKind(payload)} ${contentTitle(payload)}.`,
    ),

  "content.reader_comment_waiting": (payload, event) =>
    base(event, "content.reader_comment_waiting").setDescription(
      `A reader commented on the ${contentKind(payload)} ${contentTitle(payload)}. It isn't on the site until an admin approves it.`,
    ),

  "content.reader_comment_reported": (payload, event) =>
    base(event, "content.reader_comment_reported").setDescription(
      `A reader reported a comment on the ${contentKind(payload)} ${contentTitle(payload)}. It stays up until an admin looks at it.`,
    ),

  "log.test": (payload, event) =>
    withActor(base(event, "log.test"), payload).setDescription(
      `${bold(payload.actor_twitch_username, "Someone")} sent a test from the dashboard. If you can read this, the log channel works.`,
    ),
};

export const FORMATTERS: { [T in PlatformEventType]: Formatter<T> } = { ...PLATFORM_FORMATTERS, ...SERVER_FORMATTERS };

/** Builds the embed for any stored event, including types this build doesn't know yet. */
export function formatPlatformEvent(event: PlatformEvent): EmbedBuilder {
  const payload = (
    event.payload && typeof event.payload === "object" && !Array.isArray(event.payload) ? event.payload : {}
  ) as Record<string, never>;
  if (isPlatformEventType(event.event_type)) {
    const format = FORMATTERS[event.event_type] as Formatter<PlatformEventType>;
    return format(payload, event);
  }
  const json = truncate(JSON.stringify(event.payload, null, 2), DESCRIPTION_MAX - 20);
  return base(event, null).setDescription(`\`\`\`json\n${json}\n\`\`\``);
}
