import type { HelixPredictionOutcome } from "@repo/twitch-api";
import { twitchEndPoll, twitchEndPrediction } from "@repo/workflows/catalog/twitch-channel";
import { defineHandler } from "../types";
import { helixStatus, maybeDone, twitchFailure } from "./errors";
import { firstSentAt, sendAgain } from "./once";
import { stepText } from "./text";

/**
 * The outcome a "winner" names: its name in any case, or its number (1, 2, ...).
 * The name goes first, so with outcomes called "5" and "1", "1" is the one with that name.
 */
export function pickOutcome(outcomes: readonly HelixPredictionOutcome[], winner: string): HelixPredictionOutcome | undefined {
  const text = winner.trim();
  const named = outcomes.find((o) => o.title.trim().toLowerCase() === text.toLowerCase());
  return named ?? (/^\d{1,2}$/.test(text) ? outcomes[Number(text) - 1] : undefined);
}

/** Whether a poll or prediction started after an earlier try of this step. A new one only starts once the last is over. */
const startedSince = (startedAt: string, sentAt: number | null): boolean => sentAt !== null && Date.parse(startedAt) > sentAt;

export const endPollHandler = defineHandler(twitchEndPoll, async ({ config, ctx, services }) => {
  const polls = services.twitch(ctx.broadcasterId).polls;
  try {
    const poll = await polls.getLatestPoll();
    const sentAt = await firstSentAt({ ctx, services });
    if (poll?.status === "ACTIVE" && !startedSince(poll.started_at, sentAt)) {
      await sendAgain({ ctx, services }, () => polls.endPoll(poll.id, config.show === "results" ? "TERMINATED" : "ARCHIVED"));
    } else if (sentAt === null) return { skip: "There was no poll running." };
  } catch (error) {
    // 400: it ended while we asked.
    if (helixStatus(error) === 400) return { skip: "The poll had just ended." };
    return twitchFailure(error, "Poll end");
  }
  return { ok: true, message: "Ended the poll" };
});

export const endPredictionHandler = defineHandler(twitchEndPrediction, async ({ config, scope, ctx, services }) => {
  const predictions = services.twitch(ctx.broadcasterId).predictions;
  try {
    const prediction = await predictions.getLatestPrediction();
    const sentAt = await firstSentAt({ ctx, services });
    // After a lost answer, a prediction that is locked or over can be what this step asked for.
    const lost = sentAt !== null;
    const open = prediction?.status === "ACTIVE" || prediction?.status === "LOCKED";
    if (!prediction || (!open && !lost)) return { skip: "There was no prediction open." };
    if (startedSince(prediction.created_at, sentAt)) return maybeDone("Twitch");
    const endedOtherwise = { skip: "The prediction ended with another result." };
    const end = (status: "LOCKED" | "CANCELED" | "RESOLVED", winnerId?: string) =>
      sendAgain({ ctx, services }, () => predictions.endPrediction(prediction.id, status, winnerId));
    if (config.action === "lock") {
      if (prediction.status === "LOCKED" && !lost) return { skip: "The prediction was already locked." };
      if (prediction.status === "ACTIVE") await end("LOCKED");
      return { ok: true, message: "Locked the prediction" };
    }
    if (config.action === "cancel") {
      if (open) await end("CANCELED");
      else if (prediction.status !== "CANCELED") return endedOtherwise;
      return { ok: true, message: "Cancelled the prediction; points went back" };
    }
    const wanted = stepText(config.winner, scope, false, 200);
    const winner = pickOutcome(prediction.outcomes, wanted);
    if (!winner) return { skip: `None of the outcomes is "${wanted}". Use an outcome's name or its number.` };
    if (open) await end("RESOLVED", winner.id);
    else if (prediction.status !== "RESOLVED" || (prediction.winning_outcome_id ?? winner.id) !== winner.id) return endedOtherwise;
    return { ok: true, message: `Picked the winner: ${winner.title}` };
  } catch (error) {
    // 400: it locked or ended while we asked.
    if (helixStatus(error) === 400) return { skip: "The prediction had just ended or was locked." };
    return twitchFailure(error, "Prediction");
  }
});
