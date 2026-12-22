import type { EventSubSubscriptionType } from "@repo/types/eventsub";

/**
 * Which EventSub fields a `stream_events` row keeps, per event type.
 *
 * Twitch payloads carry far more about viewers than StreamWizard reads, so the
 * logger stores only the fields something reads back: the VOD timeline
 * (web-streamwizard `lib/stream-events/stream-events.ts`), the activity feed
 * (`lib/stream-events/event-config.ts`), the stats pages, the credits widget
 * (`@repo/schemas/widgets/credits`) and the stream labels widget
 * (`@repo/schemas/widgets/stream-labels`). A type missing from this map is not
 * stored at all. When a reader starts using a new field, add it here first.
 *
 * Free text kept here (resub, cheer and chat notification messages,
 * redemption input, ban reasons) is cleared after 30 days by the
 * `purge-stream-event-text` cron job, and every row is deleted after 180 days
 * by `purge-stream-events`.
 */

/** `true` keeps the value as is; a nested spec keeps only those keys of an object, or of each object in an array. */
export type FieldSpec = { readonly [field: string]: true | FieldSpec };

const viewer = { user_id: true, user_login: true, user_name: true } as const;
const fromBroadcaster = { from_broadcaster_user_id: true, from_broadcaster_user_login: true, from_broadcaster_user_name: true } as const;
const hypeTrain = { id: true, level: true, total: true } as const;

export const STREAM_EVENT_FIELDS: Partial<Record<EventSubSubscriptionType, FieldSpec>> = {
  "stream.online": { id: true, type: true, started_at: true },
  "stream.offline": {},
  "channel.update": { title: true, category_name: true },
  "channel.follow": { ...viewer, followed_at: true },
  "channel.subscribe": { ...viewer, tier: true, is_gift: true },
  "channel.subscription.message": { ...viewer, tier: true, cumulative_months: true, message: { text: true } },
  "channel.subscription.gift": { ...viewer, tier: true, total: true, is_anonymous: true },
  "channel.cheer": { ...viewer, is_anonymous: true, bits: true, message: true },
  "channel.raid": { ...fromBroadcaster, to_broadcaster_user_id: true, viewers: true },
  "channel.channel_points_custom_reward_redemption.add": {
    ...viewer,
    user_input: true,
    redeemed_at: true,
    reward: { title: true, cost: true },
  },
  "channel.shoutout.create": { to_broadcaster_user_name: true },
  "channel.shoutout.receive": { ...fromBroadcaster, viewer_count: true },
  "channel.chat.notification": { chatter_user_name: true, system_message: true, message: { text: true } },
  "channel.chat.clear": {},
  "channel.chat.clear_user_messages": {},
  "channel.ban": { user_id: true, user_name: true, reason: true, is_permanent: true, ends_at: true },
  "channel.moderator.add": { user_id: true, user_name: true },
  "channel.ad_break.begin": { duration_seconds: true, is_automatic: true },
  "channel.poll.begin": { title: true },
  "channel.poll.progress": { title: true },
  "channel.poll.end": { title: true, status: true, choices: { title: true, votes: true } },
  "channel.hype_train.begin": hypeTrain,
  "channel.hype_train.progress": hypeTrain,
  "channel.hype_train.end": hypeTrain,
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function pickValue(value: unknown, spec: true | FieldSpec): unknown {
  if (spec === true) return value;
  if (Array.isArray(value)) return value.filter(isRecord).map((item) => pickFields(item, spec));
  if (isRecord(value)) return pickFields(value, spec);
  // A nested spec only ever keeps object keys; a scalar where an object was expected is dropped.
  return undefined;
}

function pickFields(data: Record<string, unknown>, spec: FieldSpec): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, fieldSpec] of Object.entries(spec)) {
    if (!(key in data)) continue;
    const value = pickValue(data[key], fieldSpec);
    if (value !== undefined) out[key] = value;
  }
  return out;
}

/**
 * The part of an EventSub payload a `stream_events` row stores, or null when
 * the type isn't stored at all.
 */
export function pickStreamEventData(eventType: string, eventData: unknown): Record<string, unknown> | null {
  const spec = STREAM_EVENT_FIELDS[eventType as EventSubSubscriptionType];
  if (!spec) return null;
  return isRecord(eventData) ? pickFields(eventData, spec) : {};
}
