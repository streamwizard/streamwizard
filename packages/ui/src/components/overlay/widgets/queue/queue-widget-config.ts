import { OVERLAY_QUEUE_NEXT } from "@repo/schemas/viewer-queue";
import { bool, clampInt, clamped, color, oneOf, text } from "../../lib/config-values";
import { DEFAULT_GOOGLE_FONT_FAMILY, isValidGoogleFontFamilyName, type GoogleFontFamily } from "../../types/base";
import { GOAL_WIDGET_ANIMATIONS_IN, GOAL_WIDGET_ANIMATIONS_OUT, type GoalWidgetAnimationIn, type GoalWidgetAnimationOut } from "../goal/goal-widget-config";

/**
 * The viewer queue: who plays now, who is next, how many wait. It is hidden
 * while the queue is closed and empty.
 */
export const QUEUE_WIDGET_TYPE = "queue_widget" as const;

export const QUEUE_WIDGET_PRESETS = ["list", "columns", "strip"] as const;
export type QueueWidgetPreset = (typeof QUEUE_WIDGET_PRESETS)[number];

export const QUEUE_WIDGET_PRESET_LABELS: Record<QueueWidgetPreset, string> = {
  list: "List",
  columns: "Side by side",
  strip: "Strip",
};

/** The box a preset is drawn for. Picking a preset resizes the widget to it. */
export const QUEUE_WIDGET_PRESET_SIZES: Record<QueueWidgetPreset, { w: number; h: number }> = {
  list: { w: 340, h: 380 },
  columns: { w: 620, h: 250 },
  strip: { w: 1200, h: 60 },
};

export const QUEUE_WIDGET_LIMITS = {
  label: 40,
  nextCount: { min: 1, max: OVERLAY_QUEUE_NEXT },
  fontSize: { min: 10, max: 64 },
  radius: { min: 0, max: 48 },
  opacity: { min: 0, max: 1 },
} as const;

export interface QueueWidgetItemConfig {
  preset: QueueWidgetPreset;
  showPlaying: boolean;
  showNext: boolean;
  /** How many of who is next get their name shown. */
  nextCount: number;
  showWaiting: boolean;
  /** How to join, while the queue is open. */
  showJoin: boolean;
  /** Above who plays now. */
  playingLabel: string;
  /** Above who is next. */
  nextLabel: string;
  /** After the number that waits: "5 waiting". */
  waitingLabel: string;
  /** After the command: "!join to play". */
  joinLabel: string;
  accentColor: string;
  textColor: string;
  backgroundColor: string;
  backgroundOpacity: number;
  radius: number;
  fontFamily: GoogleFontFamily;
  fontSize: number;
  fontWeight: 400 | 500 | 600 | 700;
  textShadow: boolean;
  animationIn: GoalWidgetAnimationIn;
  animationOut: GoalWidgetAnimationOut;
}

export function createDefaultQueueWidgetConfig(): QueueWidgetItemConfig {
  return {
    preset: "list",
    showPlaying: true,
    showNext: true,
    nextCount: 4,
    showWaiting: true,
    showJoin: true,
    playingLabel: "Playing now",
    nextLabel: "Next up",
    waitingLabel: "waiting",
    joinLabel: "to play",
    accentColor: "#9e7aff",
    textColor: "#ffffff",
    backgroundColor: "#0b0b12",
    backgroundOpacity: 0.75,
    radius: 14,
    fontFamily: DEFAULT_GOOGLE_FONT_FAMILY,
    fontSize: 22,
    fontWeight: 600,
    textShadow: true,
    animationIn: "fade",
    animationOut: "fade",
  };
}

/** Fills gaps and clamps a stored config, so a partial or old row still renders. */
export function normalizeQueueWidgetConfig(raw: unknown): QueueWidgetItemConfig {
  const d = createDefaultQueueWidgetConfig();
  const c = (raw && typeof raw === "object" ? raw : {}) as Partial<Record<keyof QueueWidgetItemConfig, unknown>>;
  const label = (key: "playingLabel" | "nextLabel" | "waitingLabel" | "joinLabel") => text(c[key], QUEUE_WIDGET_LIMITS.label, d[key]);
  return {
    preset: oneOf(c.preset, QUEUE_WIDGET_PRESETS, d.preset),
    showPlaying: bool(c.showPlaying, d.showPlaying),
    showNext: bool(c.showNext, d.showNext),
    nextCount: clampInt(c.nextCount, QUEUE_WIDGET_LIMITS.nextCount, d.nextCount),
    showWaiting: bool(c.showWaiting, d.showWaiting),
    showJoin: bool(c.showJoin, d.showJoin),
    playingLabel: label("playingLabel"),
    nextLabel: label("nextLabel"),
    waitingLabel: label("waitingLabel"),
    joinLabel: label("joinLabel"),
    accentColor: color(c.accentColor, d.accentColor),
    textColor: color(c.textColor, d.textColor),
    backgroundColor: color(c.backgroundColor, d.backgroundColor),
    backgroundOpacity: clamped(c.backgroundOpacity, QUEUE_WIDGET_LIMITS.opacity, d.backgroundOpacity),
    radius: clampInt(c.radius, QUEUE_WIDGET_LIMITS.radius, d.radius),
    fontFamily: typeof c.fontFamily === "string" && isValidGoogleFontFamilyName(c.fontFamily) ? c.fontFamily.trim() : d.fontFamily,
    fontSize: clampInt(c.fontSize, QUEUE_WIDGET_LIMITS.fontSize, d.fontSize),
    fontWeight: ([400, 500, 600, 700] as const).find((weight) => weight === c.fontWeight) ?? d.fontWeight,
    textShadow: bool(c.textShadow, d.textShadow),
    animationIn: oneOf(c.animationIn, GOAL_WIDGET_ANIMATIONS_IN, d.animationIn),
    animationOut: oneOf(c.animationOut, GOAL_WIDGET_ANIMATIONS_OUT, d.animationOut),
  };
}
