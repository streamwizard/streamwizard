import { z } from "zod";
import { defineAction, type OutputDef, type StepDef } from "./types";

/**
 * Twitch actions for while you're live: clips and raids. Each its own step
 * on its own Helix endpoint.
 */

/** Twitch's clip length (Create Clip and Create Clip From VOD): 5 to 60 seconds. */
const clipSeconds = z.number().int().min(5).max(60).default(30);
const CLIP_LENGTH_FIELD = { key: "seconds", label: "Length", input: "duration_seconds", min: 5, max: 60 } as const;
const CLIP_OUTPUTS = [
  { key: "clipUrl", label: "Clip link", type: "string" },
  { key: "clipId", label: "Clip id", type: "string", hidden: true },
] as const satisfies readonly OutputDef[];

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
    seconds: clipSeconds,
  }),
  fields: [
    { key: "title", label: "Title", input: "template", help: "Leave empty for Twitch's own title." },
    CLIP_LENGTH_FIELD,
  ],
  initialConfig: { seconds: 30 },
  outputs: CLIP_OUTPUTS,
  requires: { scopes: ["clips:edit"] },
  summary: (c) => (c.title ? `Clip: ${c.title}` : "Create a clip"),
});

export const twitchClipFromVod = defineAction({
  type: "twitch.clip_vod",
  kind: "action",
  provider: "twitch",
  category: "Stream",
  label: "Clip from a VOD",
  icon: "film",
  help: "Make a clip from one of your VODs (your latest past broadcast unless you pick one), ending at the time you set. Works live or offline.",
  config: z.object({
    title: z.string().trim().min(1).max(200),
    /** Where the clip ends: "1:23:45", "83:20" or seconds. Empty: the end of the VOD. */
    endsAt: z.string().trim().max(100).default(""),
    seconds: clipSeconds,
    /** A VOD id or link; empty: the latest past broadcast. */
    vodId: z.string().trim().max(200).default(""),
  }),
  fields: [
    { key: "title", label: "Title", input: "template" },
    { key: "vodId", label: "VOD", input: "template", placeholder: "Latest past broadcast", advanced: true, help: "A VOD id or link, like twitch.tv/videos/123. Leave empty for your latest." },
    { key: "endsAt", label: "Ends at", input: "template", placeholder: "1:23:45", help: "A time in the VOD like 1:23:45. Leave empty for its end." },
    CLIP_LENGTH_FIELD,
  ],
  initialConfig: { seconds: 30 },
  outputs: CLIP_OUTPUTS,
  requires: { scopes: ["channel:manage:clips"] },
  summary: (c) => `Clip from VOD: ${c.title}`,
});

export const twitchStartRaid = defineAction({
  type: "twitch.start_raid",
  kind: "action",
  askBeforeTest: true,
  provider: "twitch",
  category: "Stream",
  label: "Start a raid",
  icon: "plane",
  help: "Start a raid to another channel. Twitch shows the countdown; you can still raid now or cancel.",
  config: z.object({
    /** A Twitch user id from the event, or a channel name (typed or from a value). */
    to: z.string().trim().min(1).max(200),
  }),
  fields: [{ key: "to", label: "Raid", input: "template", twitchLookup: "channel", placeholder: "Channel name", help: "Type a channel name, or pick a person from the event with @." }],
  requires: { scopes: ["channel:manage:raids"] },
  summary: (c) => `Raid ${c.to}`,
});

export const twitchCancelRaid = defineAction({
  type: "twitch.cancel_raid",
  kind: "action",
  askBeforeTest: true,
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
  askBeforeTest: true,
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
  askBeforeTest: true,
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

export const TWITCH_LIVE_STEPS: readonly StepDef[] = [twitchCreateClip, twitchClipFromVod, twitchStartRaid, twitchCancelRaid, twitchRunAd, twitchSnoozeAd];
