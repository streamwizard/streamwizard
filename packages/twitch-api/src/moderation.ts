import { TwitchApiBaseClient } from "./base-client";
import type { ChatterRef } from "./chat";
import { assertIdCount, listIn, repeatedParams } from "./id-list";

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
  /** Holds non-mod messages back for `non_moderator_chat_delay_duration` seconds (2, 4 or 6). */
  non_moderator_chat_delay?: boolean;
  non_moderator_chat_delay_duration?: 2 | 4 | 6 | null;
}

/** A term from Get Blocked Terms. */
export interface HelixBlockedTerm {
  id: string;
  text: string;
}

/** AutoMod's per-category settings (Update AutoMod Settings). */
export type AutoModCategory =
  | "aggression"
  | "bullying"
  | "disability"
  | "misogyny"
  | "race_ethnicity_or_religion"
  | "sex_based_terms"
  | "sexuality_sex_or_gender"
  | "swearing";

/** Add Suspicious Status: watch their messages, or keep them from chatting. */
export type SuspiciousStatus = "ACTIVE_MONITORING" | "RESTRICTED";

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

  /**
   * Which of these users (at most 100) are a VIP of the channel. Broadcaster's
   * token with channel:read:vips or channel:manage:vips. Throws when Twitch
   * doesn't answer or the scope is missing.
   */
  getVipsAmong(userIds: string[]): Promise<ChatterRef[]> {
    return this.usersIn("getVipsAmong", "/channels/vips", userIds);
  }

  /** Which of these users (at most 100) moderate the channel, like getVipsAmong. Needs moderation:read or channel:manage:moderators. */
  getModeratorsAmong(userIds: string[]): Promise<ChatterRef[]> {
    return this.usersIn("getModeratorsAmong", "/moderation/moderators", userIds);
  }

  private async usersIn(caller: string, list: string, userIds: string[]): Promise<ChatterRef[]> {
    if (userIds.length === 0) return [];
    assertIdCount(caller, userIds);
    // With user ids Twitch answers in one page.
    const response = await this.clientApi().get<{ data: ChatterRef[] }>(list, {
      params: { broadcaster_id: this.broadcaster_id, user_id: userIds },
      paramsSerializer: repeatedParams,
    });
    return listIn(caller, response.data);
  }

  /** Makes a user a VIP, or takes it away. Needs channel:manage:vips. */
  async setVip(userId: string, vip: boolean): Promise<void> {
    const request = { params: { broadcaster_id: this.broadcaster_id, user_id: userId } };
    if (vip) await this.clientApi().post("/channels/vips", null, request);
    else await this.clientApi().delete("/channels/vips", request);
  }

  /** Bans a user for good (no duration). Needs moderator:manage:banned_users. */
  async banUser(params: { userId: string; reason?: string }): Promise<HelixBan> {
    const response = await this.clientApi().post(
      "/moderation/bans",
      { data: { user_id: params.userId, ...(params.reason ? { reason: params.reason } : {}) } },
      { params: { broadcaster_id: this.broadcaster_id, moderator_id: this.broadcaster_id } },
    );
    const ban = response.data?.data?.[0];
    if (!ban) throw new Error("Twitch returned no ban");
    return ban;
  }

  /** Lifts a ban or a timeout. Twitch answers 400 when they weren't banned. Needs moderator:manage:banned_users. */
  async unbanUser(userId: string): Promise<void> {
    await this.clientApi().delete("/moderation/bans", {
      params: { broadcaster_id: this.broadcaster_id, moderator_id: this.broadcaster_id, user_id: userId },
    });
  }

  /** Deletes every message in chat (Delete Chat Messages without a message id). Needs moderator:manage:chat_messages. */
  async clearChat(): Promise<void> {
    await this.clientApi().delete("/moderation/chat", {
      params: { broadcaster_id: this.broadcaster_id, moderator_id: this.broadcaster_id },
    });
  }

  /** Makes a user a moderator, or takes it away. Needs channel:manage:moderators. */
  async setModerator(userId: string, mod: boolean): Promise<void> {
    const request = { params: { broadcaster_id: this.broadcaster_id, user_id: userId } };
    if (mod) await this.clientApi().post("/moderation/moderators", null, request);
    else await this.clientApi().delete("/moderation/moderators", request);
  }

  /** Adds a blocked term (2 to 500 characters). Needs moderator:manage:blocked_terms. */
  async addBlockedTerm(text: string): Promise<HelixBlockedTerm> {
    const response = await this.clientApi().post(
      "/moderation/blocked_terms",
      { text },
      { params: { broadcaster_id: this.broadcaster_id, moderator_id: this.broadcaster_id } },
    );
    const term = response.data?.data?.[0];
    if (!term) throw new Error("Twitch returned no blocked term");
    return term;
  }

  /** The channel's blocked term with this text, capitals aside, or null. Needs moderator:manage:blocked_terms (or read). */
  async findBlockedTerm(text: string): Promise<HelixBlockedTerm | null> {
    let after: string | undefined;
    do {
      const response = await this.clientApi().get("/moderation/blocked_terms", {
        params: { broadcaster_id: this.broadcaster_id, moderator_id: this.broadcaster_id, first: 100, ...(after ? { after } : {}) },
      });
      const terms: HelixBlockedTerm[] = response.data?.data ?? [];
      const found = terms.find((term) => term.text.toLowerCase() === text.toLowerCase());
      if (found) return found;
      after = response.data?.pagination?.cursor || undefined;
    } while (after);
    return null;
  }

  /** Removes one blocked term by id. Needs moderator:manage:blocked_terms. */
  async removeBlockedTerm(id: string): Promise<void> {
    await this.clientApi().delete("/moderation/blocked_terms", {
      params: { broadcaster_id: this.broadcaster_id, moderator_id: this.broadcaster_id, id },
    });
  }

  /**
   * Sets AutoMod: one overall level, or a level per category (each 0 to 4;
   * categories left out become 0). Twitch refuses both at once. Needs
   * moderator:manage:automod_settings.
   */
  async setAutoModSettings(settings: { overall_level: number } | Partial<Record<AutoModCategory, number>>): Promise<void> {
    await this.clientApi().put("/moderation/automod/settings", settings, {
      params: { broadcaster_id: this.broadcaster_id, moderator_id: this.broadcaster_id },
    });
  }

  /** Lets an AutoMod-held message into chat, or throws it out. Needs moderator:manage:automod. */
  async resolveHeldMessage(messageId: string, allow: boolean): Promise<void> {
    await this.clientApi().post("/moderation/automod/message", {
      user_id: this.broadcaster_id,
      msg_id: messageId,
      action: allow ? "ALLOW" : "DENY",
    });
  }

  /** Marks a chatter as suspicious (monitored or restricted), or clears it (null). Needs moderator:manage:suspicious_users. */
  async setSuspiciousStatus(userId: string, status: SuspiciousStatus | null): Promise<void> {
    const params = { broadcaster_id: this.broadcaster_id, moderator_id: this.broadcaster_id };
    if (status) await this.clientApi().post("/moderation/suspicious_users", { user_id: userId, status }, { params });
    else await this.clientApi().delete("/moderation/suspicious_users", { params: { ...params, user_id: userId } });
  }

  /** Approves or denies an unban request, with an optional note (500 characters). Needs moderator:manage:unban_requests. */
  async resolveUnbanRequest(params: { requestId: string; approve: boolean; resolutionText?: string }): Promise<void> {
    await this.clientApi().patch("/moderation/unban_requests", null, {
      params: {
        broadcaster_id: this.broadcaster_id,
        moderator_id: this.broadcaster_id,
        unban_request_id: params.requestId,
        status: params.approve ? "approved" : "denied",
        ...(params.resolutionText ? { resolution_text: params.resolutionText } : {}),
      },
    });
  }
}
