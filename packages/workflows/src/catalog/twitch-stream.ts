import { z } from "zod";
import { ConditionSchema } from "../conditions/evaluate";
import { SAMPLE_HEAD } from "./twitch";
import { defineTrigger, type StepDef } from "./types";

/**
 * Your own stream starting and ending. These arrive through rest-api's
 * EventSub webhook (stream.online / stream.offline), not the bot, so they
 * reach workflows from there (@repo/workflow-intake).
 */

export const twitchStreamOnline = defineTrigger({
  type: "twitch.stream_online",
  kind: "trigger",
  provider: "twitch",
  category: "Stream",
  event: "stream.online",
  label: "I go live",
  icon: "radio",
  help: "Runs once when your stream starts, as soon as Twitch lists it.",
  config: z.object({ filter: ConditionSchema.optional() }),
  fields: [],
  outputs: [
    { key: "title", label: "Stream title", type: "string" },
    { key: "category", label: "Category", type: "string" },
    { key: "startedAt", label: "Started at", type: "string", hidden: true },
    { key: "streamId", label: "Stream id", type: "string", hidden: true },
  ],
  sample: {
    ...SAMPLE_HEAD,
    type: "stream.online",
    data: { streamId: "sample-stream", title: "Building a workflow live", category: "Just Chatting", startedAt: "2026-12-17T20:00:00.000Z" },
  },
  summary: () => "When I go live",
});

export const twitchStreamOffline = defineTrigger({
  type: "twitch.stream_offline",
  kind: "trigger",
  provider: "twitch",
  category: "Stream",
  event: "stream.offline",
  label: "I go offline",
  icon: "power",
  help: "Runs once when your stream ends.",
  config: z.object({ filter: ConditionSchema.optional() }),
  fields: [],
  outputs: [],
  sample: { ...SAMPLE_HEAD, type: "stream.offline", data: {} },
  summary: () => "When I go offline",
});

const HYPE_TRAIN_KINDS = [
  { value: "regular", label: "Regular" },
  { value: "golden_kappa", label: "Golden Kappa" },
  { value: "treasure", label: "Treasure" },
] as const;

export const twitchHypeTrainBegin = defineTrigger({
  type: "twitch.hype_train_begin",
  kind: "trigger",
  provider: "twitch",
  category: "Community",
  event: "stream.hype_train_begin",
  label: "A hype train starts",
  icon: "train-front",
  help: "Runs when a hype train starts on your channel.",
  config: z.object({ filter: ConditionSchema.optional() }),
  fields: [],
  outputs: [
    { key: "level", label: "Level", type: "number" },
    { key: "total", label: "Points so far", type: "number" },
    { key: "progress", label: "Points into this level", type: "number" },
    { key: "goal", label: "Points this level needs", type: "number" },
    { key: "kind", label: "Kind of train", type: "string", options: HYPE_TRAIN_KINDS },
    { key: "shared", label: "Shared with other channels", type: "boolean" },
    { key: "recordLevel", label: "My record level", type: "number" },
  ],
  sample: {
    ...SAMPLE_HEAD,
    type: "stream.hype_train_begin",
    data: { level: 1, total: 600, progress: 600, goal: 1800, kind: "regular", shared: false, recordLevel: 4 },
  },
  summary: () => "When a hype train starts",
});

export const twitchHypeTrainEnd = defineTrigger({
  type: "twitch.hype_train_end",
  kind: "trigger",
  provider: "twitch",
  category: "Community",
  event: "stream.hype_train_end",
  label: "A hype train ends",
  icon: "train-front",
  help: "Runs when a hype train on your channel ends, with the level it reached.",
  config: z.object({ filter: ConditionSchema.optional() }),
  fields: [],
  outputs: [
    { key: "level", label: "Level reached", type: "number" },
    { key: "total", label: "Total points", type: "number" },
    { key: "kind", label: "Kind of train", type: "string", options: HYPE_TRAIN_KINDS },
    { key: "shared", label: "Shared with other channels", type: "boolean" },
  ],
  sample: { ...SAMPLE_HEAD, type: "stream.hype_train_end", data: { level: 3, total: 5200, kind: "regular", shared: false } },
  summary: () => "When a hype train ends",
});

export const TWITCH_STREAM_STEPS: readonly StepDef[] = [twitchStreamOnline, twitchStreamOffline, twitchHypeTrainBegin, twitchHypeTrainEnd];
