import { TwitchApiBaseClient } from "./base-client";

/** Update Chat Settings fields (Helix names). */
export interface ChatSettingsUpdate {
  slow_mode?: boolean;
  slow_mode_wait_time?: number | null;
  follower_mode?: boolean;
  /** Minutes someone must follow before chatting; 0 for any follower. */
  follower_mode_duration?: number | null;
  subscriber_mode?: boolean;
  emote_mode?: boolean;
  unique_chat_mode?: boolean;
}

/** The part of a Ban User answer we use. */
export interface HelixBan {
  broadcaster_id: string;
  user_id: string;
  created_at: string;
  /** When the timeout ends; null for a permanent ban. */
  end_time: string | null;
}

export class TwitchModerationClient extends TwitchApiBaseClient {
  constructor(broadcaster_id: string | null = null) {
    super(broadcaster_id);
  }

  /**
   * Times a user out of the channel's chat for 1 to 1,209,600 seconds, acting
   * as the broadcaster. Never bans for good: the duration is required. Needs
   * the broadcaster's token with moderator:manage:banned_users.
   */
  async timeoutUser(params: { userId: string; durationSeconds: number; reason?: string }): Promise<HelixBan> {
    const response = await this.clientApi().post(
      "/moderation/bans",
      { data: { user_id: params.userId, duration: params.durationSeconds, ...(params.reason ? { reason: params.reason } : {}) } },
      { params: { broadcaster_id: this.broadcaster_id, moderator_id: this.broadcaster_id } },
    );
    const ban = response.data?.data?.[0];
    if (!ban) throw new Error("Twitch returned no timeout");
    return ban;
  }

  /** The chat settings a workflow can change. Unset ones stay as they are. */
  async updateChatSettings(settings: ChatSettingsUpdate): Promise<void> {
    await this.clientApi().patch("/chat/settings", settings, {
      params: { broadcaster_id: this.broadcaster_id, moderator_id: this.broadcaster_id },
    });
  }

  /** Deletes one chat message. Needs moderator:manage:chat_messages. */
  async deleteChatMessage(messageId: string): Promise<void> {
    await this.clientApi().delete("/moderation/chat", {
      params: { broadcaster_id: this.broadcaster_id, moderator_id: this.broadcaster_id, message_id: messageId },
    });
  }

  /** Sends a chatter Twitch's warning, which they must acknowledge before chatting again. Needs moderator:manage:warnings. */
  async warnUser(params: { userId: string; reason: string }): Promise<void> {
    await this.clientApi().post(
      "/moderation/warnings",
      { data: { user_id: params.userId, reason: params.reason } },
      { params: { broadcaster_id: this.broadcaster_id, moderator_id: this.broadcaster_id } },
    );
  }

  /** Turns shield mode on or off. Needs moderator:manage:shield_mode. */
  async setShieldMode(active: boolean): Promise<void> {
    await this.clientApi().put(
      "/moderation/shield_mode",
      { is_active: active },
      { params: { broadcaster_id: this.broadcaster_id, moderator_id: this.broadcaster_id } },
    );
  }

  /** Makes a user a VIP, or takes it away. Needs channel:manage:vips. */
  async setVip(userId: string, vip: boolean): Promise<void> {
    const request = { params: { broadcaster_id: this.broadcaster_id, user_id: userId } };
    if (vip) await this.clientApi().post("/channels/vips", null, request);
    else await this.clientApi().delete("/channels/vips", request);
  }
}
