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
  category: "Stream",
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
  category: "Stream",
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
  category: "Stream",
  label: "Cancel the raid",
  icon: "plane-landing",
  help: "Stop a raid that's counting down.",
  config: z.object({}),
  fields: [],
  requires: { scopes: ["channel:manage:raids"] },
  summary: () => "Cancel the raid",
});

/** Ad lengths Twitch takes, in seconds; stored as text because the panel's dropdown picks text. */
export const AD_LENGTHS = ["30", "60", "90", "120", "150", "180"] as const;

export const twitchRunAd = defineAction({
  type: "twitch.run_ad",
  kind: "action",
  provider: "twitch",
  category: "Ads",
  label: "Run an ad",
  icon: "tv",
  help: "Start an ad break now. Only while you're live, and Twitch needs a few minutes between ad breaks.",
  config: z.object({ seconds: z.enum(AD_LENGTHS).default("60") }),
  fields: [
    {
      key: "seconds",
      label: "Length",
      input: "select",
      options: AD_LENGTHS.map((n) => ({ value: n, label: Number(n) < 60 ? `${n} seconds` : `${Number(n) / 60} minute${n === "60" ? "" : "s"}` })),
    },
  ],
  initialConfig: { seconds: "60" },
  outputs: [{ key: "nextAdInSeconds", label: "Seconds until the next ad may run", type: "number" }],
  requires: { scopes: ["channel:edit:commercial"] },
  summary: (c) => `Run a ${c.seconds} s ad`,
});

export const twitchSnoozeAd = defineAction({
  type: "twitch.snooze_ad",
  kind: "action",
  provider: "twitch",
  category: "Ads",
  label: "Snooze the next ad",
  icon: "alarm-clock-off",
  help: "Push your next scheduled ad back 5 minutes, if you have a snooze left.",
  config: z.object({}),
  fields: [],
  requires: { scopes: ["channel:manage:ads"] },
  summary: () => "Snooze the next ad",
});

export const TWITCH_LIVE_STEPS: readonly StepDef[] = [twitchCreateClip, twitchStartRaid, twitchCancelRaid, twitchRunAd, twitchSnoozeAd];
