import { z } from "zod";
import { STREAM_LANGUAGES } from "./twitch-channel";
import { defineAction, type StepDef } from "./types";

/**
 * Steps that read something from Twitch for later steps and checks, and
 * change nothing. Most use base scopes; the charity one has its own set.
 */

export const twitchRandomChatter = defineAction({
  type: "twitch.random_chatter",
  kind: "action",
  provider: "twitch",
  category: "Look up",
  label: "Pick a random chatter",
  icon: "dices",
  help: "Pick someone at random from the people in your chat now, like for a giveaway. Never you or the StreamWizard bot. Twitch's chatter list can be a few minutes behind.",
  config: z.object({ skipStarter: z.boolean().default(false) }),
  fields: [{ key: "skipStarter", label: "Leave out the person who started this workflow", input: "boolean", advanced: true }],
  outputs: [
    { key: "name", label: "Their name", type: "string" },
    { key: "chatters", label: "People in chat", type: "number" },
    { key: "id", label: "Their Twitch id", type: "string", person: "Random chatter", hidden: true },
  ],
  requires: { scopes: ["moderator:read:chatters"] },
  summary: () => "Pick a random chatter",
});

export const twitchStreamNow = defineAction({
  type: "twitch.stream_now",
  kind: "action",
  provider: "twitch",
  category: "Look up",
  label: "Look up my stream",
  icon: "activity",
  help: "Get whether you're live, how many people watch, how long you've been live, and your title and category, which you have offline too.",
  config: z.object({}),
  fields: [],
  outputs: [
    { key: "live", label: "I'm live", type: "boolean" },
    { key: "viewers", label: "Viewers", type: "number" },
    { key: "uptime", label: "Live for", type: "string" },
    { key: "uptimeMinutes", label: "Live for (minutes)", type: "number" },
    { key: "title", label: "Title", type: "string" },
    { key: "category", label: "Category", type: "string" },
    { key: "tags", label: "Tags", type: "string" },
    { key: "language", label: "Language", type: "string", options: STREAM_LANGUAGES.filter((language) => language.value !== "keep") },
  ],
  summary: () => "Look up my stream",
});

export const twitchHypeTrainNow = defineAction({
  type: "twitch.hype_train_now",
  kind: "action",
  provider: "twitch",
  category: "Look up",
  label: "Look up the hype train",
  icon: "train-front",
  help: "Get whether a hype train is running, its level and how far it is to the next level, and your record.",
  config: z.object({}),
  fields: [],
  outputs: [
    { key: "active", label: "A hype train is running", type: "boolean" },
    { key: "level", label: "Level", type: "number" },
    { key: "percent", label: "Progress to the next level (%)", type: "number" },
    { key: "total", label: "Points so far", type: "number" },
    { key: "recordLevel", label: "Record level", type: "number" },
    { key: "secondsLeft", label: "Seconds left", type: "number" },
  ],
  requires: { scopes: ["channel:read:hype_train"] },
  summary: () => "Look up the hype train",
});

export const GOAL_TYPES = [
  { value: "follower", label: "Follower goal" },
  { value: "subscription", label: "Sub goal (points)" },
  { value: "subscription_count", label: "Sub goal (subs)" },
  { value: "new_subscription", label: "New sub goal (points)" },
  { value: "new_subscription_count", label: "New sub goal (subs)" },
  { value: "new_bit", label: "Bits goal" },
  { value: "new_cheerer", label: "Cheerer goal" },
] as const;
type GoalType = (typeof GOAL_TYPES)[number]["value"];

export const twitchGoalNow = defineAction({
  type: "twitch.goal_now",
  kind: "action",
  provider: "twitch",
  category: "Look up",
  label: "Look up a goal",
  icon: "target",
  help: "Get how far your Twitch goal of this kind is. Goals are set up on Twitch.",
  config: z.object({ goal: z.enum(GOAL_TYPES.map((g) => g.value) as [GoalType, ...GoalType[]]).default("follower") }),
  fields: [{ key: "goal", label: "Goal", input: "select", options: GOAL_TYPES }],
  initialConfig: { goal: "follower" },
  outputs: [
    { key: "active", label: "The goal is running", type: "boolean" },
    { key: "current", label: "Now at", type: "number" },
    { key: "target", label: "Target", type: "number" },
    { key: "percent", label: "Done (%)", type: "number" },
    { key: "description", label: "Goal text", type: "string" },
  ],
  requires: { scopes: ["channel:read:goals"] },
  summary: (c) => `Look up the ${GOAL_TYPES.find((g) => g.value === c.goal)?.label.toLowerCase() ?? "goal"}`,
});

export const BITS_PERIODS = [
  { value: "day", label: "Today" },
  { value: "week", label: "This week" },
  { value: "month", label: "This month" },
  { value: "year", label: "This year" },
  { value: "all", label: "All time" },
] as const;
type BitsPeriod = (typeof BITS_PERIODS)[number]["value"];

export const twitchTopCheerer = defineAction({
  type: "twitch.top_cheerer",
  kind: "action",
  provider: "twitch",
  category: "Look up",
  label: "Look up the top cheerer",
  icon: "medal",
  help: "Get who cheered the most Bits in a period. Twitch's days, weeks and months run on Pacific time.",
  config: z.object({ period: z.enum(BITS_PERIODS.map((p) => p.value) as [BitsPeriod, ...BitsPeriod[]]).default("week") }),
  fields: [{ key: "period", label: "Period", input: "select", options: BITS_PERIODS }],
  initialConfig: { period: "week" },
  outputs: [
    { key: "found", label: "Someone cheered", type: "boolean" },
    { key: "name", label: "Their name", type: "string" },
    { key: "bits", label: "Their Bits", type: "number" },
    { key: "secondName", label: "Second place", type: "string" },
    { key: "secondBits", label: "Second place's Bits", type: "number" },
    { key: "thirdName", label: "Third place", type: "string" },
    { key: "thirdBits", label: "Third place's Bits", type: "number" },
    { key: "id", label: "Their Twitch id", type: "string", person: "Top cheerer", hidden: true },
  ],
  requires: { scopes: ["bits:read"] },
  summary: (c) => `Top cheerer: ${BITS_PERIODS.find((p) => p.value === c.period)?.label.toLowerCase() ?? c.period}`,
});

export const twitchLatestFollower = defineAction({
  type: "twitch.latest_follower",
  kind: "action",
  provider: "twitch",
  category: "Look up",
  label: "Look up my newest follower",
  icon: "user-plus",
  help: "Get who followed you last, and how many followers you have.",
  config: z.object({}),
  fields: [],
  outputs: [
    { key: "found", label: "I have a follower", type: "boolean" },
    { key: "name", label: "Their name", type: "string" },
    { key: "followers", label: "Follower count", type: "number" },
    { key: "minutesAgo", label: "Followed (minutes ago)", type: "number" },
    { key: "id", label: "Their Twitch id", type: "string", person: "Newest follower", hidden: true },
  ],
  requires: { scopes: ["moderator:read:followers"] },
  summary: () => "Look up my newest follower",
});

export const twitchCharityNow = defineAction({
  type: "twitch.charity_now",
  kind: "action",
  provider: "twitch",
  category: "Look up",
  label: "Look up my charity campaign",
  icon: "hand-coins",
  help: "Get the charity you're raising for on Twitch, how much is raised and the target.",
  config: z.object({}),
  fields: [],
  outputs: [
    { key: "active", label: "A campaign is running", type: "boolean" },
    { key: "charity", label: "Charity", type: "string" },
    { key: "raised", label: "Raised", type: "number" },
    { key: "target", label: "Target", type: "number" },
    { key: "currency", label: "Currency", type: "string" },
    { key: "percent", label: "Done (%)", type: "number" },
    { key: "website", label: "Charity website", type: "string" },
  ],
  requires: { scopes: ["channel:read:charity"] },
  summary: () => "Look up my charity campaign",
});

export const TWITCH_LOOKUP_STEPS: readonly StepDef[] = [
  twitchRandomChatter,
  twitchStreamNow,
  twitchHypeTrainNow,
  twitchGoalNow,
  twitchTopCheerer,
  twitchLatestFollower,
  twitchCharityNow,
];
