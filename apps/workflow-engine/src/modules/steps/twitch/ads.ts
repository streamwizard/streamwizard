import { twitchRunAd, twitchSnoozeAd } from "@repo/workflows/catalog/twitch-live";
import { defineHandler } from "../types";
import { helixStatus, isCooldown, twitchFailure } from "./errors";
import { answerLost, MAYBE_DONE } from "./once";

export const runAdHandler = defineHandler(twitchRunAd, async ({ config, ctx, services }) => {
  let ad: Awaited<ReturnType<ReturnType<typeof services.twitch>["ads"]["startCommercial"]>>;
  try {
    ad = await services.twitch(ctx.broadcasterId).ads.startCommercial(Number(config.seconds));
  } catch (error) {
    // 400: not live, or too soon after the last ad break.
    if (helixStatus(error) === 400) return { skip: "Twitch didn't run the ad: you're not live, or the last ad break was too recent." };
    if (isCooldown(error)) return { skip: "Twitch didn't run the ad: the last ad break was too recent." };
    if (answerLost(error)) return MAYBE_DONE;
    return twitchFailure(error, "Ad");
  }
  return { ok: true, message: `Ran a ${ad.length} s ad`, outputs: { nextAdInSeconds: ad.retry_after } };
});

export const snoozeAdHandler = defineHandler(twitchSnoozeAd, async ({ ctx, services }) => {
  try {
    await services.twitch(ctx.broadcasterId).ads.snoozeNextAd();
  } catch (error) {
    // 429: no snoozes left. 400: no ad scheduled.
    if (isCooldown(error)) return { skip: "You have no ad snoozes left." };
    if (helixStatus(error) === 400) return { skip: "There was no ad to snooze, or no snoozes left." };
    if (answerLost(error)) return MAYBE_DONE;
    return twitchFailure(error, "Ad snooze");
  }
  return { ok: true, message: "Snoozed the next ad" };
});
