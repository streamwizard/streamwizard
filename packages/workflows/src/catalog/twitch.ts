import { z } from "zod";
import { AudienceSchema, CooldownSchema } from "../audience/schema";
import { ConditionSchema } from "../conditions/evaluate";
import { defineAction, defineTrigger, type OutputDef, type StepDef } from "./types";

/**
 * Twitch triggers and actions. Every Twitch feature is its own action on its
 * own Helix endpoint, never a `/command` typed into chat.
 */

const SAMPLE_HEAD = {
  provider: "twitch" as const,
  id: "sample",
  broadcasterId: "12345",
  occurredAt: "2026-12-17T20:00:00.000Z",
};
const SAMPLE_USER = { id: "67890", login: "sampleviewer", name: "SampleViewer" };

/** Every trigger can narrow itself further with the same condition tree as "Only if". */
const filter = ConditionSchema.optional();

const TIER_OPTIONS = [
  { value: "1", label: "Tier 1" },
  { value: "2", label: "Tier 2" },
  { value: "3", label: "Tier 3" },
] as const;

function userOutputs(prefix: string, label: string): OutputDef[] {
  return [
    { key: `${prefix}.name`, label: `${label}'s name`, type: "string" },
    { key: `${prefix}.login`, label: `${label}'s username`, type: "string", hidden: true },
    { key: `${prefix}.id`, label: `${label}'s Twitch id`, type: "string", person: label, hidden: true },
  ];
}

export const twitchRaid = defineTrigger({
  type: "twitch.raid",
  kind: "trigger",
  provider: "twitch",
  event: "stream.raid",
  label: "Someone raids me",
  icon: "swords",
  help: "Runs when another channel raids yours.",
  config: z.object({ filter }),
  fields: [],
  outputs: [...userOutputs("from", "Raider"), { key: "viewers", label: "Viewer count", type: "number" }],
  sample: { ...SAMPLE_HEAD, type: "stream.raid", data: { from: SAMPLE_USER, viewers: 42 } },
  summary: () => "When someone raids me",
});

export const twitchFollow = defineTrigger({
  type: "twitch.follow",
  kind: "trigger",
  provider: "twitch",
  event: "stream.follow",
  label: "Someone follows me",
  icon: "heart",
  help: "Runs when someone follows your channel.",
  config: z.object({ filter }),
  fields: [],
  outputs: userOutputs("user", "Follower"),
  sample: { ...SAMPLE_HEAD, type: "stream.follow", data: { user: SAMPLE_USER } },
  summary: () => "When someone follows me",
});

export const twitchSubscribe = defineTrigger({
  type: "twitch.subscribe",
  kind: "trigger",
  provider: "twitch",
  event: "stream.subscribe",
  label: "Someone subscribes",
  icon: "star",
  help: "Runs on a new sub or a resub. Gifted subs count too when you switch that on.",
  config: z.object({
    /** Also run for each sub someone receives as a gift (a gift of 5 runs it 5 times). */
    includeGifted: z.boolean().default(false),
    filter,
  }),
  fields: [
    {
      key: "includeGifted",
      label: "Also for gifted subs",
      input: "boolean",
      help: "Runs once per gifted sub. Use \"Someone gifts subs\" to run once per gift.",
      advanced: true,
    },
  ],
  outputs: [
    ...userOutputs("user", "Subscriber"),
    { key: "tier", label: "Tier", type: "string", options: TIER_OPTIONS },
    { key: "months", label: "Months subscribed", type: "number" },
    { key: "message", label: "Resub message", type: "string" },
    { key: "isGift", label: "Was gifted", type: "boolean" },
    { key: "isResub", label: "Is a resub", type: "boolean" },
  ],
  sample: {
    ...SAMPLE_HEAD,
    type: "stream.subscribe",
    data: { user: SAMPLE_USER, tier: "1", isGift: false, isResub: true, months: 6, message: "Half a year!" },
  },
  summary: () => "When someone subscribes",
});

export const twitchGiftSub = defineTrigger({
  type: "twitch.gift_sub",
  kind: "trigger",
  provider: "twitch",
  event: "stream.gift_sub",
  label: "Someone gifts subs",
  icon: "gift",
  help: "Runs once per gift, however many subs it holds.",
  config: z.object({ filter }),
  fields: [],
  outputs: [
    ...userOutputs("gifter", "Gifter"),
    { key: "count", label: "Number of subs", type: "number" },
    { key: "tier", label: "Tier", type: "string", options: TIER_OPTIONS },
    { key: "cumulativeTotal", label: "Total subs gifted", type: "number" },
  ],
  sample: {
    ...SAMPLE_HEAD,
    type: "stream.gift_sub",
    data: { gifter: SAMPLE_USER, tier: "1", count: 5, cumulativeTotal: 25 },
  },
  summary: () => "When someone gifts subs",
});

export const twitchCheer = defineTrigger({
  type: "twitch.cheer",
  kind: "trigger",
  provider: "twitch",
  event: "stream.cheer",
  label: "Someone cheers bits",
  icon: "gem",
  help: "Runs when someone cheers bits in your chat.",
  config: z.object({ filter }),
  fields: [],
  outputs: [
    ...userOutputs("user", "Cheerer"),
    { key: "bits", label: "Bits", type: "number" },
    { key: "message", label: "Cheer message", type: "string" },
  ],
  sample: { ...SAMPLE_HEAD, type: "stream.cheer", data: { user: SAMPLE_USER, bits: 500, message: "Cheer500 gg" } },
  summary: () => "When someone cheers bits",
});

export const twitchRedemption = defineTrigger({
  type: "twitch.redemption",
  kind: "trigger",
  provider: "twitch",
  event: "stream.redemption",
  label: "Someone redeems a reward",
  icon: "sparkles",
  help: "Runs when someone redeems one of your channel point rewards.",
  config: z.object({ rewardId: z.string().min(1).max(100).optional(), filter }),
  fields: [{ key: "rewardId", label: "Which reward", input: "reward", help: "Leave empty for any reward." }],
  outputs: [
    ...userOutputs("user", "Viewer"),
    { key: "reward.title", label: "Reward name", type: "string" },
    { key: "reward.cost", label: "Reward cost", type: "number" },
    { key: "input", label: "Viewer's text", type: "string" },
  ],
  sample: {
    ...SAMPLE_HEAD,
    type: "stream.redemption",
    data: {
      user: SAMPLE_USER,
      redemptionId: "sample-redemption",
      reward: { id: "sample-reward", title: "Hydrate!", cost: 500 },
      input: "",
    },
  },
  summary: (c) => (c.rewardId ? "When someone redeems this reward" : "When someone redeems any reward"),
});

export const twitchChatMessage = defineTrigger({
  type: "twitch.chat_message",
  kind: "trigger",
  provider: "twitch",
  event: "stream.chat_message",
  label: "Chat command or message",
  icon: "message-square",
  help: "Runs on a chat command like !hype, or on any chat message.",
  config: z.object({
    /** "!hype": the message's first word must match (any case). Empty = every message. */
    command: z
      .string()
      .regex(/^![A-Za-z0-9_]{1,30}$/)
      .optional(),
    who: AudienceSchema.default(AudienceSchema.parse({})),
    cooldown: CooldownSchema.default(CooldownSchema.parse({})),
    filter,
  }),
  fields: [
    { key: "command", label: "Command", input: "text", placeholder: "!hype", help: "Leave empty to run on every chat message." },
    { key: "who", label: "Who can use this?", input: "audience" },
    { key: "cooldown", label: "Cooldown", input: "cooldown", advanced: true },
  ],
  outputs: [
    ...userOutputs("user", "Chatter"),
    { key: "command", label: "Command", type: "string" },
    { key: "args", label: "Text after the command", type: "string" },
    { key: "text", label: "Message text", type: "string" },
  ],
  sample: {
    ...SAMPLE_HEAD,
    type: "stream.chat_message",
    data: {
      user: SAMPLE_USER,
      messageId: "sample-message",
      text: "!hype",
      command: "!hype",
      args: "",
      badges: [],
      isReply: false,
      sourceBroadcasterId: null,
    },
  },
  summary: (c) => (c.command ? `When someone types ${c.command}` : "When someone chats"),
  whenText: (c) => c.command,
});

/** Chat text field: a template, capped at Twitch's 500 characters. */
const chatText = z.string().trim().min(1).max(500);

export const twitchSendChat = defineAction({
  type: "twitch.send_chat",
  kind: "action",
  provider: "twitch",
  label: "Send chat message",
  icon: "message-circle",
  help: "Post a message in your chat.",
  config: z.object({
    message: chatText,
    /** "bot" = the StreamWizard bot; "broadcaster" = your own account (needs user:write:chat). */
    sendAs: z.enum(["bot", "broadcaster"]).default("bot"),
  }),
  fields: [
    { key: "message", label: "Message", input: "template", testTagged: true },
    {
      key: "sendAs",
      label: "Send as",
      input: "select",
      advanced: true,
      options: [
        { value: "bot", label: "StreamWizard bot" },
        { value: "broadcaster", label: "My own account" },
      ],
    },
  ],
  outputs: [{ key: "messageId", label: "Sent message id", type: "string" }],
  requires: { scopes: ["user:write:chat"] },
  summary: (c) => `Send chat message: ${c.message}`,
});

export const twitchAnnouncement = defineAction({
  type: "twitch.announcement",
  kind: "action",
  provider: "twitch",
  label: "Send announcement",
  icon: "megaphone",
  help: "Post a highlighted announcement in your chat.",
  config: z.object({ message: chatText }),
  fields: [{ key: "message", label: "Announcement", input: "template", testTagged: true }],
  requires: { scopes: ["moderator:manage:announcements"] },
  summary: (c) => `Announce: ${c.message}`,
});

export const twitchShoutout = defineAction({
  type: "twitch.shoutout",
  kind: "action",
  provider: "twitch",
  label: "Give a shoutout",
  icon: "hand-heart",
  help: "Twitch's own shoutout. Twitch allows one every 2 minutes, and the same channel once an hour; we wait for the next free slot.",
  config: z.object({
    /** Template that resolves to a Twitch user id, e.g. the raider's id. */
    userId: z.string().trim().min(1).max(200),
  }),
  fields: [{ key: "userId", label: "Who", input: "user" }],
  requires: { scopes: ["moderator:manage:shoutouts"] },
  summary: () => "Give a shoutout",
});

export const twitchMarker = defineAction({
  type: "twitch.marker",
  kind: "action",
  provider: "twitch",
  label: "Add stream marker",
  icon: "bookmark",
  help: "Mark this moment in your VOD so you can find it later. Only works while you're live.",
  config: z.object({ description: z.string().trim().max(140).default("") }),
  fields: [{ key: "description", label: "Description", input: "template", advanced: true, testTagged: true }],
  requires: { scopes: ["channel:manage:broadcast"] },
  summary: () => "Add a stream marker",
});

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

export const TWITCH_STEPS: readonly StepDef[] = [
  twitchRaid,
  twitchFollow,
  twitchSubscribe,
  twitchGiftSub,
  twitchCheer,
  twitchRedemption,
  twitchChatMessage,
  twitchSendChat,
  twitchAnnouncement,
  twitchShoutout,
  twitchMarker,
  twitchPoll,
  twitchPrediction,
  twitchTimeout,
  twitchChannelInfo,
];
