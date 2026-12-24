import { twitchRunAd, twitchSnoozeAd } from "@repo/workflows/catalog/twitch-live";
import { defineHandler } from "../types";
import { helixStatus, isCooldown, twitchFailure } from "./errors";
import { sendAtMostOnce } from "./once";

export const runAdHandler = defineHandler(twitchRunAd, async ({ config, ctx, services }) => {
  let ad: Awaited<ReturnType<ReturnType<typeof services.twitch>["ads"]["startCommercial"]>>;
  try {
    ad = await sendAtMostOnce({ ctx, services }, () => services.twitch(ctx.broadcasterId).ads.startCommercial(Number(config.seconds)));
  } catch (error) {
    // 400: not live, or too soon after the last ad break.
    if (helixStatus(error) === 400) return { skip: "Twitch didn't run the ad: you're not live, or the last ad break was too recent." };
    if (isCooldown(error)) return { skip: "Twitch didn't run the ad: the last ad break was too recent." };
    return twitchFailure(error, "Ad");
  }
  return { ok: true, message: `Ran a ${ad.length} s ad`, outputs: { nextAdInSeconds: ad.retry_after } };
});

export const snoozeAdHandler = defineHandler(twitchSnoozeAd, async ({ ctx, services }) => {
  try {
    await sendAtMostOnce({ ctx, services }, () => services.twitch(ctx.broadcasterId).ads.snoozeNextAd());
  } catch (error) {
    // 429: no snoozes left. 400: no ad scheduled.
    if (isCooldown(error)) return { skip: "You have no ad snoozes left." };
    if (helixStatus(error) === 400) return { skip: "There was no ad to snooze, or no snoozes left." };
    return twitchFailure(error, "Ad snooze");
  }
  return { ok: true, message: "Snoozed the next ad" };
});
