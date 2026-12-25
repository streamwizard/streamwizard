import axios, { type AxiosError } from "axios";
import { TwitchApiBaseClient } from "./base-client";
import { assertIdCount, listIn, repeatedParams } from "./id-list";

export interface Subscription {
  broadcaster_id: string;
  broadcaster_login: string;
  broadcaster_name: string;
  gifter_id: string;
  gifter_login: string;
  gifter_name: string;
  is_gift: boolean;
  tier: string;
  plan_name: string;
  user_id: string;
  user_login: string;
  user_name: string;
}

export class TwitchSubscriptionsClient extends TwitchApiBaseClient {

  constructor(broadcaster_id: string | null = null) {
    super(broadcaster_id);
  }

  /**
   * The subscriptions of those of these users (at most 100) who subscribe to
   * this channel. Broadcaster's token (channel:read:subscriptions). Every
   * failure throws, also the 400 that Twitch gives for a channel that isn't
   * Affiliate or Partner: none of them says that somebody isn't subscribed.
   */
  async getSubscribersAmong(userIds: string[]): Promise<Subscription[]> {
    if (userIds.length === 0) return [];
    assertIdCount("getSubscribersAmong", userIds);
    const response = await this.clientApi().get<{ data: Subscription[] }>("/subscriptions", {
      params: { broadcaster_id: this.broadcaster_id, user_id: userIds, first: 100 },
      paramsSerializer: repeatedParams,
    });
    return listIn("getSubscribersAmong", response.data);
  }

  /**
   * The tier ("1000", "2000", "3000") of one viewer's sub to this channel, or
   * null when they aren't subscribed. Get Broadcaster Subscriptions filtered
   * to one user, with the broadcaster's token (channel:read:subscriptions).
   */
  async getViewerSubscriptionTier(userId: string): Promise<string | null> {
    try {
      const response = await this.clientApi().get<{ data: Pick<Subscription, "tier">[] }>("/subscriptions", {
        params: { broadcaster_id: this.broadcaster_id, user_id: userId },
      });
      return response.data.data[0]?.tier ?? null;
    } catch (error) {
      // 400: a channel that isn't Affiliate or Partner has no subscribers.
      if (axios.isAxiosError(error) && error.response?.status === 400) return null;
      throw error;
    }
  }

  async getSubscriptionByUserId(broadcasterId: string, userId: string): Promise<Subscription> {
    const response = await this.clientApi().get("/subscriptions/user", {
      params: { broadcaster_id: broadcasterId, user_id: userId },
    });
    const subscription = response.data.data[0];
    if (!subscription) {
      throw new Error(`Subscription for user ID ${userId} not found`);
    }
    return subscription;
  }

  // TODO: make it work with tier 1, 2, 3 so for example if there are 100 subscribers, 50 of them are tier 1, 30 of them are tier 2, and 20 of them are tier 3,
  async getSubscriberCount(): Promise<number> {
    const response = await this.clientApi().get("/subscriptions", {
      params: { broadcaster_id: this.broadcaster_id, first: 1 },
    });
    return response.data.total;
  }

  /** Subscriber count plus sub points (tier 2 = 2, tier 3 = 6), both from one call. */
  async getSubscriberTotals(): Promise<{ total: number; points: number }> {
    const response = await this.clientApi().get("/subscriptions", {
      params: { broadcaster_id: this.broadcaster_id, first: 1 },
    });
    return { total: response.data.total, points: response.data.points };
  }

  async isSubscriber(userId: string): Promise<boolean> {
    if (!this.broadcaster_id) {
      throw new Error("Broadcaster ID is required");
    }
    try {
      await this.getSubscriptionByUserId(this.broadcaster_id, userId);
      return true;
    } catch (error) {
      if ((error as AxiosError)?.response?.status === 404) {
        return false;
      }
      throw error;
    }
  }
}
