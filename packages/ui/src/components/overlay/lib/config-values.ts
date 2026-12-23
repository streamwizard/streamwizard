/**
 * Reads one value of a stored widget config. A partial, old or hand-edited row
 * gives the fallback instead of a broken widget.
 */

export interface NumberRange {
  min: number;
  max: number;
}

const HEX_COLOR = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;

/** A `#rgb` or `#rrggbb` color. */
export function color(value: unknown, fallback: string): string {
  return typeof value === "string" && HEX_COLOR.test(value) ? value : fallback;
}

export function bool(value: unknown, fallback: boolean): boolean {
  return typeof value === "boolean" ? value : fallback;
}

export function oneOf<T extends string>(value: unknown, options: readonly T[], fallback: T): T {
  return options.includes(value as T) ? (value as T) : fallback;
}

/** Cut off at `max` characters. */
export function text(value: unknown, max: number, fallback: string): string {
  return typeof value === "string" ? value.slice(0, max) : fallback;
}

/** A number, moved into the range when it is outside. */
export function clamped(value: unknown, { min, max }: NumberRange, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback;
}

/** `clamped`, rounded to a whole number first. */
export function clampInt(value: unknown, { min, max }: NumberRange, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.round(value)));
}
