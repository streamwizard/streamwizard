import { OVERLAY_ITEMS_ADDED_EVENT, OVERLAY_LIVE_STATE_EVENT } from "../overlay-live";
import { WORKFLOW_OVERLAY_EVENT } from "../workflow-overlay";
import { WORKFLOW_PHONE_EVENT } from "../workflow-phone";
import { LABEL_EVENT_TYPES } from "./stream-labels";

/**
 * Which events an overlay's widgets use. ws-server sends an overlay link only
 * those, so a widget that starts listening to another event adds it here
 * first: packages/ui's `overlay-events.test.ts` fails until it does.
 */

const SUPPORT_EVENTS = [
  "channel.cheer",
  "channel.subscribe",
  "channel.subscription.message",
  "channel.subscription.gift",
];
const GOAL_EVENTS = ["channel.goal.begin", "channel.goal.progress", "channel.goal.end"];
const GEO_EVENTS = ["streamwizard.geo"];
/** Carries the stream's start and end, and the values widgets save. */
const USER_STATE_EVENTS = ["streamwizard.user_state"];

/** Per element type (`overlay_items.type`). Custom widgets have their own rule, below. */
export const OVERLAY_WIDGET_EVENTS: Readonly<Record<string, readonly string[]>> = {
  text_widget: [],
  image_widget: [],
  video_widget: [],
  slideshow_widget: [],
  shape_widget: [],
  timer_widget: [],
  clock_widget: [],
  clips_widget: [],
  clip_display_field: [],
  alert_widget: [
    ...SUPPORT_EVENTS,
    "channel.chat.notification",
    "channel.follow",
    "channel.raid",
    "channel.channel_points_custom_reward_redemption.add",
    "channel.hype_train.begin",
    "channel.hype_train.end",
    "channel.shoutout.receive",
    "channel.shoutout.create",
    "channel.ad_break.begin",
    "channel.poll.begin",
    "channel.poll.end",
    "channel.prediction.begin",
    "channel.prediction.end",
    "channel.goal.end",
    "channel.ban",
    "channel.vip.add",
    "channel.moderator.add",
  ],
  chat_widget: [
    "channel.chat.message",
    "channel.chat.notification",
    "channel.chat.message_delete",
    "channel.chat.clear",
    "channel.chat.clear_user_messages",
  ],
  follower_goal_widget: GOAL_EVENTS,
  sub_goal_widget: GOAL_EVENTS,
  bits_goal_widget: GOAL_EVENTS,
  poll_widget: ["channel.poll.begin", "channel.poll.progress", "channel.poll.end"],
  prediction_widget: [
    "channel.prediction.begin",
    "channel.prediction.progress",
    "channel.prediction.lock",
    "channel.prediction.end",
  ],
  queue_widget: ["streamwizard.viewer_queue"],
  ad_widget: ["channel.ad_break.begin"],
  uptime_widget: USER_STATE_EVENTS,
  credits_widget: USER_STATE_EVENTS,
  label_widget: [...LABEL_EVENT_TYPES, ...USER_STATE_EVENTS],
  emote_widget: [...SUPPORT_EVENTS, "channel.chat.message", "channel.follow", "channel.raid"],
  combo_widget: ["channel.chat.message"],
  hype_train_widget: [
    ...SUPPORT_EVENTS,
    "channel.hype_train.begin",
    "channel.hype_train.progress",
    "channel.hype_train.end",
  ],
  workflow_player_widget: [WORKFLOW_OVERLAY_EVENT],
  irl_speed_widget: GEO_EVENTS,
  irl_heading_widget: GEO_EVENTS,
  irl_altitude_widget: GEO_EVENTS,
  irl_latitude_widget: GEO_EVENTS,
  irl_longitude_widget: GEO_EVENTS,
  irl_accuracy_widget: GEO_EVENTS,
};

/** For the overlay itself: what workflows show, hide, change and add while it is open. */
const OVERLAY_OWN_EVENTS = [OVERLAY_LIVE_STATE_EVENT, OVERLAY_ITEMS_ADDED_EVENT, WORKFLOW_OVERLAY_EVENT];

/**
 * Events for the streamer and their moderators, or about the account itself. A
 * custom widget gets one only when its code names it in full; every other
 * event reaches a custom widget whatever its code says.
 */
export const EVENTS_A_CUSTOM_WIDGET_NAMES = [
  "automod.message.hold",
  "automod.message.update",
  "automod.settings.update",
  "automod.terms.update",
  "channel.chat.user_message_hold",
  "channel.chat.user_message_update",
  "channel.moderate",
  "channel.shield_mode.begin",
  "channel.shield_mode.end",
  "channel.suspicious_user.message",
  "channel.suspicious_user.update",
  "channel.unban_request.create",
  "channel.unban_request.resolve",
  "channel.warning.acknowledge",
  "channel.warning.send",
  "user.authorization.grant",
  "user.authorization.revoke",
  "user.update",
  "user.whisper.message",
  "streamwizard.discord_ticket_activity",
  "streamwizard.ingest_session_ended",
  // Between the ingest_stats of every second, for the auto switcher.
  "streamwizard.ingest_stats_now",
  "workflow.run",
  // Messages for the streamer's eyes only. An overlay that got them would also count as a phone that listens.
  WORKFLOW_PHONE_EVENT,
] as const;

/** What one overlay gets: only these events, or all but these. */
export type OverlayEvents = { only: ReadonlySet<string> } | { allBut: ReadonlySet<string> };

/**
 * The events for an overlay with these element types. `customCode` is what the
 * authors of its custom widgets wrote. A type this version doesn't know (a
 * newer app added it) gets everything, so it works before ws-server is updated.
 */
export function overlayEvents(types: readonly string[], customCode = ""): OverlayEvents {
  const used = new Set<string>(OVERLAY_OWN_EVENTS);
  for (const type of types) {
    if (type === "custom_widget") continue;
    if (!Object.hasOwn(OVERLAY_WIDGET_EVENTS, type)) return { allBut: new Set() };
    for (const event of OVERLAY_WIDGET_EVENTS[type]!) used.add(event);
  }
  if (!types.includes("custom_widget")) return { only: used };
  return { allBut: new Set(EVENTS_A_CUSTOM_WIDGET_NAMES.filter((event) => !used.has(event) && !customCode.includes(event))) };
}

/** Whether an overlay with these events gets one of this type. */
export function overlayGets(events: OverlayEvents, type: string): boolean {
  return "only" in events ? events.only.has(type) : !events.allBut.has(type);
}
