import { z } from "zod";

/**
 * What the workflow engine sends to a "Workflow player" overlay element
 * (ws-server `/internal/broadcast`, type `workflow.overlay`). Every open
 * overlay of the user receives it; a player renders only the commands whose
 * `itemId` is its own `overlay_items.id`, one at a time, in arrival order.
 */

export const WORKFLOW_OVERLAY_EVENT = "workflow.overlay" as const;

/** Longest a player shows or plays one command, whatever the step asked for. */
export const WORKFLOW_PLAYER_MAX_MS = 60_000;

const caption = z.string().max(500);
/** A file from the streamer's own media library; the overlay plays it from the CDN. */
const mediaUrl = z.url({ protocol: /^https$/ }).max(2000);
/** 0 is silent, 1 is as loud as the file. */
const volume = z.number().min(0).max(1);

/** A signed address is longer than one of our own files. */
export const ClipDownloadUrlSchema = z.url({ protocol: /^https$/ }).max(4000);

export const WorkflowOverlayClipSchema = z.object({
  /** Twitch clip slug. */
  id: z.string().regex(/^[A-Za-z0-9_-]{1,120}$/),
  title: z.string().max(200),
  broadcasterName: z.string().max(100),
  durationSeconds: z.number().min(0).max(120),
  /**
   * Twitch's signed MP4, which the player streams from Twitch's CDN. Null when
   * Twitch gives none: it only does for channels that connected StreamWizard.
   * The player then shows Twitch's own clip player.
   */
  downloadUrl: ClipDownloadUrlSchema.nullable().default(null),
});
export type WorkflowOverlayClip = z.infer<typeof WorkflowOverlayClipSchema>;

const base = {
  itemId: z.guid(),
  runId: z.guid(),
  seq: z.number().int().min(1),
  /** Test runs ("Try it") are shown like real ones; the flag is for the editor preview. */
  test: z.boolean().default(false),
  maxDurationMs: z.number().int().min(1000).max(WORKFLOW_PLAYER_MAX_MS),
};

export const WorkflowOverlayCommandSchema = z.discriminatedUnion("command", [
  z.object({
    ...base,
    command: z.literal("play_clip"),
    clip: WorkflowOverlayClipSchema,
    caption,
  }),
  z.object({
    ...base,
    command: z.literal("show_message"),
    text: caption,
    /** https only; the overlay shows it as an <img>. */
    imageUrl: mediaUrl.nullable(),
  }),
  /** Heard, not seen: a player plays it next to whatever is on screen. */
  z.object({
    ...base,
    command: z.literal("play_sound"),
    soundUrl: mediaUrl,
    volume,
  }),
  /** Ends with the video, or at `maxDurationMs`. */
  z.object({
    ...base,
    command: z.literal("play_video"),
    videoUrl: mediaUrl,
    volume,
    caption,
  }),
]);
export type WorkflowOverlayCommand = z.infer<typeof WorkflowOverlayCommandSchema>;
