import type { HelixPredictionOutcome } from "@repo/twitch-api";
import { twitchEndPoll, twitchEndPrediction } from "@repo/workflows/catalog/twitch-channel";
import { defineHandler } from "../types";
import { twitchFailure } from "./errors";
import { stepText } from "./text";

/** The outcome a "winner" names: its number (1, 2, ...) or its name, any case. */
export function pickOutcome(outcomes: readonly HelixPredictionOutcome[], winner: string): HelixPredictionOutcome | undefined {
  const text = winner.trim();
  if (/^\d{1,2}$/.test(text)) return outcomes[Number(text) - 1];
  return outcomes.find((o) => o.title.toLowerCase() === text.toLowerCase());
}

export const endPollHandler = defineHandler(twitchEndPoll, async ({ config, ctx, services }) => {
  const polls = services.twitch(ctx.broadcasterId).polls;
  try {
    const poll = await polls.getLatestPoll();
    if (!poll || poll.status !== "ACTIVE") return { skip: "There was no poll running." };
    await polls.endPoll(poll.id, config.show === "results" ? "TERMINATED" : "ARCHIVED");
  } catch (error) {
    return twitchFailure(error, "Poll end");
  }
  return { ok: true, message: "Ended the poll" };
});

export const endPredictionHandler = defineHandler(twitchEndPrediction, async ({ config, scope, ctx, services }) => {
  const predictions = services.twitch(ctx.broadcasterId).predictions;
  try {
    const prediction = await predictions.getLatestPrediction();
    if (!prediction || (prediction.status !== "ACTIVE" && prediction.status !== "LOCKED")) return { skip: "There was no prediction open." };
    if (config.action === "lock") {
      if (prediction.status === "LOCKED") return { skip: "The prediction was already locked." };
      await predictions.endPrediction(prediction.id, "LOCKED");
      return { ok: true, message: "Locked the prediction" };
    }
    if (config.action === "cancel") {
      await predictions.endPrediction(prediction.id, "CANCELED");
      return { ok: true, message: "Cancelled the prediction; points went back" };
    }
    const winner = pickOutcome(prediction.outcomes, stepText(config.winner, scope, false, 200));
    if (!winner) return { skip: `None of the outcomes is "${config.winner}". Use an outcome's name or its number.` };
    await predictions.endPrediction(prediction.id, "RESOLVED", winner.id);
    return { ok: true, message: `Picked the winner: ${winner.title}` };
  } catch (error) {
    return twitchFailure(error, "Prediction");
  }
});
