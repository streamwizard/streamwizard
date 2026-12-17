import { TwitchApiBaseClient } from "./base-client";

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
}
