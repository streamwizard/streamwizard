/** What someone types on the Saved values page, as the value to store. */

/** What a new value starts as. */
export const START_VALUES = { number: 0, text: "", boolean: false } as const;

type Typed = { ok: true; value: unknown } | { ok: false; message: string };

function readJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/**
 * Typed text as the kind the value already is, so a counter stays a number:
 * emptied it goes to 0, and "5 deaths" is refused instead of turning it into
 * text that nothing can be added to.
 */
export function typedLike(current: unknown, text: string): Typed {
  const trimmed = text.trim();
  if (typeof current === "number") {
    const value = Number(trimmed);
    return Number.isFinite(value) ? { ok: true, value } : { ok: false, message: "This value is a number, so type a number." };
  }
  if (typeof current === "boolean") {
    return trimmed === "true" || trimmed === "false"
      ? { ok: true, value: trimmed === "true" }
      : { ok: false, message: "This value is a Yes or No, so pick one of those." };
  }
  if (current !== null && typeof current === "object") {
    const value = readJson(trimmed);
    return value !== null && typeof value === "object" && Array.isArray(value) === Array.isArray(current)
      ? { ok: true, value }
      : { ok: false, message: "A widget keeps this value in its own format. Only change what's inside the brackets." };
  }
  return { ok: true, value: text };
}

/** For a number below 0 typed into a value that stops at 0. */
export const BELOW_ZERO = `This value can't go below 0. Switch on "Can go below 0" first.`;

export function isBelowZero(value: unknown): boolean {
  return typeof value === "number" && value < 0;
}

/** Empty, of the same kind as `value`. */
function emptyLike(value: unknown): unknown {
  if (typeof value === "string") return "";
  if (typeof value === "boolean") return false;
  if (Array.isArray(value)) return [];
  if (value !== null && typeof value === "object") return {};
  return 0;
}

/**
 * What a value starts over as. A start value that's already set stays (a
 * widget may count on its exact shape), unless the value is another kind now.
 */
export function startValue(current: unknown, saved: unknown): unknown {
  const known = current !== null && current !== undefined;
  if (saved !== null && saved !== undefined && (!known || typeof saved === typeof current)) return saved;
  return emptyLike(current);
}
