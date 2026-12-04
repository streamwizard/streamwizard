import { z } from "zod";

// AI Coen: the village NPC who is sure he is the real Coen (ws-server modules/minecraft/coen, mod coen/ai). A talk
// (a "session") is one Coen with the players around him; the mod names it and ends it.

/** One-shot gestures he can make with a line (the mod's coen/Gesture, without the fighting ones). */
export const COEN_GESTURES = ["nod", "wave", "present", "finger_wag", "point", "shrug", "beckon", "no_cross", "thumbs_up", "count_off", "goodbye_wave", "wave_both", "explain_small"] as const;
export const coenGestureSchema = z.enum(COEN_GESTURES);
export type CoenGesture = z.infer<typeof coenGestureSchema>;

/**
 * What he does after a line. bye: the talk is over and he leaves these players alone. rage: he snaps at the player he
 * answered (the mod's rage mode, with its own rules). bike: he shows off his bike with a lap around them.
 */
export const COEN_ACTIONS = ["none", "bye", "rage", "bike"] as const;
export const coenActionSchema = z.enum(COEN_ACTIONS);
export type CoenAction = z.infer<typeof coenActionSchema>;

/** Why a talk ended (coen.done). */
export const COEN_DONE_REASONS = ["bye", "silence", "left", "mad", "died", "shutdown", "no_answer"] as const;

/** Turn 0 is his greeting; chat turns count from 1. */
export const COEN_MAX_TURNS = 200;
/** Players in one talk. */
export const COEN_MAX_PLAYERS = 8;
/** Lines of one chat turn (what was said since his last answer). */
export const COEN_MAX_LINES = 6;

/** The mod's name for a talk. */
export const coenSessionSchema = z.string().regex(/^[a-z0-9-]{1,48}$/);

/** The audio stream of one of his lines (audio.chunk / audio.end). */
export function coenStreamId(session: string, turn: number): string {
  return `coen:${session}:${turn}`;
}
