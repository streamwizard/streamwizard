import { TwitchApiBaseClient } from "./base-client";

/**
 * The writable fields of a custom reward, as Create and Update Custom Reward
 * take them. Update takes any subset.
 */
export interface CustomRewardInput {
  title: string;
  cost: number;
  prompt?: string;
  is_enabled?: boolean;
  background_color?: string;
  is_user_input_required?: boolean;
  is_max_per_stream_enabled?: boolean;
  max_per_stream?: number;
  is_max_per_user_per_stream_enabled?: boolean;
  max_per_user_per_stream?: number;
  is_global_cooldown_enabled?: boolean;
  global_cooldown_seconds?: number;
  is_paused?: boolean;
  should_redemptions_skip_request_queue?: boolean;
}

/** A custom reward from Get, Create or Update Custom Reward (the fields we read). */
export interface HelixCustomReward {
  id: string;
  broadcaster_id: string;
  title: string;
  cost: number;
  prompt: string;
  is_enabled: boolean;
  is_paused: boolean;
  is_in_stock: boolean;
  background_color: string;
  should_redemptions_skip_request_queue: boolean;
  cooldown_expires_at: string | null;
  redemptions_redeemed_current_stream: number | null;
}

export type RedemptionSettleStatus = "FULFILLED" | "CANCELED";

/**
 * Custom rewards and their redemptions. Every call needs the broadcaster's
 * token with channel:manage:redemptions, and Twitch only lets the client id
 * that created a reward update it, delete it or settle its redemptions.
 */
export class TwitchChannelPointsClient extends TwitchApiBaseClient {
  constructor(broadcaster_id: string | null = null) {
    super(broadcaster_id);
  }

  /** The rewards this app created on the channel. */
  async getManageableRewards(): Promise<HelixCustomReward[]> {
    const response = await this.clientApi().get("/channel_points/custom_rewards", {
      params: { broadcaster_id: this.broadcaster_id, only_manageable_rewards: true },
    });
    return response.data?.data ?? [];
  }

  async createReward(input: CustomRewardInput): Promise<HelixCustomReward> {
    const response = await this.clientApi().post("/channel_points/custom_rewards", input, {
      params: { broadcaster_id: this.broadcaster_id },
    });
    return response.data.data[0];
  }

  async updateReward(rewardId: string, input: Partial<CustomRewardInput>): Promise<HelixCustomReward> {
    const response = await this.clientApi().patch("/channel_points/custom_rewards", input, {
      params: { broadcaster_id: this.broadcaster_id, id: rewardId },
    });
    return response.data.data[0];
  }

  async deleteReward(rewardId: string): Promise<void> {
    await this.clientApi().delete("/channel_points/custom_rewards", {
      params: { broadcaster_id: this.broadcaster_id, id: rewardId },
    });
  }

  /** Marks one UNFULFILLED redemption fulfilled, or cancels it (refunding the viewer's points). */
  async settleRedemption(rewardId: string, redemptionId: string, status: RedemptionSettleStatus): Promise<void> {
    await this.clientApi().patch(
      "/channel_points/custom_rewards/redemptions",
      { status },
      { params: { broadcaster_id: this.broadcaster_id, reward_id: rewardId, id: redemptionId } },
    );
  }
}
