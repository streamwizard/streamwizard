import { z } from "zod";
import { CLIP_PLAYER_HOST } from "@repo/schemas/widgets/content-hosts";
import { WORKFLOW_OVERLAY_EVENT, WorkflowOverlayCommandSchema, type WorkflowOverlayCommand } from "@repo/schemas/workflow-overlay";
import { DEFAULT_GOOGLE_FONT_FAMILY, isValidGoogleFontFamilyName } from "../../types/base";
import { ALERT_ENTER_ANIMATIONS, ALERT_EXIT_ANIMATIONS } from "../alert/alert-animations";

/**
 * The element workflows play clips, videos, sounds, text and images in. It
 * shows nothing until a workflow step sends it something (`workflow.overlay`
 * on the user's room, see @repo/schemas/workflow-overlay), then plays each
 * command for its own duration, one at a time, in arrival order. Sounds have
 * their own line, so a sound and a text sent together are together.
 */
export const WORKFLOW_PLAYER_WIDGET_TYPE = "workflow_player_widget" as const;
export type WorkflowPlayerWidgetType = typeof WORKFLOW_PLAYER_WIDGET_TYPE;

export const WORKFLOW_PLAYER_CAPTION_POSITIONS = ["top", "bottom"] as const;
export type WorkflowPlayerCaptionPosition = (typeof WORKFLOW_PLAYER_CAPTION_POSITIONS)[number];

export const WORKFLOW_PLAYER_LIMITS = {
  fontSize: { min: 10, max: 96 },
  /** Corner rounding in percent; 100 is a pill. */
  rounding: { min: 0, max: 100 },
  animationSeconds: { min: 0, max: 5 },
  /** Commands waiting behind the one on screen; more are dropped, oldest kept. */
  queue: 20,
} as const;

const hexColor = z.string().regex(/^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/);
const rounding = z.number().min(WORKFLOW_PLAYER_LIMITS.rounding.min).max(WORKFLOW_PLAYER_LIMITS.rounding.max);
const animationSeconds = z.number().min(WORKFLOW_PLAYER_LIMITS.animationSeconds.min).max(WORKFLOW_PLAYER_LIMITS.animationSeconds.max);

/** Persisted JSON on `workflow_player_widget` rows. */
export const workflowPlayerWidgetItemConfigSchema = z.object({
  captionPosition: z.enum(WORKFLOW_PLAYER_CAPTION_POSITIONS).default("bottom"),
  fontFamily: z
    .string()
    .max(200)
    .refine((s) => isValidGoogleFontFamilyName(s), { message: "Invalid font family" })
    .default(DEFAULT_GOOGLE_FONT_FAMILY),
  fontSize: z.number().min(WORKFLOW_PLAYER_LIMITS.fontSize.min).max(WORKFLOW_PLAYER_LIMITS.fontSize.max).default(32),
  fontWeight: z.union([z.literal(400), z.literal(500), z.literal(600), z.literal(700)]).default(700),
  color: hexColor.default("#ffffff"),
  textShadow: z.boolean().default(true),
  /** The box behind the text. Opacity 0 is no box. */
  backgroundColor: hexColor.default("#000000"),
  backgroundOpacity: z.number().min(0).max(1).default(0),
  backgroundRounding: rounding.default(25),
  /** Corners of the clips, videos and pictures. */
  mediaRounding: rounding.default(0),
  /** How everything the player shows comes on and leaves: the alert box's effects. */
  animationIn: z.enum(ALERT_ENTER_ANIMATIONS).default("fade_in"),
  animationInSeconds: animationSeconds.default(0.4),
  animationOut: z.enum(ALERT_EXIT_ANIMATIONS).default("fade_out"),
  animationOutSeconds: animationSeconds.default(0.4),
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

export interface PlayerQueue<C extends WorkflowOverlayCommand = WorkflowOverlayCommand> {
  current: C | null;
  waiting: C[];
  /** `runId:seq` of commands already taken, so a retried step doesn't play twice. */
  seen: string[];
}

export const EMPTY_PLAYER_QUEUE: PlayerQueue<never> = { current: null, waiting: [], seen: [] };

const SEEN_KEEP = 100;

/** The same for every delivery of one step, so a retry is recognised. */
export function commandKey(command: WorkflowOverlayCommand): string {
  return `${command.runId}:${command.seq}`;
}

/** Adds a command: straight on screen when idle, else at the back of the line. */
export function enqueueCommand<C extends WorkflowOverlayCommand>(queue: PlayerQueue<C>, command: C): PlayerQueue<C> {
  const key = commandKey(command);
  if (queue.seen.includes(key)) return queue;
  const seen = [...queue.seen.slice(-(SEEN_KEEP - 1)), key];
  if (!queue.current) return { current: command, waiting: queue.waiting, seen };
  if (queue.waiting.length >= WORKFLOW_PLAYER_LIMITS.queue) return { ...queue, seen };
  return { current: queue.current, waiting: [...queue.waiting, command], seen };
}

/**
 * `done` is over: the next one in line takes its place. A command can say so
 * twice (a sound that can't load gives an error and a refused play()), so once
 * the line moved on it changes nothing.
 */
export function advanceQueue<C extends WorkflowOverlayCommand>(queue: PlayerQueue<C>, done: C): PlayerQueue<C> {
  if (!queue.current || commandKey(queue.current) !== commandKey(done)) return queue;
  const [next = null, ...rest] = queue.waiting;
  return { current: next, waiting: rest, seen: queue.seen };
}

export type SoundCommand = Extract<WorkflowOverlayCommand, { command: "play_sound" }>;
export type ScreenCommand = Exclude<WorkflowOverlayCommand, SoundCommand>;

export function isSoundCommand(command: WorkflowOverlayCommand): command is SoundCommand {
  return command.command === "play_sound";
}

/**
 * How long before its end a clip starts to leave, so its sound fades away with
 * the picture. A long exit effect takes a quarter of the clip at most.
 */
export function clipFadeOutMs(exitMs: number, clipMs: number): number {
  return Number.isFinite(clipMs) ? Math.min(exitMs, clipMs / 4) : exitMs;
}

/** Twitch's clip player for one clip. `parent` must be the page's own host, or Twitch refuses to play. */
export function clipEmbedUrl(clipId: string, parent: string, muted: boolean): string {
  const params = new URLSearchParams({ clip: clipId, parent, autoplay: "true", muted: String(muted) });
  return `${CLIP_PLAYER_HOST}/embed?${params.toString()}`;
}
