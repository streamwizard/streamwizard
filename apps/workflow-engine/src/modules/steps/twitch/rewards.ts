import { twitchRedemptionStatus, twitchRewardState, twitchRewardUpdate } from "@repo/workflows/catalog/twitch-rewards";
import { defineHandler, StepError } from "../types";
import { helixStatus, twitchFailure } from "./errors";
import { stepText } from "./text";

/** Twitch's longest reward title. */
const TITLE_MAX = 45;

/** 403/404 on a reward: not one StreamWizard made, or gone. Retrying won't help; the note says what to do. */
function notOurs(error: unknown, what: string) {
  const status = helixStatus(error);
  if (status === 403 || status === 404) {
    throw new StepError(`Twitch wouldn't let StreamWizard change that ${what}.`, false, { cause: error, note: "reward_not_ours" });
  }
  return twitchFailure(error, what === "reward" ? "Reward change" : "Redemption");
}

export const rewardStateHandler = defineHandler(twitchRewardState, async ({ config, ctx, services }) => {
  const patch = { on: { is_enabled: true }, off: { is_enabled: false }, pause: { is_paused: true }, resume: { is_paused: false } }[config.state];
  try {
    await services.twitch(ctx.broadcasterId).channels.updateCustomReward(config.rewardId, patch);
  } catch (error) {
    return notOurs(error, "reward");
  }
  return { ok: true, message: { on: "Turned the reward on", off: "Turned the reward off", pause: "Paused the reward", resume: "Unpaused the reward" }[config.state] };
});

export const rewardUpdateHandler = defineHandler(twitchRewardUpdate, async ({ config, scope, ctx, services }) => {
  const title = config.title ? stepText(config.title, scope, false, TITLE_MAX) : "";
  if (config.cost === undefined && !title) return { skip: "There was no new cost or title to set." };
  try {
    await services.twitch(ctx.broadcasterId).channels.updateCustomReward(config.rewardId, {
      ...(config.cost !== undefined ? { cost: config.cost } : {}),
      ...(title ? { title } : {}),
    });
  } catch (error) {
    // 400: another reward already has that title.
    if (helixStatus(error) === 400) return { skip: "Twitch refused the change: another reward may already have that title." };
    return notOurs(error, "reward");
  }
  return { ok: true, message: "Changed the reward" };
});

export const redemptionStatusHandler = defineHandler(twitchRedemptionStatus, async ({ config, scope, ctx, services }) => {
  const event = scope.event as { redemptionId?: unknown; reward?: { id?: unknown } } | null;
  const redemptionId = typeof event?.redemptionId === "string" ? event.redemptionId : "";
  const rewardId = typeof event?.reward?.id === "string" ? event.reward.id : "";
  if (!redemptionId || !rewardId) return { skip: "There was no redemption: this only works with the redemption trigger." };
  try {
    await services.twitch(ctx.broadcasterId).channels.setRedemptionStatus(rewardId, redemptionId, config.status === "complete" ? "FULFILLED" : "CANCELED");
  } catch (error) {
    return notOurs(error, "redemption");
  }
  return { ok: true, message: config.status === "complete" ? "Marked the redemption done" : "Refunded the redemption" };
});
