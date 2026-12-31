import {
  ChannelCheerEventSchema,
  ChannelFollowEventSchema,
  ChannelRaidEventSchema,
  ChannelSubscribeEventSchema,
  ChannelSubscriptionGiftEventSchema,
  ChannelSubscriptionMessageEventSchema,
} from "@repo/schemas/eventsub/channel";
import { ChannelPointsCustomRewardRedemptionAddEventSchema } from "@repo/schemas/eventsub/channel-points";
import { type ChannelChatMessageEvent, ChannelChatMessageEventSchema } from "@repo/schemas/eventsub/chat";
import { AutomodMessageHoldV2EventSchema } from "@repo/schemas/eventsub/automod";
import { ChannelUnbanRequestCreateEventSchema } from "@repo/schemas/eventsub/channel";
import { ChannelHypeTrainBeginEventSchema, ChannelHypeTrainEndEventSchema } from "@repo/schemas/eventsub/misc";
import type { UserRef } from "./envelope";
import { type NeutralEvent, type SubTier, splitChatCommand } from "./types";

/** One EventSub notification, as the bot receives it. */
export type TwitchNotification = {
  /** `subscription.type`, e.g. "channel.raid". */
  subscriptionType: string;
  /** `metadata.message_id`: unique per delivery attempt group, used for dedupe. */
  messageId: string;
  /** `metadata.message_timestamp`. */
  timestamp: string;
  event: unknown;
};

/** EventSub subscription types that map to a neutral event. */
export const TWITCH_TRIGGER_SUBSCRIPTIONS = [
  "channel.raid",
  "channel.follow",
  "channel.subscribe",
  "channel.subscription.message",
  "channel.subscription.gift",
  "channel.cheer",
  "channel.channel_points_custom_reward_redemption.add",
  "channel.chat.message",
  "automod.message.hold",
  "channel.unban_request.create",
  "channel.hype_train.begin",
  "channel.hype_train.end",
] as const;

function tier(raw: "1000" | "2000" | "3000"): SubTier {
  return raw === "3000" ? "3" : raw === "2000" ? "2" : "1";
}

function user(id: string, login: string, name: string): UserRef {
  return { id, login, name };
}

/**
 * What somebody typed in chat. Twitch puts "@Name " of the person they answer
 * in front of a reply, and wraps a /me in "\u0001ACTION ... \u0001".
 */
export function typedText({ message, reply }: Pick<ChannelChatMessageEvent, "message" | "reply">): string {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: this is how Twitch marks a /me.
  const text = message.text.replace(/^\u0001ACTION ([\s\S]*)\u0001$/, "$1");
  const answered = reply && `@${reply.parent_user_name} `;
  return answered && text.startsWith(answered) ? text.slice(answered.length) : text;
}

/**
 * Maps a Twitch EventSub notification to a neutral event. Returns null for a
 * subscription type no trigger uses; throws (ZodError) when a known type has a
 * malformed payload, so the caller can report it instead of starting a run
 * with half the data.
 */
export function mapTwitchEvent(n: TwitchNotification): NeutralEvent | null {
  const head = { provider: "twitch" as const, id: n.messageId, occurredAt: n.timestamp };

  switch (n.subscriptionType) {
    case "channel.raid": {
      const e = ChannelRaidEventSchema.parse(n.event);
      return {
        ...head,
        type: "stream.raid",
        broadcasterId: e.to_broadcaster_user_id,
        data: {
          from: user(e.from_broadcaster_user_id, e.from_broadcaster_user_login, e.from_broadcaster_user_name),
          viewers: e.viewers,
        },
      };
    }
    case "channel.follow": {
      const e = ChannelFollowEventSchema.parse(n.event);
      return {
        ...head,
        type: "stream.follow",
        broadcasterId: e.broadcaster_user_id,
        data: { user: user(e.user_id, e.user_login, e.user_name) },
      };
    }
    case "channel.subscribe": {
      const e = ChannelSubscribeEventSchema.parse(n.event);
      return {
        ...head,
        type: "stream.subscribe",
        broadcasterId: e.broadcaster_user_id,
        data: {
          user: user(e.user_id, e.user_login, e.user_name),
          tier: tier(e.tier),
          isGift: e.is_gift,
          isResub: false,
          months: 1,
          message: "",
        },
      };
    }
    case "channel.subscription.message": {
      const e = ChannelSubscriptionMessageEventSchema.parse(n.event);
      return {
        ...head,
        type: "stream.subscribe",
        broadcasterId: e.broadcaster_user_id,
        data: {
          user: user(e.user_id, e.user_login, e.user_name),
          tier: tier(e.tier),
          isGift: false,
          isResub: true,
          months: e.cumulative_months,
          message: e.message.text,
        },
      };
    }
    case "channel.subscription.gift": {
      const e = ChannelSubscriptionGiftEventSchema.parse(n.event);
      const gifter =
        e.is_anonymous || !e.user_id ? null : user(e.user_id, e.user_login ?? "", e.user_name ?? "");
      return {
        ...head,
        type: "stream.gift_sub",
        broadcasterId: e.broadcaster_user_id,
        data: { gifter, tier: tier(e.tier), count: e.total, cumulativeTotal: e.cumulative_total },
      };
    }
    case "channel.cheer": {
      const e = ChannelCheerEventSchema.parse(n.event);
      const cheerer =
        e.is_anonymous || !e.user_id ? null : user(e.user_id, e.user_login ?? "", e.user_name ?? "");
      return {
        ...head,
        type: "stream.cheer",
        broadcasterId: e.broadcaster_user_id,
        data: { user: cheerer, bits: e.bits, message: e.message },
      };
    }
    case "channel.channel_points_custom_reward_redemption.add": {
      const e = ChannelPointsCustomRewardRedemptionAddEventSchema.parse(n.event);
      return {
        ...head,
        type: "stream.redemption",
        broadcasterId: e.broadcaster_user_id,
        data: {
          user: user(e.user_id, e.user_login, e.user_name),
          redemptionId: e.id,
          reward: { id: e.reward.id, title: e.reward.title, cost: e.reward.cost },
          input: e.user_input,
        },
      };
    }
    case "channel.chat.message": {
      const e = ChannelChatMessageEventSchema.parse(n.event);
      const text = typedText(e);
      return {
        ...head,
        type: "stream.chat_message",
        broadcasterId: e.broadcaster_user_id,
        data: {
          user: user(e.chatter_user_id, e.chatter_user_login, e.chatter_user_name),
          messageId: e.message_id,
          text,
          ...splitChatCommand(text),
          badges: e.badges.map((b) => ({ setId: b.set_id, id: b.id, info: b.info })),
          isReply: Boolean(e.reply),
          sourceBroadcasterId: e.source_broadcaster_user_id ?? null,
        },
      };
    }
    case "automod.message.hold": {
      const e = AutomodMessageHoldV2EventSchema.parse(n.event);
      return {
        ...head,
        type: "stream.automod_hold",
        broadcasterId: e.broadcaster_user_id,
        data: {
          user: user(e.user_id, e.user_login, e.user_name),
          messageId: e.message_id,
          text: e.message.text,
          reason: e.reason,
          category: e.automod?.category ?? "",
          level: e.automod?.level ?? 0,
        },
      };
    }
    case "channel.unban_request.create": {
      const e = ChannelUnbanRequestCreateEventSchema.parse(n.event);
      return {
        ...head,
        type: "stream.unban_request",
        broadcasterId: e.broadcaster_user_id,
        data: { user: user(e.user_id, e.user_login, e.user_name), requestId: e.id, text: e.text },
      };
    }
    case "channel.hype_train.begin": {
      const e = ChannelHypeTrainBeginEventSchema.parse(n.event);
      return {
        ...head,
        type: "stream.hype_train_begin",
        broadcasterId: e.broadcaster_user_id,
        data: { level: e.level, total: e.total, progress: e.progress, goal: e.goal, kind: e.type, shared: e.is_shared_train, recordLevel: e.all_time_high_level ?? 0 },
      };
    }
    case "channel.hype_train.end": {
      const e = ChannelHypeTrainEndEventSchema.parse(n.event);
      return {
        ...head,
        type: "stream.hype_train_end",
        broadcasterId: e.broadcaster_user_id,
        data: { level: e.level, total: e.total, kind: e.type, shared: e.is_shared_train },
      };
    }
    default:
      return null;
  }
}
