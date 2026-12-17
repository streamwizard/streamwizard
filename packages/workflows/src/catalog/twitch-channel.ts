import { z } from "zod";
import { defineAction, type StepDef } from "./types";

/**
 * Twitch actions that change the channel itself: polls, predictions,
 * timeouts, title and category. Each its own step on its own Helix endpoint,
 * each behind its own on-demand scope set (workflow_polls, ...), except title
 * and category, which base already holds.
 */

/** Twitch's limits for polls and predictions (Create Poll, Create Prediction). */
export const POLL_LIMITS = { title: 60, choice: 25, minChoices: 2, maxChoices: 5, minSeconds: 15, maxSeconds: 1800 } as const;
export const PREDICTION_LIMITS = { title: 45, choice: 25, minChoices: 2, maxChoices: 10, minSeconds: 30, maxSeconds: 1800 } as const;
/** Longest timeout Twitch allows: two weeks. */
export const MAX_TIMEOUT_SECONDS = 1_209_600;

const choiceList = (limits: { choice: number; minChoices: number; maxChoices: number }) =>
  z.array(z.string().trim().min(1).max(limits.choice)).min(limits.minChoices).max(limits.maxChoices);

export const twitchPoll = defineAction({
  type: "twitch.poll",
  kind: "action",
  provider: "twitch",
  category: "Polls and predictions",
  label: "Start a poll",
  icon: "chart-bar",
  help: "Start a Twitch poll in your channel. Needs Twitch Affiliate or Partner, and one poll at a time.",
  config: z.object({
    title: z.string().trim().min(1).max(200),
    choices: choiceList(POLL_LIMITS),
    seconds: z.number().int().min(POLL_LIMITS.minSeconds).max(POLL_LIMITS.maxSeconds).default(60),
  }),
  fields: [
    { key: "title", label: "Question", input: "template", help: `Twitch keeps the first ${POLL_LIMITS.title} characters.` },
    { key: "choices", label: "Choices", input: "choices", min: POLL_LIMITS.minChoices, max: POLL_LIMITS.maxChoices },
    { key: "seconds", label: "How long", input: "duration_seconds", min: POLL_LIMITS.minSeconds, max: POLL_LIMITS.maxSeconds },
  ],
  initialConfig: { choices: ["Yes", "No"], seconds: 60 },
  outputs: [{ key: "pollId", label: "Poll id", type: "string" }],
  requires: { scopes: ["channel:manage:polls"] },
  summary: (c) => `Poll: ${c.title}`,
});

export const twitchPrediction = defineAction({
  type: "twitch.prediction",
  kind: "action",
  provider: "twitch",
  category: "Polls and predictions",
  label: "Start a prediction",
  icon: "trophy",
  help: "Start a Twitch prediction with channel points. Needs Twitch Affiliate or Partner, and one prediction at a time. You pick the winner on Twitch.",
  config: z.object({
    title: z.string().trim().min(1).max(200),
    outcomes: choiceList(PREDICTION_LIMITS),
    seconds: z.number().int().min(PREDICTION_LIMITS.minSeconds).max(PREDICTION_LIMITS.maxSeconds).default(120),
  }),
  fields: [
    { key: "title", label: "Question", input: "template", help: `Twitch keeps the first ${PREDICTION_LIMITS.title} characters.` },
    { key: "outcomes", label: "Outcomes", input: "choices", min: PREDICTION_LIMITS.minChoices, max: PREDICTION_LIMITS.maxChoices },
    { key: "seconds", label: "Time to predict", input: "duration_seconds", min: PREDICTION_LIMITS.minSeconds, max: PREDICTION_LIMITS.maxSeconds },
  ],
  initialConfig: { outcomes: ["Yes", "No"], seconds: 120 },
  outputs: [{ key: "predictionId", label: "Prediction id", type: "string" }],
  requires: { scopes: ["channel:manage:predictions"] },
  summary: (c) => `Prediction: ${c.title}`,
});

export const twitchTimeout = defineAction({
  type: "twitch.timeout",
  kind: "action",
  provider: "twitch",
  category: "Moderation",
  label: "Time out a viewer",
  icon: "ban",
  help: "Time someone out of your chat for a while. Never a permanent ban, and never you.",
  config: z.object({
    /** Template that resolves to a Twitch user id, e.g. the chatter's id. */
    userId: z.string().trim().min(1).max(200),
    seconds: z.number().int().min(1).max(MAX_TIMEOUT_SECONDS).default(600),
    reason: z.string().trim().max(500).default(""),
  }),
  fields: [
    { key: "userId", label: "Who", input: "user" },
    { key: "seconds", label: "How long", input: "duration_seconds", min: 1, max: MAX_TIMEOUT_SECONDS },
    { key: "reason", label: "Reason", input: "template", advanced: true, help: "Shown to mods in Twitch's mod view." },
  ],
  initialConfig: { seconds: 600 },
  requires: { scopes: ["moderator:manage:banned_users"] },
  summary: () => "Time out a viewer",
});

export const twitchChannelInfo = defineAction({
  type: "twitch.channel_info",
  kind: "action",
  provider: "twitch",
  category: "Stream",
  label: "Change title or category",
  icon: "pencil",
  help: "Set your stream title, your category, or both. Leave one empty to keep it.",
  config: z
    .object({
      title: z.string().trim().max(400).default(""),
      category: z.string().trim().max(200).default(""),
    })
    .refine((c) => c.title !== "" || c.category !== "", { message: "Set a title, a category or both." }),
  fields: [
    { key: "title", label: "Title", input: "template", help: "Twitch keeps the first 140 characters." },
    { key: "category", label: "Category", input: "template", placeholder: "Just Chatting", help: "The Twitch category by name, like Just Chatting or Minecraft." },
  ],
  requires: { scopes: ["channel:manage:broadcast"] },
  summary: (c) => (c.title && c.category ? "Change title and category" : c.title ? "Change the title" : `Category: ${c.category}`),
});

export const twitchEndPoll = defineAction({
  type: "twitch.end_poll",
  kind: "action",
  provider: "twitch",
  category: "Polls and predictions",
  label: "End the poll",
  icon: "chart-no-axes-column",
  help: "End the poll that's running now, showing the results or hiding it.",
  config: z.object({ show: z.enum(["results", "hide"]).default("results") }),
  fields: [
    {
      key: "show",
      label: "When it ends",
      input: "select",
      options: [
        { value: "results", label: "Show the results" },
        { value: "hide", label: "Hide it" },
      ],
    },
  ],
  initialConfig: { show: "results" },
  requires: { scopes: ["channel:manage:polls"] },
  summary: () => "End the poll",
});

export const twitchEndPrediction = defineAction({
  type: "twitch.end_prediction",
  kind: "action",
  provider: "twitch",
  category: "Polls and predictions",
  label: "Lock, pick a winner or cancel a prediction",
  icon: "trophy",
  help: "Act on the prediction that's open now: stop new predictions, pay out a winning outcome, or cancel it and give the points back.",
  config: z.object({
    action: z.enum(["lock", "resolve", "cancel"]).default("lock"),
    /** For "resolve": the winning outcome's name, or its number (1, 2, ...). Takes values. */
    winner: z.string().trim().max(200).default(""),
  }),
  fields: [
    {
      key: "action",
      label: "Do",
      input: "select",
      options: [
        { value: "lock", label: "Lock it (no new predictions)" },
        { value: "resolve", label: "Pick the winner and pay out" },
        { value: "cancel", label: "Cancel it and refund" },
      ],
    },
    { key: "winner", label: "Winner", input: "template", placeholder: "Yes, or 1", help: "For picking the winner: the outcome's name or its number." },
  ],
  initialConfig: { action: "lock" },
  requires: { scopes: ["channel:manage:predictions"] },
  summary: (c) => (c.action === "lock" ? "Lock the prediction" : c.action === "cancel" ? "Cancel the prediction" : `Prediction winner: ${c.winner}`),
});

export const TWITCH_CHANNEL_STEPS: readonly StepDef[] = [
  twitchPoll,
  twitchEndPoll,
  twitchPrediction,
  twitchEndPrediction,
  twitchTimeout,
  twitchChannelInfo,
];
