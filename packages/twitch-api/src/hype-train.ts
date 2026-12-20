import { TwitchApiBaseClient } from "./base-client";

/** The running hype train, from Get Hype Train Status. */
export interface HypeTrainNow {
  level: number;
  total: number;
  progress: number;
  goal: number;
  expires_at: string;
  is_shared_train: boolean;
}

export interface HypeTrainStatus {
  /** Null when no hype train is running. */
  current: HypeTrainNow | null;
  all_time_high: { level: number; total: number; achieved_at: string } | null;
}

export class TwitchHypeTrainClient extends TwitchApiBaseClient {
  constructor(broadcaster_id: string | null = null) {
    super(broadcaster_id);
  }

  /** Whether a hype train runs now, and the channel's record. Needs channel:read:hype_train. */
  async getStatus(): Promise<HypeTrainStatus> {
    const response = await this.clientApi().get("/hypetrain/status", { params: { broadcaster_id: this.broadcaster_id } });
    const row = response.data?.data?.[0];
    return { current: row?.current ?? null, all_time_high: row?.all_time_high ?? null };
  }
}
