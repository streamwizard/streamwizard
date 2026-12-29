import { z } from "zod";
import { formatSeconds } from "./flow";
import { defineAction, type StepDef } from "./types";

/**
 * Overlay actions. The "in my overlay" ones play something in a "Workflow
 * player" element the streamer placed in an overlay (`overlay_items.id`);
 * position, size and look stay in the overlay editor. The engine sends a
 * `workflow.overlay` command (`@repo/schemas/workflow-overlay`) through
 * ws-server. The "Elements" ones change any other element while it's on
 * stream (`@repo/schemas/overlay-live`), and that stays after a reload.
 */

/** Empty until the streamer picks a player; the step then shows "missing a setting". */
const overlayItemId = z.guid();

const playerField = {
  key: "overlayItemId",
  label: "Where should it play?",
  input: "overlay_player",
  help: "A Workflow player in one of your overlays.",
} as const;

const elementId = z.guid({ message: "Pick an element." });
const elementField = { key: "elementId", label: "Which element?" } as const;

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
    {
      key: "caption",
      label: "Caption",
      input: "template",
      ownValues: true,
      help: "It can use the clip's title, category, length and more. Those are empty when there is no clip to play.",
    },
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
  outputs: [
    { key: "title", label: "Clip title", type: "string" },
    { key: "game", label: "Clip category", type: "string" },
    { key: "seconds", label: "Clip length in seconds", type: "number" },
    { key: "views", label: "Clip views", type: "number" },
    { key: "date", label: "Clip date", type: "string" },
    { key: "url", label: "Clip link", type: "string" },
    { key: "name", label: "Clip maker's name", type: "string" },
    { key: "id", label: "Clip maker's Twitch id", type: "string", person: "Clip maker", hidden: true },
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

export const VISIBILITY_ACTIONS = ["show", "hide", "toggle"] as const;

export const overlaySetVisibility = defineAction({
  type: "overlay.set_visibility",
  kind: "action",
  provider: "overlay",
  category: "Elements",
  label: "Show or hide an element",
  icon: "eye",
  help: "Shows or hides an element of your overlay. It stays that way until a workflow changes it again or you change it in the overlay editor.",
  config: z.object({ elementId, action: z.enum(VISIBILITY_ACTIONS).default("show") }),
  fields: [
    { ...elementField, input: "overlay_element" },
    {
      key: "action",
      label: "What should happen?",
      input: "select",
      options: [
        { value: "show", label: "Show it" },
        { value: "hide", label: "Hide it" },
        { value: "toggle", label: "Switch: show it when hidden, hide it when shown" },
      ],
    },
  ],
  overlayItemKeys: ["elementId"],
  summary: (c) => ({ show: "Show an element", hide: "Hide an element", toggle: "Show or hide an element" })[c.action],
});

export const overlaySetText = defineAction({
  type: "overlay.set_text",
  kind: "action",
  provider: "overlay",
  category: "Elements",
  label: "Change a text",
  icon: "pencil",
  help: "Changes what a Text element says, like the name of your last raider. It stays until a workflow changes it again or you change it in the overlay editor.",
  config: z.object({ elementId, text: z.string().trim().max(500).default("") }),
  fields: [
    { ...elementField, input: "overlay_text" },
    { key: "text", label: "New text", input: "template", help: "Leave it empty to put the text from your overlay back." },
  ],
  overlayItemKeys: ["elementId"],
  summary: (c) => (c.text ? `Change a text to: ${c.text}` : "Put a text back"),
});

export const TIMER_ACTIONS = ["start", "pause", "restart", "add", "remove"] as const;

export const overlayControlTimer = defineAction({
  type: "overlay.control_timer",
  kind: "action",
  provider: "overlay",
  category: "Elements",
  label: "Control a timer",
  icon: "timer",
  help: "Starts, pauses or changes a Timer element that is set to be started by a workflow.",
  config: z.object({
    elementId,
    action: z.enum(TIMER_ACTIONS).default("start"),
    /** For add and remove. */
    seconds: z.number().int().min(1).max(86_400).default(60),
  }),
  fields: [
    { ...elementField, input: "overlay_timer" },
    {
      key: "action",
      label: "What should happen?",
      input: "select",
      options: [
        { value: "start", label: "Start it, or go on after a pause" },
        { value: "pause", label: "Pause it" },
        { value: "restart", label: "Start again from the beginning" },
        { value: "add", label: "Add time" },
        { value: "remove", label: "Take time off" },
      ],
    },
    { key: "seconds", label: "How much time?", input: "duration_seconds", min: 1, max: 86_400, showWhen: { key: "action", in: ["add", "remove"] } },
  ],
  overlayItemKeys: ["elementId"],
  summary: (c) =>
    ({
      start: "Start a timer",
      pause: "Pause a timer",
      restart: "Restart a timer",
      add: `Add ${formatSeconds(c.seconds)} to a timer`,
      remove: `Take ${formatSeconds(c.seconds)} off a timer`,
    })[c.action],
});

export const OVERLAY_STEPS: readonly StepDef[] = [
  overlayPlayClip,
  overlayShowMessage,
  overlayPlaySound,
  overlayPlayVideo,
  overlaySetVisibility,
  overlaySetText,
  overlayControlTimer,
];
