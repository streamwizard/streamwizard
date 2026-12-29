import { z } from "zod";
import { AudienceSchema, CooldownSchema } from "../audience/schema";
import { ConditionSchema } from "../conditions/evaluate";
import { defineAction, defineTrigger, type OutputDef, type StepDef } from "./types";

/**
 * Twitch triggers and actions. Every Twitch feature is its own action on its
 * own Helix endpoint, never a `/command` typed into chat.
 */

export const SAMPLE_HEAD = {
  provider: "twitch" as const,
  id: "sample",
  broadcasterId: "12345",
  occurredAt: "2026-12-17T20:00:00.000Z",
};
export const SAMPLE_USER = { id: "67890", login: "sampleviewer", name: "SampleViewer" };

/** Every trigger can narrow itself further with the same condition tree as "Only if". */
export const filter = ConditionSchema.optional();

const TIER_OPTIONS = [
  { value: "1", label: "Tier 1" },
  { value: "2", label: "Tier 2" },
  { value: "3", label: "Tier 3" },
] as const;

export function userOutputs(prefix: string, label: string): OutputDef[] {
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
  category: "Community",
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
  category: "Community",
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
  category: "Community",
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
  category: "Community",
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
  category: "Community",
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
  category: "Rewards",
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
    { key: "input", label: "Viewer's text", type: "string", typed: true },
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

/** From before commands had their own page (catalog/command). It isn't offered any more, but workflows that have it keep working. */
export const twitchChatMessage = defineTrigger({
  type: "twitch.chat_message",
  kind: "trigger",
  provider: "twitch",
  category: "Chat",
  event: "stream.chat_message",
  label: "Someone sends a chat message",
  icon: "message-square",
  hidden: true,
  help: "Runs on every message in your Twitch chat.",
  config: z.object({
    /** "!hype": the message's first word must match (any case). Empty or not set = every message. */
    command: z
      .string()
      .regex(/^(![A-Za-z0-9_]{1,30})?$/, "A command is ! and a word, like !hype.")
      .optional(),
    who: AudienceSchema.default(AudienceSchema.parse({})),
    cooldown: CooldownSchema.default(CooldownSchema.parse({})),
    filter,
  }),
  fields: [
    { key: "command", label: "Command", input: "text", placeholder: "!hype", help: "Leave empty to run on every chat message.", onlyIfSet: true },
    { key: "who", label: "Whose messages start it?", input: "audience" },
    { key: "cooldown", label: "Cooldown", input: "cooldown", advanced: true },
  ],
  outputs: [
    ...userOutputs("user", "Chatter"),
    { key: "command", label: "Command", type: "string" },
    { key: "args", label: "Text after the command", type: "string", typed: true },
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
  whenText: (c) => c.command || undefined,
});

/** Chat text field: a template, capped at Twitch's 500 characters. */
const chatText = z.string().trim().min(1).max(500);

export const twitchSendChat = defineAction({
  type: "twitch.send_chat",
  kind: "action",
  provider: "twitch",
  category: "Chat",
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

/** Send Chat Announcement's colors. */
export const ANNOUNCEMENT_COLORS = [
  { value: "primary", label: "My channel color" },
  { value: "blue", label: "Blue" },
  { value: "green", label: "Green" },
  { value: "orange", label: "Orange" },
  { value: "purple", label: "Purple" },
] as const;
type AnnouncementColor = (typeof ANNOUNCEMENT_COLORS)[number]["value"];

export const twitchAnnouncement = defineAction({
  type: "twitch.announcement",
  kind: "action",
  provider: "twitch",
  category: "Chat",
  label: "Send announcement",
  icon: "megaphone",
  help: "Post a highlighted announcement in your chat.",
  config: z.object({ message: chatText, color: z.enum(ANNOUNCEMENT_COLORS.map((c) => c.value) as [AnnouncementColor, ...AnnouncementColor[]]).default("primary") }),
  fields: [
    { key: "message", label: "Announcement", input: "template", testTagged: true },
    { key: "color", label: "Color", input: "select", options: ANNOUNCEMENT_COLORS },
  ],
  initialConfig: { color: "primary" },
  requires: { scopes: ["moderator:manage:announcements"] },
  summary: (c) => `Announce: ${c.message}`,
});

export const twitchShoutout = defineAction({
  type: "twitch.shoutout",
  kind: "action",
  skippedInTest: "Shoutouts are skipped in a test run.",
  provider: "twitch",
  category: "Chat",
  label: "Give a shoutout",
  icon: "hand-heart",
  help: "Twitch's own shoutout. Twitch allows one every 2 minutes, and the same channel once an hour. Too soon? We try again for about 6 minutes, then skip it.",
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
  category: "Stream",
  label: "Add stream marker",
  icon: "bookmark",
  help: "Mark this moment in your VOD so you can find it later. Only works while you're live.",
  config: z.object({ description: z.string().trim().max(140).default("") }),
  fields: [{ key: "description", label: "Description", input: "template", advanced: true, testTagged: true }],
  requires: { scopes: ["channel:manage:broadcast"] },
  summary: () => "Add a stream marker",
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
];
