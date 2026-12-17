import { z } from "zod";
import { WORKFLOW_OVERLAY_EVENT, WorkflowOverlayCommandSchema, type WorkflowOverlayCommand } from "@repo/schemas/workflow-overlay";
import { DEFAULT_GOOGLE_FONT_FAMILY, isValidGoogleFontFamilyName } from "../../types/base";

/**
 * The element workflows play clips, text and images in. It shows nothing
 * until a workflow step sends it something (`workflow.overlay` on the user's
 * room, see @repo/schemas/workflow-overlay), then plays each command for its
 * own duration, one at a time, in arrival order.
 */
export const WORKFLOW_PLAYER_WIDGET_TYPE = "workflow_player_widget" as const;
export type WorkflowPlayerWidgetType = typeof WORKFLOW_PLAYER_WIDGET_TYPE;

export const WORKFLOW_PLAYER_CAPTION_POSITIONS = ["top", "bottom"] as const;
export type WorkflowPlayerCaptionPosition = (typeof WORKFLOW_PLAYER_CAPTION_POSITIONS)[number];

export const WORKFLOW_PLAYER_LIMITS = {
  fontSize: { min: 10, max: 96 },
  /** Commands waiting behind the one on screen; more are dropped, oldest kept. */
  queue: 20,
} as const;

/** Persisted JSON on `workflow_player_widget` rows. */
export const workflowPlayerWidgetItemConfigSchema = z.object({
  captionPosition: z.enum(WORKFLOW_PLAYER_CAPTION_POSITIONS).default("bottom"),
  fontFamily: z
    .string()
    .max(200)
    .refine((s) => isValidGoogleFontFamilyName(s), { message: "Invalid font family" })
    .default(DEFAULT_GOOGLE_FONT_FAMILY),
  fontSize: z.number().min(WORKFLOW_PLAYER_LIMITS.fontSize.min).max(WORKFLOW_PLAYER_LIMITS.fontSize.max).default(32),
  color: z
    .string()
    .regex(/^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/)
    .default("#ffffff"),
  textShadow: z.boolean().default(true),
  /** Plays clips without sound, for streamers who add their own audio. */
  muteClips: z.boolean().default(false),
});
export type WorkflowPlayerWidgetItemConfig = z.infer<typeof workflowPlayerWidgetItemConfigSchema>;

export function createDefaultWorkflowPlayerWidgetConfig(): WorkflowPlayerWidgetItemConfig {
  return workflowPlayerWidgetItemConfigSchema.parse({});
}

/** Fills gaps and drops bad values field by field, so a partial or old row still renders. */
export function normalizeWorkflowPlayerWidgetConfig(raw: unknown): WorkflowPlayerWidgetItemConfig {
  const source = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const shape = workflowPlayerWidgetItemConfigSchema.shape;
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(shape) as (keyof typeof shape)[]) {
    const parsed = shape[key].safeParse(source[key]);
    out[key] = parsed.success ? parsed.data : shape[key].parse(undefined);
  }
  return out as WorkflowPlayerWidgetItemConfig;
}

/** The command in a socket frame meant for this player, or null. */
export function commandFromFrame(frame: unknown, itemId: string): WorkflowOverlayCommand | null {
  const f = frame as { type?: unknown; payload?: unknown } | null;
  if (!f || f.type !== WORKFLOW_OVERLAY_EVENT) return null;
  const parsed = WorkflowOverlayCommandSchema.safeParse(f.payload);
  return parsed.success && parsed.data.itemId === itemId ? parsed.data : null;
}

export interface PlayerQueue {
  current: WorkflowOverlayCommand | null;
  waiting: WorkflowOverlayCommand[];
  /** `runId:seq` of commands already taken, so a retried step doesn't play twice. */
  seen: string[];
}

export const EMPTY_PLAYER_QUEUE: PlayerQueue = { current: null, waiting: [], seen: [] };

const SEEN_KEEP = 100;

/** Adds a command: straight on screen when idle, else at the back of the line. */
export function enqueueCommand(queue: PlayerQueue, command: WorkflowOverlayCommand): PlayerQueue {
  const key = `${command.runId}:${command.seq}`;
  if (queue.seen.includes(key)) return queue;
  const seen = [...queue.seen.slice(-(SEEN_KEEP - 1)), key];
  if (!queue.current) return { current: command, waiting: queue.waiting, seen };
  if (queue.waiting.length >= WORKFLOW_PLAYER_LIMITS.queue) return { ...queue, seen };
  return { current: queue.current, waiting: [...queue.waiting, command], seen };
}

/** The current command is done: the next one in line takes the screen. */
export function advanceQueue(queue: PlayerQueue): PlayerQueue {
  const [next = null, ...rest] = queue.waiting;
  return { current: next, waiting: rest, seen: queue.seen };
}

/** Twitch's clip player for one clip. `parent` must be the page's own host, or Twitch refuses to play. */
export function clipEmbedUrl(clipId: string, parent: string, muted: boolean): string {
  const params = new URLSearchParams({ clip: clipId, parent, autoplay: "true", muted: String(muted) });
  return `https://clips.twitch.tv/embed?${params.toString()}`;
}
