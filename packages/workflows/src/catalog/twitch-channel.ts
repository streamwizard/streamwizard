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
  askBeforeTest: true,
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
  askBeforeTest: true,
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
  askBeforeTest: true,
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

/** Labels a channel sets itself (Modify Channel Information); MatureGame comes from the category. */
export const CONTENT_LABELS = [
  { id: "DebatedSocialIssuesAndPolitics", label: "Politics and sensitive social issues" },
  { id: "DrugsIntoxication", label: "Drugs, intoxication or excessive tobacco use" },
  { id: "Gambling", label: "Gambling" },
  { id: "ProfanityVulgarity", label: "Significant profanity or vulgarity" },
  { id: "SexualThemes", label: "Sexual themes" },
  { id: "ViolentGraphic", label: "Violent and graphic depictions" },
] as const;
const KEEP_ON_OFF = [
  { value: "keep", label: "Keep as is" },
  { value: "on", label: "On" },
  { value: "off", label: "Off" },
] as const;
const keepOnOff = z.enum(["keep", "on", "off"]).default("keep");
/** Stream languages Twitch offers (ISO 639-1, or other). */
export const STREAM_LANGUAGES = [
  { value: "keep", label: "Keep as is" },
  { value: "en", label: "English" },
  { value: "ar", label: "Arabic" },
  { value: "bg", label: "Bulgarian" },
  { value: "ca", label: "Catalan" },
  { value: "cs", label: "Czech" },
  { value: "da", label: "Danish" },
  { value: "de", label: "German" },
  { value: "el", label: "Greek" },
  { value: "es", label: "Spanish" },
  { value: "fi", label: "Finnish" },
  { value: "fr", label: "French" },
  { value: "hi", label: "Hindi" },
  { value: "hu", label: "Hungarian" },
  { value: "id", label: "Indonesian" },
  { value: "it", label: "Italian" },
  { value: "ja", label: "Japanese" },
  { value: "ko", label: "Korean" },
  { value: "ms", label: "Malay" },
  { value: "nl", label: "Dutch" },
  { value: "no", label: "Norwegian" },
  { value: "pl", label: "Polish" },
  { value: "pt", label: "Portuguese" },
  { value: "ro", label: "Romanian" },
  { value: "ru", label: "Russian" },
  { value: "sk", label: "Slovak" },
  { value: "sv", label: "Swedish" },
  { value: "th", label: "Thai" },
  { value: "tl", label: "Tagalog" },
  { value: "tr", label: "Turkish" },
  { value: "uk", label: "Ukrainian" },
  { value: "vi", label: "Vietnamese" },
  { value: "zh", label: "Chinese" },
  { value: "other", label: "Other" },
] as const;
type StreamLanguage = (typeof STREAM_LANGUAGES)[number]["value"];
/** Partner-only stream delay, in seconds. */
export const MAX_STREAM_DELAY = 900;

/** Twitch's tag rules: 10 tags, 25 characters each, letters and numbers only. */
export const TAG_LIMITS = { count: 10, length: 25 } as const;

const channelInfoConfig = z.object({
  title: z.string().trim().max(400).default(""),
  category: z.string().trim().max(200).default(""),
  /** Comma-separated; empty keeps the tags. Replaces every tag. */
  tags: z.string().trim().max(400).default(""),
  clearTags: z.boolean().default(false),
  language: z.enum(STREAM_LANGUAGES.map((l) => l.value) as [StreamLanguage, ...StreamLanguage[]]).default("keep"),
  /** Seconds of stream delay (Partner only); empty keeps it. */
  delay: z.number().int().min(0).max(MAX_STREAM_DELAY).optional(),
  branded: keepOnOff,
  ...Object.fromEntries(CONTENT_LABELS.map((l) => [`label${l.id}`, keepOnOff])),
});

export const twitchChannelInfo = defineAction({
  type: "twitch.channel_info",
  kind: "action",
  askBeforeTest: true,
  provider: "twitch",
  category: "Stream",
  label: "Change stream info",
  icon: "pencil",
  help: "Set your stream title, category, tags, language, branded content or content labels. Anything left empty or on Keep stays as it is.",
  config: channelInfoConfig.refine(
    (c) =>
      c.title !== "" ||
      c.category !== "" ||
      c.tags !== "" ||
      c.clearTags ||
      c.language !== "keep" ||
      c.delay !== undefined ||
      c.branded !== "keep" ||
      CONTENT_LABELS.some((l) => (c as Record<string, unknown>)[`label${l.id}`] !== "keep"),
    { message: "Change at least one thing." },
  ),
  fields: [
    { key: "title", label: "Title", input: "template", help: "Twitch keeps the first 140 characters." },
    { key: "category", label: "Category", input: "template", twitchLookup: "category", placeholder: "Just Chatting", help: "The Twitch category by name, like Just Chatting or Minecraft." },
    {
      key: "tags",
      label: "Tags",
      input: "template",
      placeholder: "English, Chill, Speedrun",
      advanced: true,
      help: `Comma-separated; replaces all your tags. Up to ${TAG_LIMITS.count}, ${TAG_LIMITS.length} characters each, letters and numbers only.`,
    },
    { key: "clearTags", label: "Remove all tags", input: "boolean", advanced: true, help: "Takes every tag off. Tags typed above are ignored." },
    { key: "language", label: "Language", input: "select", options: STREAM_LANGUAGES, advanced: true },
    { key: "delay", label: "Stream delay (seconds)", input: "number", min: 0, max: MAX_STREAM_DELAY, advanced: true, help: "Partners only. Empty keeps it." },
    { key: "branded", label: "Branded content", input: "select", options: KEEP_ON_OFF, advanced: true },
    ...CONTENT_LABELS.map((l) => ({ key: `label${l.id}`, label: `Label: ${l.label}`, input: "select" as const, options: KEEP_ON_OFF, advanced: true })),
  ],
  outputs: [
    { key: "title", label: "New title", type: "string" },
    { key: "category", label: "New category", type: "string" },
  ],
  requires: { scopes: ["channel:manage:broadcast"] },
  summary: (c) => (c.title && c.category ? "Change title and category" : c.title ? "Change the title" : c.category ? `Category: ${c.category}` : "Change stream info"),
});

export const twitchEndPoll = defineAction({
  type: "twitch.end_poll",
  kind: "action",
  askBeforeTest: true,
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
  askBeforeTest: true,
  provider: "twitch",
  category: "Polls and predictions",
  label: "Lock, pick a winner or cancel a prediction",
  icon: "trophy",
  help: "Act on the prediction that's open now: stop new predictions, pay out a winning outcome, or cancel it and give the points back.",
  config: z
    .object({
      action: z.enum(["lock", "resolve", "cancel"]).default("lock"),
      /** For "resolve": the winning outcome's name, or its number (1, 2, ...). Takes values. */
      winner: z.string().trim().max(200).default(""),
    })
    .refine((c) => c.action !== "resolve" || c.winner !== "", { message: "Fill in the winner: the outcome's name or its number." }),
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
    { key: "winner", label: "Winner", input: "template", placeholder: "Yes, or 1", help: "The outcome's name or its number.", showWhen: { key: "action", in: ["resolve"] } },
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
