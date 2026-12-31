import { snowflakeSchema } from "@repo/schemas/ids";
import { PHONE_PHOTO_PROBLEMS } from "@repo/schemas/workflow-phone";
import { z } from "zod";
import { CooldownSchema } from "../audience/schema";
import {
  DiscordAccountLinkedEventSchema,
  DiscordButtonEventSchema,
  DiscordCommandEventSchema,
  DiscordMemberJoinedEventSchema,
  DiscordMemberLeftEventSchema,
  DiscordMemberSchema,
  DiscordPollEndedEventSchema,
  DiscordRefSchema,
  DiscordRoleGainedEventSchema,
  DiscordRoleLostEventSchema,
  DiscordRulesAgreedEventSchema,
  DiscordServerBoostedEventSchema,
  DiscordVoiceJoinedEventSchema,
  DiscordVoiceLeftEventSchema,
} from "./discord-types";
import { COMMAND_TEXT_MAX, envelope, type Provider, UserRefSchema } from "./envelope";

/**
 * Provider-neutral events. A trigger listens to one of these, never to a raw
 * Twitch payload, so Kick and YouTube can later map into the same shapes and a
 * "Raid received" workflow fires for every platform.
 *
 * The envelope carries where the event came from (`provider`), the provider's
 * own message id (`id`, used for dedupe), the channel it belongs to
 * (`broadcasterId`) and the event `data` that triggers expose as variables.
 */

export const SubTierSchema = z.enum(["1", "2", "3"]);
export type SubTier = z.infer<typeof SubTierSchema>;

export const ChatBadgeSchema = z.object({
  setId: z.string(),
  id: z.string(),
  info: z.string(),
});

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
    /** What the person typed: without the "@Name " Twitch puts in front of a reply. */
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

/**
 * Someone used a command of the Commands page that starts a workflow, on
 * either platform. The bot looked at who may use it and at its cooldown.
 * Aimed at one workflow: the one picked in the command.
 */
export const CommandUsedEventSchema = envelope(
  "command.used",
  z.object({
    workflowId: z.string(),
    platform: z.enum(["twitch", "discord"]),
    /** The name they used, without the "!" or "/". */
    command: z.string().min(1).max(32),
    text: z.string().max(COMMAND_TEXT_MAX),
    /** The text in parts, for one that takes more than one thing (`!cmd add !rules Be nice`). "" for what isn't there. */
    firstWord: z.string().max(COMMAND_TEXT_MAX).default(""),
    secondWord: z.string().max(COMMAND_TEXT_MAX).default(""),
    afterSecondWord: z.string().max(COMMAND_TEXT_MAX).default(""),
    /** Who used it, as people see them there. */
    name: z.string().max(100),
    /** Their Twitch account. In Discord the one they connected, or null. */
    user: UserRefSchema.nullable(),
    /** The chat message, or null in Discord. */
    messageId: z.string().nullable(),
    /** Null on Twitch, like the two below. */
    member: DiscordMemberSchema.nullable(),
    channel: DiscordRefSchema.nullable(),
    server: DiscordRefSchema.nullable(),
    /** The cooldown the bot just started, so the engine still knows it after the bot restarts. */
    cooldown: CooldownSchema.extend({ commandId: z.string() }).optional(),
  }),
);

/** The next ones were taken from the viewer queue. The names are ready to read: "Anna, Ben and Chris". */
export const QueueTurnEventSchema = envelope(
  "queue.turn",
  z.object({
    names: z.string().max(200),
    mentions: z.string().max(200),
    gameNames: z.string().max(200),
    count: z.number().int().min(1),
    /** How many wait after them. */
    waiting: z.number().int().min(0),
  }),
);

/** The streamer pressed a button in the phone app. Aimed at one workflow: the one the button belongs to. */
export const ButtonPressedEventSchema = envelope("button.pressed", z.object({ workflowId: z.string(), name: z.string().max(200) }));

/** The photo a "Take a photo" step waits for (its wait's id) is in the streamer's media, or why there is none. Starts no workflow. */
export const PhonePhotoEventSchema = envelope(
  "phone.photo",
  z.object({
    photoId: z.string(),
    /** Where the picture is in the media storage (@repo/storage/asset-key), or null. */
    key: z.string().max(900).nullable(),
    problem: z.enum([...PHONE_PHOTO_PROBLEMS, "no_room"]).nullable(),
  }),
);

/** The provider an event type comes from, for the trigger index (workflow_triggers.provider). */
export function eventProvider(type: NeutralEventType): Provider {
  if (type.startsWith("discord.")) return "discord";
  return ["schedule.", "camera.", "command.", "queue.", "button.", "phone."].some((start) => type.startsWith(start)) ? "streamwizard" : "twitch";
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
  DiscordCommandEventSchema,
  DiscordButtonEventSchema,
  DiscordMemberJoinedEventSchema,
  DiscordMemberLeftEventSchema,
  DiscordRulesAgreedEventSchema,
  DiscordServerBoostedEventSchema,
  DiscordRoleGainedEventSchema,
  DiscordRoleLostEventSchema,
  DiscordAccountLinkedEventSchema,
  DiscordPollEndedEventSchema,
  DiscordVoiceJoinedEventSchema,
  DiscordVoiceLeftEventSchema,
  CommandUsedEventSchema,
  QueueTurnEventSchema,
  ButtonPressedEventSchema,
  PhonePhotoEventSchema,
]);

export type NeutralEvent = z.infer<typeof NeutralEventSchema>;
export type NeutralEventType = NeutralEvent["type"];
export type NeutralEventOf<T extends NeutralEventType> = Extract<NeutralEvent, { type: T }>;

export const NEUTRAL_EVENT_TYPES = NeutralEventSchema.options.map(
  (option) => option.shape.type.value,
) as readonly NeutralEventType[];
