import { TwitchApiBaseClient } from "./base-client";

export class TwitchRaidsClient extends TwitchApiBaseClient {
  constructor(broadcaster_id: string | null = null) {
    super(broadcaster_id);
  }

  /**
   * Starts a raid to another channel: Twitch shows the countdown, the
   * streamer can still press "Raid now" or cancel. Needs the broadcaster's
   * token with channel:manage:raids. Twitch allows 10 raid requests per 10
   * minutes.
   */
  async startRaid(toBroadcasterId: string): Promise<{ created_at: string; is_mature: boolean }> {
    const response = await this.clientApi().post("/raids", null, {
      params: { from_broadcaster_id: this.broadcaster_id, to_broadcaster_id: toBroadcasterId },
    });
    const raid = response.data?.data?.[0];
    if (!raid) throw new Error("Twitch returned no raid");
    return raid;
  }

  /** Cancels a raid that is counting down. Needs channel:manage:raids. */
  async cancelRaid(): Promise<void> {
    await this.clientApi().delete("/raids", { params: { broadcaster_id: this.broadcaster_id } });
  }
}
