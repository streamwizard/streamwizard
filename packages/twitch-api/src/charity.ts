import { TwitchApiBaseClient } from "./base-client";

/** An amount in minor units: value / 10^decimal_places is the amount. */
export interface CharityAmount {
  value: number;
  decimal_places: number;
  currency: string;
}

/** The running charity campaign, from Get Charity Campaign. */
export interface CharityCampaign {
  id: string;
  charity_name: string;
  charity_website: string;
  current_amount: CharityAmount;
  /** Null when the campaign has no target. */
  target_amount: CharityAmount | null;
}

export class TwitchCharityClient extends TwitchApiBaseClient {
  constructor(broadcaster_id: string | null = null) {
    super(broadcaster_id);
  }

  /** The charity campaign running now, or null. Needs channel:read:charity. */
  async getCampaign(): Promise<CharityCampaign | null> {
    const response = await this.clientApi().get("/charity/campaigns", { params: { broadcaster_id: this.broadcaster_id } });
    return response.data?.data?.[0] ?? null;
  }
}
