import { z } from "zod";
import { defineAction, type StepDef } from "./types";

/**
 * Overlay actions. Each one points at a "Workflow player" element the
 * streamer placed in an overlay (`overlay_items.id`); position, size and
 * look stay in the overlay editor. The engine sends a `workflow.overlay`
 * command (`@repo/schemas/workflow-overlay`) through ws-server.
 */

/** Empty until the streamer picks a player; the step then shows "missing a setting". */
const overlayItemId = z.guid();

const playerField = {
  key: "overlayItemId",
  label: "Where should it play?",
  input: "overlay_player",
  help: "A Workflow player in one of your overlays.",
} as const;

/** A file from the streamer's media library, picked, never typed. Empty until they pick one. */
const mediaUrl = z.union([z.literal(""), z.url({ protocol: /^https$/ }).max(2000)]).default("");

const volumePercent = z.number().int().min(0).max(100).default(80);
const volumeField = { key: "volume", label: "Volume (0 to 100)", input: "number", min: 0, max: 100 } as const;

export const CLIP_PERIODS = ["7d", "30d", "90d", "365d", "all"] as const;

export const overlayPlayClip = defineAction({
  type: "overlay.play_clip",
  kind: "action",
  provider: "overlay",
  category: "Overlay",
  label: "Play a clip in my overlay",
  icon: "clapperboard",
  help: "Plays one of a channel's top clips in a Workflow player, with a caption. Great for raiders.",
  config: z.object({
    overlayItemId,
    /** Template that resolves to a Twitch user id: whose clips to pick from. Empty: my own channel. */
    channelId: z.string().trim().max(200).default(""),
    caption: z.string().trim().max(500).default(""),
    period: z.enum(CLIP_PERIODS).default("90d"),
    /** Clips longer than this are skipped. */
    maxClipSeconds: z.number().int().min(5).max(60).default(60),
    /** No clip to play: show the caption alone, or skip the step. */
    whenNoClip: z.enum(["caption", "skip"]).default("caption"),
  }),
  fields: [
    playerField,
    { key: "channelId", label: "Whose clips", input: "user", placeholder: "My own clips" },
    { key: "caption", label: "Caption", input: "template" },
    {
      key: "period",
      label: "Clips from the last",
      input: "select",
      advanced: true,
      options: [
        { value: "7d", label: "7 days" },
        { value: "30d", label: "30 days" },
        { value: "90d", label: "90 days" },
        { value: "365d", label: "Year" },
        { value: "all", label: "All time" },
      ],
    },
    { key: "maxClipSeconds", label: "Longest clip (seconds)", input: "number", advanced: true },
    {
      key: "whenNoClip",
      label: "When they have no clips",
      input: "select",
      advanced: true,
      options: [
        { value: "caption", label: "Show the caption alone" },
        { value: "skip", label: "Skip this step" },
      ],
    },
  ],
  overlayItemKeys: ["overlayItemId"],
  summary: () => "Play their clip in my overlay",
});

export const overlayShowMessage = defineAction({
  type: "overlay.show_message",
  kind: "action",
  provider: "overlay",
  category: "Overlay",
  label: "Show text or an image in my overlay",
  icon: "image",
  help: "Shows a message, an image or both in a Workflow player for a few seconds.",
  config: z
    .object({
      overlayItemId,
      text: z.string().trim().max(500).default(""),
      imageUrl: mediaUrl,
      seconds: z.number().int().min(1).max(60).default(8),
    })
    .refine((c) => c.text !== "" || c.imageUrl !== "", { message: "Write a text or pick a picture." }),
  fields: [
    playerField,
    { key: "text", label: "Text", input: "template" },
    { key: "imageUrl", label: "Picture", input: "image", help: "A picture or GIF from your media." },
    { key: "seconds", label: "Show for (seconds)", input: "number" },
  ],
  overlayItemKeys: ["overlayItemId"],
  summary: (c) => (c.text ? `Show in overlay: ${c.text}` : "Show an image in my overlay"),
});

export const overlayPlaySound = defineAction({
  type: "overlay.play_sound",
  kind: "action",
  provider: "overlay",
  category: "Overlay",
  label: "Play a sound in my overlay",
  icon: "volume-2",
  help: "Plays a sound from your media in a Workflow player. It plays together with whatever the player shows.",
  config: z
    .object({ overlayItemId, soundUrl: mediaUrl, volume: volumePercent })
    .refine((c) => c.soundUrl !== "", { message: "Pick a sound." }),
  fields: [
    playerField,
    { key: "soundUrl", label: "Sound", input: "sound", help: "From your media. It stops after a minute." },
    volumeField,
  ],
  overlayItemKeys: ["overlayItemId"],
  summary: () => "Play a sound in my overlay",
});

export const overlayPlayVideo = defineAction({
  type: "overlay.play_video",
  kind: "action",
  provider: "overlay",
  category: "Overlay",
  label: "Play a video in my overlay",
  icon: "film",
  help: "Plays a video from your media in a Workflow player, with a caption if you like.",
  config: z
    .object({
      overlayItemId,
      videoUrl: mediaUrl,
      caption: z.string().trim().max(500).default(""),
      volume: volumePercent,
      /** The video is cut off here when it's longer. */
      maxSeconds: z.number().int().min(1).max(60).default(60),
    })
    .refine((c) => c.videoUrl !== "", { message: "Pick a video." }),
  fields: [
    playerField,
    { key: "videoUrl", label: "Video", input: "video", help: "From your media." },
    { key: "caption", label: "Caption", input: "template" },
    volumeField,
    { key: "maxSeconds", label: "Stop after (seconds)", input: "number", min: 1, max: 60, advanced: true },
  ],
  overlayItemKeys: ["overlayItemId"],
  summary: () => "Play a video in my overlay",
});

export const OVERLAY_STEPS: readonly StepDef[] = [overlayPlayClip, overlayShowMessage, overlayPlaySound, overlayPlayVideo];
