import { TwitchApiBaseClient } from "./base-client";

export interface UpdateChannelParams {
  title?: string;
  game_id?: string;
}

/** The subset of `GET /channels` we use. Helix returns a good deal more. */
export interface ChannelInformation {
  broadcaster_id: string;
  broadcaster_login: string;
  broadcaster_name: string;
  broadcaster_language: string;
  game_id: string;
  game_name: string;
  title: string;
  tags: string[];
}

/** The subset of a custom channel point reward we use. */
export interface CustomReward {
  id: string;
  title: string;
  cost: number;
  is_enabled: boolean;
}

/** Create Custom Reward fields we set. */
export interface NewCustomReward {
  title: string;
  cost: number;
  prompt?: string;
  is_user_input_required?: boolean;
  /** "#RRGGBB". */
  background_color?: string;
  is_enabled?: boolean;
}

/** Update Custom Reward fields we change. Unset ones stay as they are. */
export interface CustomRewardUpdate {
  title?: string;
  cost?: number;
  is_enabled?: boolean;
  is_paused?: boolean;
}

export class TwitchChannelsClient extends TwitchApiBaseClient {
  /**
   * The channel's own channel point rewards. Requires `channel:read:redemptions`.
   * `onlyOurs`: only the rewards StreamWizard created, the only ones Twitch
   * lets StreamWizard change.
   */
  async getCustomRewards(options: { onlyOurs?: boolean } = {}): Promise<CustomReward[]> {
    const response = await this.clientApi().get<{ data: CustomReward[] }>("/channel_points/custom_rewards", {
      params: { broadcaster_id: this.broadcaster_id, ...(options.onlyOurs ? { only_manageable_rewards: true } : {}) },
    });
    return response.data.data;
  }

  /**
   * Creates a channel point reward owned by StreamWizard (so workflows may
   * change it later). Requires `channel:manage:redemptions`.
   */
  async createCustomReward(input: NewCustomReward): Promise<CustomReward> {
    const response = await this.clientApi().post<{ data: CustomReward[] }>("/channel_points/custom_rewards", input, {
      params: { broadcaster_id: this.broadcaster_id },
    });
    const reward = response.data.data[0];
    if (!reward) throw new Error("Twitch returned no reward");
    return reward;
  }

  /** Changes a reward StreamWizard created. Twitch refuses (403) any other. Requires `channel:manage:redemptions`. */
  async updateCustomReward(rewardId: string, patch: CustomRewardUpdate): Promise<void> {
    await this.clientApi().patch("/channel_points/custom_rewards", patch, {
      params: { broadcaster_id: this.broadcaster_id, id: rewardId },
    });
  }

  /**
   * Completes a redemption, or refunds it (CANCELED gives the points back).
   * Only for rewards StreamWizard created. Requires `channel:manage:redemptions`.
   */
  async setRedemptionStatus(rewardId: string, redemptionId: string, status: "FULFILLED" | "CANCELED"): Promise<void> {
    await this.clientApi().patch(
      "/channel_points/custom_rewards/redemptions",
      { status },
      { params: { broadcaster_id: this.broadcaster_id, reward_id: rewardId, id: redemptionId } },
    );
  }

  /** Update the broadcaster's channel title and/or game. Requires `channel:manage:broadcast` scope. */
  async updateChannelInfo(broadcasterId: string, params: UpdateChannelParams): Promise<void> {
    await this.clientApi().patch("/channels", params, {
      params: { broadcaster_id: broadcasterId },
    });
  }

  /**
   * The channel's current title and category, straight from Twitch.
   *
   * Read live rather than from our own tables because the streamer may have
   * changed it from the Twitch app or a mod tool since we last saw a
   * `channel.update`, and an editor that opens on a stale title will happily
   * write that stale title back.
   *
   * App token: no scope required.
   */
  async getChannelInformation(broadcasterId: string): Promise<ChannelInformation | undefined> {
    const response = await this.appApi().get<{ data: ChannelInformation[] }>("/channels", {
      params: { broadcaster_id: broadcasterId },
    });
    return response.data.data?.[0];
  }
}
