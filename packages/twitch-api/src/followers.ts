import { describeError } from "@repo/sentry/safe-error";
import { TwitchApiBaseClient } from "./base-client";

export class TwitchFollowersClient extends TwitchApiBaseClient {
  constructor(broadcaster_id: string | null = null) {
    super(broadcaster_id);
  }

  async getFollowerCount(): Promise<number> {
    const response = await this.clientApi().get(`/channels/followers`, {
      params: {
        broadcaster_id: this.broadcaster_id,
      },
    });
    return response.data.total;
  }

  /**
   * Whether a user follows the channel. Needs the broadcaster's token
   * (moderator:read:followers): with an app token Twitch answers with the
   * total only, never the user's row, so every check would say no.
   */
  async isFollower(userId: string): Promise<boolean> {
    try {
      const response = await this.clientApi().get(`/channels/followers`, {
        params: {
          broadcaster_id: this.broadcaster_id,
          user_id: userId,
        },
      });
      const data = response.data?.data ?? [];
      return Array.isArray(data) && data.length > 0;
    } catch (error) {
      console.warn(`[twitch-api] follower check failed: ${describeError(error)}`);
      return false;
    }
  }

  /** When a user followed the channel, or null. Broadcaster's token, like isFollower. */
  async getFollowInfo(userId: string): Promise<{ followed_at: string } | null> {
    try {
      const response = await this.clientApi().get(`/channels/followers`, {
        params: {
          broadcaster_id: this.broadcaster_id,
          user_id: userId,
        },
      });
      const data = response.data?.data ?? [];
      if (Array.isArray(data) && data.length > 0) {
        const entry = data[0];
        // entry.followed_at is expected per Helix API
        if (entry && typeof entry.followed_at === "string") {
          return { followed_at: entry.followed_at };
        }
      }
      return null;
    } catch (error) {
      console.warn(`[twitch-api] follow info lookup failed: ${describeError(error)}`);
      return null;
    }
  }

  /** The newest follower and when they followed, or null with none (Twitch lists newest first). Broadcaster's token. */
  async getLatestFollower(): Promise<{ user_id: string; user_login: string; user_name: string; followed_at: string } | null> {
    const response = await this.clientApi().get(`/channels/followers`, {
      params: { broadcaster_id: this.broadcaster_id, first: 1 },
    });
    return response.data?.data?.[0] ?? null;
  }
}
