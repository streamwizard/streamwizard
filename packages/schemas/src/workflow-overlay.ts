import { z } from "zod";

/**
 * What the workflow engine sends to a "Workflow player" overlay element
 * (ws-server `/internal/broadcast`, type `workflow.overlay`). Every open
 * overlay of the user receives it; a player renders only the commands whose
 * `itemId` is its own `overlay_items.id`, one at a time, in arrival order.
 */

export const WORKFLOW_OVERLAY_EVENT = "workflow.overlay" as const;

/** Longest a player shows one command, whatever the step asked for. */
export const WORKFLOW_PLAYER_MAX_MS = 60_000;

const caption = z.string().max(500);

export const WorkflowOverlayClipSchema = z.object({
  /** Twitch clip slug. Played through Twitch's clip embed, so clips of any channel work. */
  id: z.string().regex(/^[A-Za-z0-9_-]{1,120}$/),
  title: z.string().max(200),
  broadcasterName: z.string().max(100),
  durationSeconds: z.number().min(0).max(120),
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
    imageUrl: z.url({ protocol: /^https$/ }).max(2000).nullable(),
  }),
]);
export type WorkflowOverlayCommand = z.infer<typeof WorkflowOverlayCommandSchema>;
