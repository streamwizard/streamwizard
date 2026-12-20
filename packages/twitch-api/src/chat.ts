import type { GetChattersResponse } from "@repo/types/helix";
import { describeError } from "@repo/sentry/safe-error";
import { TwitchApiBaseClient } from "./base-client";

/**
 * StreamWizard's own Twitch account — the `sender_id` when a message speaks as
 * the bot rather than as the channel owner. A public Twitch user id, not a
 * secret, so it lives here rather than in every consumer app's env.
 */
export const STREAMWIZARD_BOT_USER_ID = "956066753";

/**
 * One version of one badge. `id` is the version string EventSub sends as
 * `badges[].id`; the image URLs are the only place the artwork can come from,
 * since the uuid in them is opaque and not derivable from set_id + version.
 */
export interface TwitchBadgeVersion {
  id: string;
  image_url_1x: string;
  image_url_2x: string;
  image_url_4x: string;
  title: string;
  description: string;
  click_action: string | null;
  click_url: string | null;
}

export interface TwitchBadgeSet {
  set_id: string;
  versions: TwitchBadgeVersion[];
}

/**
 * Helix answers 200 even when AutoMod holds a message, so `is_sent` — not the
 * status code — is what says whether chat actually saw it.
 */
export interface SendChatMessageResponse {
  data: {
    message_id: string;
    is_sent: boolean;
    drop_reason?: { code: string; message: string } | null;
  }[];
}

/** One of the channel's own emotes (sub, follower and bits tier emotes). */
export interface TwitchChannelEmote {
  id: string;
  name: string;
  emote_type: string;
  format: string[];
}

export class TwitchChatClient extends TwitchApiBaseClient {
  constructor(broadcaster_id: string | null = null) {
    super(broadcaster_id);
  }
  async sendMessage({ message, replyToMessageId, sender = "bot" }: { message: string; replyToMessageId?: string | null, sender?: "bot" | "broadcaster" }): Promise<SendChatMessageResponse> {
    const response = await this.appApi().post<SendChatMessageResponse>(`/chat/messages`, {
      message,
      broadcaster_id: this.broadcaster_id,
      sender_id: sender === "bot" ? STREAMWIZARD_BOT_USER_ID : this.broadcaster_id,
      reply_parent_message_id: replyToMessageId ? replyToMessageId : null,
      // for_source_only: true,
    });
    return response.data;
  }

  async getViewers() {
    try {
      const response = await this.clientApi().get<GetChattersResponse>(`/chat/chatters`, {
        params: {
          broadcaster_id: this.broadcaster_id,
          moderator_id: this.broadcaster_id,
          first: 500,
        },
      });
      return response.data.data;
    } catch (error) {
      console.warn(`[twitch-api] get chatters failed: ${describeError(error)}`);
    }
  }

  /**
   * Badge sets Twitch ships to every channel (moderator, vip, staff, ...).
   * App token: no channel context, no scopes.
   */
  async getGlobalBadges(): Promise<TwitchBadgeSet[]> {
    const response = await this.appApi().get("/chat/badges/global");
    return response.data.data ?? [];
  }

  /**
   * This channel's own badge sets — custom subscriber tiers and bits badges.
   * These are what a hand-drawn approximation can never match, so they take
   * precedence over the global set of the same name.
   */
  async getChannelBadges(): Promise<TwitchBadgeSet[]> {
    const response = await this.appApi().get("/chat/badges", {
      params: { broadcaster_id: this.broadcaster_id },
    });
    return response.data.data ?? [];
  }

  /**
   * The channel's own emotes: sub tiers, follower emotes and bits tiers.
   * App token: public data, no scopes.
   */
  async getChannelEmotes(): Promise<TwitchChannelEmote[]> {
    const response = await this.appApi().get("/chat/emotes", {
      params: { broadcaster_id: this.broadcaster_id },
    });
    return response.data.data ?? [];
  }

  /** Twitch's global emotes (Kappa, LUL, ...). App token: public data, no scopes. */
  async getGlobalEmotes(): Promise<TwitchChannelEmote[]> {
    const response = await this.appApi().get("/chat/emotes/global");
    return response.data.data ?? [];
  }

  async sendShoutout(to_broadcaster_id: string) {
    const response = await this.clientApi().post(`/chat/shoutouts`, {
      from_broadcaster_id: this.broadcaster_id,
      to_broadcaster_id: to_broadcaster_id,
      moderator_id: this.broadcaster_id,
    });
    return response.data;
  }

  async sendAnnouncement(message: string, color: AnnouncementColor = "primary") {
    const response = await this.clientApi().post(`/chat/announcements`, {
      broadcaster_id: this.broadcaster_id,
      moderator_id: this.broadcaster_id,
      message: message,
      color,
    });
    return response.data;
  }

  /**
   * Whispers a user as the broadcaster. Twitch needs a verified phone on the
   * sender (401 without), allows 40 new recipients a day, and drops whispers
   * it thinks break the rules while still answering 204. Needs user:manage:whispers.
   */
  async sendWhisper(toUserId: string, message: string): Promise<void> {
    await this.clientApi().post("/whispers", { message }, { params: { from_user_id: this.broadcaster_id, to_user_id: toUserId } });
  }

  /** Sets the broadcaster's own name color in chat (one of Twitch's named colors). Needs user:manage:chat_color. */
  async setChatColor(color: string): Promise<void> {
    await this.clientApi().put("/chat/color", null, { params: { user_id: this.broadcaster_id, color } });
  }

  /** Up to `limit` of the people in chat now (Get Chatters, 1,000 a page). Needs moderator:read:chatters. */
  async getChatters(limit = 5000): Promise<{ chatters: ChatterRef[]; total: number }> {
    const chatters: ChatterRef[] = [];
    let total = 0;
    let after: string | undefined;
    do {
      const response = await this.clientApi().get<GetChattersResponse & { total?: number; pagination?: { cursor?: string } }>(`/chat/chatters`, {
        params: { broadcaster_id: this.broadcaster_id, moderator_id: this.broadcaster_id, first: 1000, ...(after ? { after } : {}) },
      });
      chatters.push(...(response.data.data ?? []));
      total = response.data.total ?? chatters.length;
      after = response.data.pagination?.cursor || undefined;
    } while (after && chatters.length < limit);
    return { chatters, total };
  }
}

/** Send Chat Announcement's colors; primary is the channel's accent color. */
export type AnnouncementColor = "primary" | "blue" | "green" | "orange" | "purple";

/** One person from Get Chatters. */
export interface ChatterRef {
  user_id: string;
  user_login: string;
  user_name: string;
}
