import { PREDICTION_LIMITS, twitchPrediction } from "@repo/workflows/catalog/twitch-channel";
import { defineHandler, StepError } from "../types";
import { helixStatus, twitchFailure } from "./errors";
import { stepText } from "./text";

export const predictionHandler = defineHandler(twitchPrediction, async ({ config, scope, ctx, services }) => {
  const title = stepText(config.title, scope, false, PREDICTION_LIMITS.title);
  if (!title) return { skip: "The prediction question was empty." };
  let prediction: Awaited<ReturnType<ReturnType<typeof services.twitch>["predictions"]["createPrediction"]>>;
  try {
    prediction = await services
      .twitch(ctx.broadcasterId)
      .predictions.createPrediction({ title, outcomes: config.outcomes, windowSeconds: config.seconds });
  } catch (error) {
    if (helixStatus(error) === 403) throw new StepError("Twitch didn't allow the prediction.", false, { cause: error, note: "twitch_affiliate" });
    return twitchFailure(error, "Prediction");
  }
  return { ok: true, message: `Started the prediction "${title}"`, outputs: { predictionId: prediction.id } };
});
