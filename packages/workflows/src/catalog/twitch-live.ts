import { z } from "zod";
import { defineAction, type StepDef } from "./types";

/**
 * Twitch actions for while you're live: clips and raids. Each its own step
 * on its own Helix endpoint.
 */

export const twitchCreateClip = defineAction({
  type: "twitch.create_clip",
  kind: "action",
  provider: "twitch",
  label: "Create a clip",
  icon: "scissors",
  help: "Clip the last moments of your stream. Only works while you're live. Twitch needs about 15 seconds before a new clip can play, so put a Wait before playing it.",
  config: z.object({
    title: z.string().trim().max(200).default(""),
    seconds: z.number().int().min(5).max(60).default(30),
  }),
  fields: [
    { key: "title", label: "Title", input: "template", help: "Leave empty for Twitch's own title." },
    { key: "seconds", label: "Length", input: "duration_seconds", min: 5, max: 60 },
  ],
  initialConfig: { seconds: 30 },
  outputs: [
    { key: "clipUrl", label: "Clip link", type: "string" },
    { key: "clipId", label: "Clip id", type: "string", hidden: true },
  ],
  requires: { scopes: ["clips:edit"] },
  summary: (c) => (c.title ? `Clip: ${c.title}` : "Create a clip"),
});

export const twitchStartRaid = defineAction({
  type: "twitch.start_raid",
  kind: "action",
  provider: "twitch",
  label: "Start a raid",
  icon: "plane",
  help: "Start a raid to another channel. Twitch shows the countdown; you can still raid now or cancel.",
  config: z.object({
    /** A Twitch user id from the event, or a channel name (typed or from a value). */
    to: z.string().trim().min(1).max(200),
  }),
  fields: [{ key: "to", label: "Raid", input: "template", placeholder: "Channel name", help: "Type a channel name, or pick a person from the event with @." }],
  requires: { scopes: ["channel:manage:raids"] },
  summary: (c) => `Raid ${c.to}`,
});

export const twitchCancelRaid = defineAction({
  type: "twitch.cancel_raid",
  kind: "action",
  provider: "twitch",
  label: "Cancel the raid",
  icon: "plane-landing",
  help: "Stop a raid that's counting down.",
  config: z.object({}),
  fields: [],
  requires: { scopes: ["channel:manage:raids"] },
  summary: () => "Cancel the raid",
});

export const TWITCH_LIVE_STEPS: readonly StepDef[] = [twitchCreateClip, twitchStartRaid, twitchCancelRaid];
