import { z } from "zod";
import { ConditionSchema } from "../conditions/evaluate";
import { defineTrigger, type StepDef } from "./types";

/**
 * Your own stream starting and ending. These arrive through rest-api's
 * EventSub webhook (stream.online / stream.offline), not the bot, so they
 * reach workflows from there (@repo/workflow-intake).
 */

const SAMPLE_HEAD = { provider: "twitch" as const, id: "sample", broadcasterId: "12345", occurredAt: "2026-12-17T20:00:00.000Z" };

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

export const TWITCH_STREAM_STEPS: readonly StepDef[] = [twitchStreamOnline, twitchStreamOffline];
