import { z } from "zod";

/**
 * Provider-neutral events. A trigger listens to one of these, never to a raw
 * Twitch payload, so Kick and YouTube can later map into the same shapes and a
 * "Raid received" workflow fires for every platform.
 *
 * The envelope carries where the event came from (`provider`), the provider's
 * own message id (`id`, used for dedupe), the channel it belongs to
 * (`broadcasterId`) and the event `data` that triggers expose as variables.
 */

/** Where an event came from: a platform, or StreamWizard itself (a schedule, a camera on our ingest server). */
export const ProviderSchema = z.enum(["twitch", "streamwizard"]);
export type Provider = z.infer<typeof ProviderSchema>;

export const UserRefSchema = z.object({
  id: z.string().min(1),
  login: z.string(),
  name: z.string(),
});
export type UserRef = z.infer<typeof UserRefSchema>;

export const SubTierSchema = z.enum(["1", "2", "3"]);
export type SubTier = z.infer<typeof SubTierSchema>;

export const ChatBadgeSchema = z.object({
  setId: z.string(),
  id: z.string(),
  info: z.string(),
});

function envelope<T extends string, D extends z.ZodObject>(type: T, data: D) {
  return z.object({
    type: z.literal(type),
    provider: ProviderSchema,
    id: z.string().min(1).max(200),
    broadcasterId: z.string().min(1),
    occurredAt: z.string().min(1),
    data,
  });
}

export const RaidEventSchema = envelope(
  "stream.raid",
  z.object({ from: UserRefSchema, viewers: z.number().int().min(0) }),
);

export const FollowEventSchema = envelope("stream.follow", z.object({ user: UserRefSchema }));

export const SubscribeEventSchema = envelope(
  "stream.subscribe",
  z.object({
    user: UserRefSchema,
    tier: SubTierSchema,
    isGift: z.boolean(),
    isResub: z.boolean(),
    /** Cumulative months; 1 for a new sub. */
    months: z.number().int().min(0),
    /** The resub message, empty when there is none. */
    message: z.string(),
  }),
);

export const GiftSubEventSchema = envelope(
  "stream.gift_sub",
  z.object({
    /** Null when the gifter is anonymous. */
    gifter: UserRefSchema.nullable(),
    tier: SubTierSchema,
    count: z.number().int().min(1),
    cumulativeTotal: z.number().int().nullable(),
  }),
);

export const CheerEventSchema = envelope(
  "stream.cheer",
  z.object({
    /** Null when the cheer is anonymous. */
    user: UserRefSchema.nullable(),
    bits: z.number().int().min(1),
    message: z.string(),
  }),
);

export const RedemptionEventSchema = envelope(
  "stream.redemption",
  z.object({
    user: UserRefSchema,
    redemptionId: z.string(),
    reward: z.object({ id: z.string(), title: z.string(), cost: z.number().int() }),
    input: z.string(),
  }),
);

export const ChatMessageEventSchema = envelope(
  "stream.chat_message",
  z.object({
    user: UserRefSchema,
    messageId: z.string(),
    text: z.string(),
    /** The "!command" the message starts with, or "" (splitChatCommand). Stored events from before have none. */
    command: z.string().default(""),
    /** The text after the command: "!so jochemwhite" gives "jochemwhite". */
    args: z.string().default(""),
    badges: z.array(ChatBadgeSchema),
    isReply: z.boolean(),
    /** Set when the message came from another channel in a shared chat session. */
    sourceBroadcasterId: z.string().nullable(),
  }),
);

export const StreamOnlineEventSchema = envelope(
  "stream.online",
  z.object({
    /** Twitch's own id for this stream. */
    streamId: z.string(),
    title: z.string(),
    category: z.string(),
    startedAt: z.string(),
  }),
);

export const StreamOfflineEventSchema = envelope("stream.offline", z.object({}));

/** AutoMod (or a blocked term) held a chat message for a mod to let in or throw out. */
export const AutoModHoldEventSchema = envelope(
  "stream.automod_hold",
  z.object({
    user: UserRefSchema,
    messageId: z.string(),
    text: z.string(),
    /** Why it was held: "automod", "blocked_term", "blocked_link" or "unknown". */
    reason: z.string(),
    /** AutoMod's category ("swearing", "aggression", ...), "" when held for a blocked term. */
    category: z.string(),
    /** AutoMod's level for it, 0 when held for a blocked term. */
    level: z.number().int(),
  }),
);

/** A banned viewer asked to be unbanned. */
export const UnbanRequestEventSchema = envelope(
  "stream.unban_request",
  z.object({ user: UserRefSchema, requestId: z.string(), text: z.string() }),
);

/** A hype train started on the channel. */
export const HypeTrainBeginEventSchema = envelope(
  "stream.hype_train_begin",
  z.object({
    level: z.number().int(),
    total: z.number().int(),
    /** Points into this level, and the points this level needs in all. */
    progress: z.number().int(),
    goal: z.number().int(),
    /** "regular", "golden_kappa" or "treasure". */
    kind: z.string(),
    shared: z.boolean(),
    /** The channel's highest level before; 0 when there is none. */
    recordLevel: z.number().int(),
  }),
);

/** A hype train ended. */
export const HypeTrainEndEventSchema = envelope(
  "stream.hype_train_end",
  z.object({ level: z.number().int(), total: z.number().int(), kind: z.string(), shared: z.boolean() }),
);

/** A schedule came due. Aimed at one workflow: each scheduled workflow gets its own event. */
export const ScheduleEventSchema = envelope(
  "schedule.time",
  z.object({
    workflowId: z.string(),
    /** The streamer's own clock when it came due. */
    weekday: z.string(),
    time: z.string(),
    date: z.string(),
  }),
);

/**
 * A camera that was gone this long is no longer "lost": when it returns it is
 * connecting anew. Also the longest "gone for at least" a trigger can ask for.
 */
export const CAMERA_AWAY_MAX_SECONDS = 10 * 60;

/** The name the streamer gave the camera's stream key ("Camera 1"). */
const camera = z.string().max(1024);

export const CameraConnectedEventSchema = envelope("camera.connected", z.object({ camera }));
export const CameraLostEventSchema = envelope("camera.lost", z.object({ camera }));
export const CameraBackEventSchema = envelope("camera.back", z.object({ camera, awaySeconds: z.number().int().min(0) }));
export const CameraBitrateLowEventSchema = envelope("camera.bitrate_low", z.object({ camera, kbps: z.number().int().min(0) }));

/** The provider an event type comes from, for the trigger index (workflow_triggers.provider). */
export function eventProvider(type: NeutralEventType): Provider {
  return type.startsWith("schedule.") || type.startsWith("camera.") ? "streamwizard" : "twitch";
}

/** A chat message's "!command" (first word, when it starts with "!") and the text after it. */
export function splitChatCommand(text: string): { command: string; args: string } {
  const trimmed = text.trim();
  const match = /^(![^\s]+)\s*([\s\S]*)$/.exec(trimmed);
  return match ? { command: match[1] ?? "", args: (match[2] ?? "").trim() } : { command: "", args: "" };
}

export const NeutralEventSchema = z.discriminatedUnion("type", [
  RaidEventSchema,
  FollowEventSchema,
  SubscribeEventSchema,
  GiftSubEventSchema,
  CheerEventSchema,
  RedemptionEventSchema,
  ChatMessageEventSchema,
  StreamOnlineEventSchema,
  StreamOfflineEventSchema,
  AutoModHoldEventSchema,
  UnbanRequestEventSchema,
  HypeTrainBeginEventSchema,
  HypeTrainEndEventSchema,
  ScheduleEventSchema,
  CameraConnectedEventSchema,
  CameraLostEventSchema,
  CameraBackEventSchema,
  CameraBitrateLowEventSchema,
]);

export type NeutralEvent = z.infer<typeof NeutralEventSchema>;
export type NeutralEventType = NeutralEvent["type"];
export type NeutralEventOf<T extends NeutralEventType> = Extract<NeutralEvent, { type: T }>;

export const NEUTRAL_EVENT_TYPES = NeutralEventSchema.options.map(
  (option) => option.shape.type.value,
) as readonly NeutralEventType[];
