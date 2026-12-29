import { TwitchApiBaseClient } from "./base-client";
import { listIn } from "./id-list";

export interface UpdateChannelParams {
  title?: string;
  game_id?: string;
  /** Up to 10 tags, each 25 characters with no spaces or symbols. Replaces the channel's tags. */
  tags?: string[];
  /** ISO 639-1 code, or "other". */
  broadcaster_language?: string;
  /** Labels to turn on or off; labels left out stay as they are. */
  content_classification_labels?: { id: ContentLabelId; is_enabled: boolean }[];
  is_branded_content?: boolean;
  /** Seconds of stream delay, 0 to 900. Partner only. */
  delay?: number;
}

/** The content labels a channel can set itself (MatureGame comes from the category). */
export type ContentLabelId =
  | "DebatedSocialIssuesAndPolitics"
  | "DrugsIntoxication"
  | "SexualThemes"
  | "ViolentGraphic"
  | "Gambling"
  | "ProfanityVulgarity";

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
  is_max_per_stream_enabled?: boolean;
  max_per_stream?: number;
  is_max_per_user_per_stream_enabled?: boolean;
  max_per_user_per_stream?: number;
  is_global_cooldown_enabled?: boolean;
  /** Seconds. */
  global_cooldown_seconds?: number;
  /** Redemptions go straight to FULFILLED: then they can't be completed or refunded. */
  should_redemptions_skip_request_queue?: boolean;
}

/** Update Custom Reward fields we change. Unset ones stay as they are. */
export interface CustomRewardUpdate {
  title?: string;
  cost?: number;
  prompt?: string;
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

  /** Deletes a reward StreamWizard created. Twitch refuses (403) any other. Requires `channel:manage:redemptions`. */
  async deleteCustomReward(rewardId: string): Promise<void> {
    await this.clientApi().delete("/channel_points/custom_rewards", {
      params: { broadcaster_id: this.broadcaster_id, id: rewardId },
    });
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

  /** The user ids of the channel's editors, all in one page. Needs channel:read:editors. */
  async getEditorIds(): Promise<string[]> {
    const response = await this.clientApi().get<{ data: { user_id: string }[] }>("/channels/editors", {
      params: { broadcaster_id: this.broadcaster_id },
    });
    return listIn("getEditorIds", response.data).map(({ user_id }) => user_id);
  }
}
