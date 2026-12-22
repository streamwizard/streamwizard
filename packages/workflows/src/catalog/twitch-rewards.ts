import { z } from "zod";
import { defineAction, type StepDef } from "./types";

/**
 * Channel point rewards StreamWizard made for the streamer (from the reward
 * picker's "New reward"). Twitch only lets an app change the
 * rewards it created, so these steps list and act on those only. They share
 * the workflow_rewards scope set (channel:manage:redemptions).
 */

const rewardField = {
  key: "rewardId",
  label: "Reward",
  input: "reward",
  streamwizardRewards: true,
  help: "Only rewards StreamWizard made can be changed: make one with New reward.",
} as const;

export const twitchRewardState = defineAction({
  type: "twitch.reward_state",
  kind: "action",
  askBeforeTest: true,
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
  askBeforeTest: true,
  provider: "twitch",
  category: "Rewards",
  label: "Change a reward",
  icon: "coins",
  help: "Change a StreamWizard reward's cost, title or description. Leave one empty to keep it.",
  config: z
    .object({
      rewardId: z.string().trim().min(1).max(100),
      /** Points; empty keeps the cost. */
      cost: z.number().int().min(1).max(1_000_000_000).optional(),
      title: z.string().trim().max(200).default(""),
      prompt: z.string().trim().max(400).default(""),
    })
    .refine((c) => c.cost !== undefined || c.title !== "" || c.prompt !== "", { message: "Set a new cost, title or description." }),
  fields: [
    rewardField,
    { key: "cost", label: "New cost (points)", input: "number", min: 1, max: 1_000_000_000 },
    { key: "title", label: "New title", input: "template", help: "Twitch keeps the first 45 characters." },
    { key: "prompt", label: "New description", input: "template", advanced: true, help: "Twitch keeps the first 200 characters." },
  ],
  requires: { scopes: ["channel:manage:redemptions"] },
  summary: (c) => (c.cost !== undefined ? `Reward costs ${c.cost}` : `Rename the reward: ${c.title}`),
});

export const twitchRedemptionStatus = defineAction({
  type: "twitch.redemption_status",
  kind: "action",
  askBeforeTest: true,
  provider: "twitch",
  category: "Rewards",
  label: "Complete or refund the redemption",
  icon: "receipt",
  help: "Mark the redemption that started this workflow as done, or refund the points. Only for a StreamWizard reward, with the redemption trigger.",
  onlyWith: ["stream.redemption"],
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

/** Create Custom Rewards' limits. */
export const REWARD_LIMITS = { title: 45, prompt: 200, maxCost: 1_000_000_000, maxCount: 1_000_000, maxCooldown: 604_800 } as const;

export const twitchRewardCreate = defineAction({
  type: "twitch.reward_create",
  kind: "action",
  askBeforeTest: true,
  provider: "twitch",
  category: "Rewards",
  label: "Create a reward",
  icon: "circle-plus",
  help: "Make a new StreamWizard channel point reward, like a bonus reward for one stream. If one with that title is already there, it's used instead. Twitch allows 50 rewards per channel.",
  config: z.object({
    title: z.string().trim().min(1).max(200),
    cost: z.number().int().min(1).max(REWARD_LIMITS.maxCost).default(1000),
    prompt: z.string().trim().max(400).default(""),
    needsText: z.boolean().default(false),
    /** "#RRGGBB"; empty: Twitch's default. */
    color: z.string().trim().regex(/^(#[0-9a-fA-F]{6})?$/, "Use a color like #9146FF.").default(""),
    /** 0 = no limit. */
    maxPerStream: z.number().int().min(0).max(REWARD_LIMITS.maxCount).default(0),
    maxPerUser: z.number().int().min(0).max(REWARD_LIMITS.maxCount).default(0),
    cooldownSeconds: z.number().int().min(0).max(REWARD_LIMITS.maxCooldown).default(0),
    skipQueue: z.boolean().default(false),
  }),
  fields: [
    { key: "title", label: "Title", input: "template", help: `Twitch keeps the first ${REWARD_LIMITS.title} characters.` },
    { key: "cost", label: "Cost (points)", input: "number", min: 1, max: REWARD_LIMITS.maxCost },
    { key: "prompt", label: "Description", input: "template", advanced: true, help: `Twitch keeps the first ${REWARD_LIMITS.prompt} characters.` },
    { key: "needsText", label: "Viewer must type something", input: "boolean", advanced: true },
    { key: "color", label: "Color", input: "text", placeholder: "#9146FF", advanced: true },
    { key: "maxPerStream", label: "Max redemptions per stream (0 = no limit)", input: "number", min: 0, max: REWARD_LIMITS.maxCount, advanced: true },
    { key: "maxPerUser", label: "Max per viewer per stream (0 = no limit)", input: "number", min: 0, max: REWARD_LIMITS.maxCount, advanced: true },
    { key: "cooldownSeconds", label: "Cooldown after each redemption", input: "duration_seconds", min: 0, max: REWARD_LIMITS.maxCooldown, advanced: true },
    {
      key: "skipQueue",
      label: "Skip the requests queue",
      input: "boolean",
      advanced: true,
      help: "Redemptions count as done straight away, so Complete or refund can't act on them.",
    },
  ],
  initialConfig: { cost: 1000, needsText: false, maxPerStream: 0, maxPerUser: 0, cooldownSeconds: 0, skipQueue: false },
  outputs: [{ key: "rewardId", label: "Reward id", type: "string", hidden: true }],
  requires: { scopes: ["channel:manage:redemptions"] },
  summary: (c) => `Create reward: ${c.title}`,
});

export const twitchRewardDelete = defineAction({
  type: "twitch.reward_delete",
  kind: "action",
  skippedInTest: "Rewards aren't deleted in a test run.",
  provider: "twitch",
  category: "Rewards",
  label: "Delete a reward",
  icon: "circle-minus",
  help: "Delete the StreamWizard reward with this title, like the bonus reward made when you went live. Rewards you made on Twitch are never touched.",
  config: z.object({ title: z.string().trim().min(1).max(200) }),
  fields: [{ key: "title", label: "Reward title", input: "template", help: "Exactly as the reward is called." }],
  requires: { scopes: ["channel:manage:redemptions"] },
  summary: (c) => `Delete reward: ${c.title}`,
});

export const TWITCH_REWARD_STEPS: readonly StepDef[] = [twitchRewardState, twitchRewardUpdate, twitchRedemptionStatus, twitchRewardCreate, twitchRewardDelete];
