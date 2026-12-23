import { TwitchApiBaseClient } from "./base-client";

export type HelixPredictionStatus = "ACTIVE" | "LOCKED" | "RESOLVED" | "CANCELED";

export interface HelixPredictionOutcome {
  id: string;
  title: string;
  /** How many viewers picked this outcome. */
  users: number;
  /** Channel points put on it. */
  channel_points: number;
  color: "BLUE" | "PINK";
}

/** A prediction from Get Predictions. */
export interface HelixPrediction {
  id: string;
  broadcaster_id: string;
  broadcaster_name: string;
  broadcaster_login: string;
  title: string;
  /** Null until the streamer picks the winner. */
  winning_outcome_id: string | null;
  outcomes: HelixPredictionOutcome[];
  /** Seconds viewers have to predict before it locks. */
  prediction_window: number;
  status: HelixPredictionStatus;
  created_at: string;
  /** Null until it is resolved or canceled. */
  ended_at: string | null;
  /** Null while viewers can still predict. */
  locked_at: string | null;
}

export class TwitchPredictionsClient extends TwitchApiBaseClient {
  constructor(broadcaster_id: string | null = null) {
    super(broadcaster_id);
  }

  /**
   * The channel's newest prediction, running or not, or null when it never
   * ran one. Needs the broadcaster's token with channel:read:predictions.
   */
  async getLatestPrediction(): Promise<HelixPrediction | null> {
    const response = await this.clientApi().get("/predictions", {
      params: { broadcaster_id: this.broadcaster_id, first: 1 },
    });
    return response.data?.data?.[0] ?? null;
  }

  /**
   * Starts a prediction on the channel: a title (up to 45 characters), 2 to
   * 10 outcomes (up to 25 each) and 30 to 1800 seconds to predict. Needs the
   * broadcaster's token with channel:manage:predictions.
   */
  async createPrediction(params: { title: string; outcomes: readonly string[]; windowSeconds: number }): Promise<HelixPrediction> {
    const response = await this.clientApi().post("/predictions", {
      broadcaster_id: this.broadcaster_id,
      title: params.title,
      outcomes: params.outcomes.map((title) => ({ title })),
      prediction_window: params.windowSeconds,
    });
    const prediction = response.data?.data?.[0];
    if (!prediction) throw new Error("Twitch returned no prediction");
    return prediction;
  }

  /**
   * Locks a prediction, resolves it with a winning outcome, or cancels it
   * (points go back). Needs channel:manage:predictions.
   */
  async endPrediction(predictionId: string, status: "LOCKED" | "RESOLVED" | "CANCELED", winningOutcomeId?: string): Promise<void> {
    await this.clientApi().patch("/predictions", {
      broadcaster_id: this.broadcaster_id,
      id: predictionId,
      status,
      ...(winningOutcomeId ? { winning_outcome_id: winningOutcomeId } : {}),
    });
  }
}
