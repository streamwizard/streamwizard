import { z } from "zod";
import { defineAction, type StepDef } from "./types";

/**
 * Channel point rewards StreamWizard made for the streamer (from the reward
 * picker's "New StreamWizard reward"). Twitch only lets an app change the
 * rewards it created, so these steps list and act on those only. They share
 * the workflow_rewards scope set (channel:manage:redemptions).
 */

const rewardField = {
  key: "rewardId",
  label: "Reward",
  input: "reward",
  streamwizardRewards: true,
  help: "Only rewards StreamWizard made can be changed: make one with New StreamWizard reward.",
} as const;

export const twitchRewardState = defineAction({
  type: "twitch.reward_state",
  kind: "action",
  provider: "twitch",
  category: "Rewards",
  label: "Turn a reward on or off",
  icon: "toggle-right",
  help: "Turn a StreamWizard reward on or off, or pause it (it stays visible, but nobody can redeem it).",
  config: z.object({
    rewardId: z.string().trim().min(1).max(100),
    state: z.enum(["on", "off", "pause", "resume"]).default("on"),
  }),
  fields: [
    rewardField,
    {
      key: "state",
      label: "Do",
      input: "select",
      options: [
        { value: "on", label: "Turn it on" },
        { value: "off", label: "Turn it off" },
        { value: "pause", label: "Pause it" },
        { value: "resume", label: "Unpause it" },
      ],
    },
  ],
  initialConfig: { state: "on" },
  requires: { scopes: ["channel:manage:redemptions"] },
  summary: (c) => ({ on: "Turn the reward on", off: "Turn the reward off", pause: "Pause the reward", resume: "Unpause the reward" })[c.state],
});

export const twitchRewardUpdate = defineAction({
  type: "twitch.reward_update",
  kind: "action",
  provider: "twitch",
  category: "Rewards",
  label: "Change a reward",
  icon: "coins",
  help: "Change a StreamWizard reward's cost, its title, or both. Leave one empty to keep it.",
  config: z
    .object({
      rewardId: z.string().trim().min(1).max(100),
      /** Points; empty keeps the cost. */
      cost: z.number().int().min(1).max(10_000_000).optional(),
      title: z.string().trim().max(200).default(""),
    })
    .refine((c) => c.cost !== undefined || c.title !== "", { message: "Set a new cost, a new title or both." }),
  fields: [
    rewardField,
    { key: "cost", label: "New cost (points)", input: "number" },
    { key: "title", label: "New title", input: "template", help: "Twitch keeps the first 45 characters." },
  ],
  requires: { scopes: ["channel:manage:redemptions"] },
  summary: (c) => (c.cost !== undefined ? `Reward costs ${c.cost}` : `Rename the reward: ${c.title}`),
});

export const twitchRedemptionStatus = defineAction({
  type: "twitch.redemption_status",
  kind: "action",
  provider: "twitch",
  category: "Rewards",
  label: "Complete or refund the redemption",
  icon: "receipt",
  help: "Mark the redemption that started this workflow as done, or refund the points. Only for a StreamWizard reward, with the redemption trigger.",
  config: z.object({ status: z.enum(["complete", "refund"]).default("complete") }),
  fields: [
    {
      key: "status",
      label: "Do",
      input: "select",
      options: [
        { value: "complete", label: "Mark it done" },
        { value: "refund", label: "Refund the points" },
      ],
    },
  ],
  initialConfig: { status: "complete" },
  requires: { scopes: ["channel:manage:redemptions"] },
  summary: (c) => (c.status === "complete" ? "Mark the redemption done" : "Refund the redemption"),
});

export const TWITCH_REWARD_STEPS: readonly StepDef[] = [twitchRewardState, twitchRewardUpdate, twitchRedemptionStatus];
