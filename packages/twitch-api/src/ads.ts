import { TwitchApiBaseClient } from "./base-client";

/**
 * Get Ad Schedule, as Twitch sends it. Twitch documents the times as RFC3339
 * and the numbers as strings, but has been seen sending unix seconds, so
 * callers should accept both (see toPublicAdSchedule in @repo/twitch-assets).
 */
export interface AdSchedule {
  next_ad_at: string | number | null;
  last_ad_at: string | number | null;
  duration: string | number | null;
  preroll_free_time: string | number | null;
  snooze_count: string | number | null;
  snooze_refresh_at: string | number | null;
}

export class TwitchAdsClient extends TwitchApiBaseClient {
  constructor(broadcaster_id: string | null = null) {
    super(broadcaster_id);
  }

  /**
   * The channel's ad schedule: the next ad, its length and the snoozes left.
   * Needs the broadcaster's token with channel:read:ads. Null when Twitch
   * returns nothing.
   */
  async getAdSchedule(): Promise<AdSchedule | null> {
    const response = await this.clientApi().get("/channels/ads", {
      params: { broadcaster_id: this.broadcaster_id },
    });
    return response.data?.data?.[0] ?? null;
  }

  /** Runs an ad break now, 30 to 180 seconds. Needs channel:edit:commercial. Returns the seconds until another may run. */
  async startCommercial(lengthSeconds: number): Promise<{ length: number; retry_after: number }> {
    const response = await this.clientApi().post("/channels/commercial", { broadcaster_id: this.broadcaster_id, length: lengthSeconds });
    const ad = response.data?.data?.[0];
    if (!ad) throw new Error("Twitch returned no ad");
    return ad;
  }

  /** Pushes the next scheduled ad back 5 minutes, if a snooze is left. Needs channel:manage:ads. */
  async snoozeNextAd(): Promise<void> {
    await this.clientApi().post("/channels/ads/schedule/snooze", null, { params: { broadcaster_id: this.broadcaster_id } });
  }
}
