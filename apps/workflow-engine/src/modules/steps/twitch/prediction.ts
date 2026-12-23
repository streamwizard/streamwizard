import { PREDICTION_LIMITS, twitchPrediction } from "@repo/workflows/catalog/twitch-channel";
import { defineHandler, StepError } from "../types";
import { helixStatus, twitchFailure } from "./errors";
import { isTheOneSent, sendOnce } from "./once";
import { stepText } from "./text";

export const predictionHandler = defineHandler(twitchPrediction, async ({ config, scope, ctx, services }) => {
  const title = stepText(config.title, scope, false, PREDICTION_LIMITS.title);
  if (!title) return { skip: "The prediction question was empty." };
  const predictions = services.twitch(ctx.broadcasterId).predictions;
  let prediction: Awaited<ReturnType<typeof predictions.createPrediction>>;
  try {
    prediction = await sendOnce(
      { ctx, services },
      {
        find: async (sentAt) => {
          const latest = await predictions.getLatestPrediction();
          return latest && isTheOneSent(latest, latest.created_at, title, sentAt) ? latest : null;
        },
        send: () => predictions.createPrediction({ title, outcomes: config.outcomes, windowSeconds: config.seconds }),
      },
    );
  } catch (error) {
    if (helixStatus(error) === 403) throw new StepError("Twitch didn't allow the prediction.", false, { cause: error, note: "twitch_affiliate" });
    if (helixStatus(error) === 400) return { skip: "Twitch didn't start the prediction: another one is probably still running." };
    return twitchFailure(error, "Prediction");
  }
  return { ok: true, message: `Started the prediction "${title}"`, outputs: { predictionId: prediction.id } };
});
