import { REWARD_LIMITS, twitchRedemptionStatus, twitchRewardCreate, twitchRewardDelete, twitchRewardState, twitchRewardUpdate } from "@repo/workflows/catalog/twitch-rewards";
import { defineHandler, StepError } from "../types";
import { helixStatus, isNotAllowed, twitchFailure, twitchMessage } from "./errors";
import { answerWasLost, sendAgain } from "./once";
import { stepText } from "./text";

const TITLE_MAX = REWARD_LIMITS.title;

const NEEDS_AFFILIATE = "Channel point rewards need Twitch Affiliate or Partner.";

/** Twitch's 403 names the rule it's about: this one, or a reward another app made. */
function needsAffiliate(error: unknown): boolean {
  return isNotAllowed(error) && /affiliate/i.test(twitchMessage(error));
}

/** 403/404 on a reward: not one StreamWizard made, or gone. Retrying won't help; the note says what to do. */
function notOurs(error: unknown, what: string) {
  if (needsAffiliate(error)) throw new StepError(NEEDS_AFFILIATE, false, { cause: error });
  if (isNotAllowed(error) || helixStatus(error) === 404) {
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
  const prompt = config.prompt ? stepText(config.prompt, scope, false, REWARD_LIMITS.prompt) : "";
  if (config.cost === undefined && !title && !prompt) return { skip: "There was no new cost, title or description to set." };
  try {
    await services.twitch(ctx.broadcasterId).channels.updateCustomReward(config.rewardId, {
      ...(config.cost !== undefined ? { cost: config.cost } : {}),
      ...(title ? { title } : {}),
      ...(prompt ? { prompt } : {}),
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
    const { channels } = services.twitch(ctx.broadcasterId);
    await sendAgain({ ctx, services }, () => channels.setRedemptionStatus(rewardId, redemptionId, config.status === "complete" ? "FULFILLED" : "CANCELED"), 404);
  } catch (error) {
    // 404: the redemption isn't open anymore, or its reward is gone.
    if (helixStatus(error) === 404) {
      throw new StepError("Twitch has no open redemption to change: it was already completed or refunded, or its reward is gone.", false, { cause: error });
    }
    return notOurs(error, "redemption");
  }
  return { ok: true, message: config.status === "complete" ? "Marked the redemption done" : "Refunded the redemption" };
});

export const rewardCreateHandler = defineHandler(twitchRewardCreate, async ({ config, scope, ctx, services }) => {
  const title = stepText(config.title, scope, false, TITLE_MAX).trim();
  if (!title) return { skip: "The reward had no title." };
  const prompt = config.prompt ? stepText(config.prompt, scope, false, REWARD_LIMITS.prompt) : "";
  const channels = services.twitch(ctx.broadcasterId).channels;
  try {
    const existing = (await channels.getCustomRewards({ onlyOurs: true })).find((r) => r.title.toLowerCase() === title.toLowerCase());
    if (existing) return { ok: true, message: `"${existing.title}" was already there`, outputs: { rewardId: existing.id } };
    const reward = await channels.createCustomReward({
      title,
      cost: config.cost,
      ...(prompt ? { prompt } : {}),
      is_user_input_required: config.needsText,
      is_enabled: true,
      ...(config.color ? { background_color: config.color.toUpperCase() } : {}),
      ...(config.maxPerStream > 0 ? { is_max_per_stream_enabled: true, max_per_stream: config.maxPerStream } : {}),
      ...(config.maxPerUser > 0 ? { is_max_per_user_per_stream_enabled: true, max_per_user_per_stream: config.maxPerUser } : {}),
      ...(config.cooldownSeconds > 0 ? { is_global_cooldown_enabled: true, global_cooldown_seconds: config.cooldownSeconds } : {}),
      should_redemptions_skip_request_queue: config.skipQueue,
    });
    return { ok: true, message: `Created the reward "${reward.title}"`, outputs: { rewardId: reward.id } };
  } catch (error) {
    const status = helixStatus(error);
    // 400: a reward of yours made on Twitch has that title, or you're at 50 rewards. 403: not Affiliate or Partner.
    if (status === 400) return { skip: "Twitch refused it: another reward may have that title, or you have 50 rewards." };
    if (isNotAllowed(error)) throw new StepError(NEEDS_AFFILIATE, false, { cause: error });
    return twitchFailure(error, "Reward create");
  }
});

export const rewardDeleteHandler = defineHandler(twitchRewardDelete, async ({ config, scope, ctx, services }) => {
  const title = stepText(config.title, scope, false, 200).trim();
  const channels = services.twitch(ctx.broadcasterId).channels;
  try {
    const reward = (await channels.getCustomRewards({ onlyOurs: true })).find((r) => r.title.toLowerCase() === title.toLowerCase());
    if (reward) await sendAgain({ ctx, services }, () => channels.deleteCustomReward(reward.id), 404);
    else if (!(await answerWasLost({ ctx, services }))) return { skip: `There's no StreamWizard reward called "${title}".` };
  } catch (error) {
    if (helixStatus(error) === 404) return { skip: "That reward was already gone." };
    return notOurs(error, "reward");
  }
  return { ok: true, message: `Deleted the reward "${title}"` };
});
