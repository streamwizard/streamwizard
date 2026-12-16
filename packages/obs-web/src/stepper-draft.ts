// What a StepperRow does with the text in its box. While typing only a valid,
// in-range number reaches onChange; a blur settles anything else.

function readDraft(text: string, step: number): number | null {
  const t = text.trim().replace(",", ".");
  // Decimals only when the step has them ("," counts as a decimal point).
  const ok = Number.isInteger(step) ? /^\d+$/.test(t) : /^\d+(\.\d+)?$/.test(t);
  return ok ? Number(t) : null;
}

/** The number the draft holds when it is readable and inside min..max, else null. */
export function parseStepperDraft(text: string, min: number, max: number, step: number): number | null {
  const n = readDraft(text, step);
  return n !== null && n >= min && n <= max ? n : null;
}

/** What a blur settles on: the draft clamped into min..max, or `value` when the draft is unreadable. */
export function settleStepperDraft(text: string, value: number, min: number, max: number, step: number): number {
  return Math.min(max, Math.max(min, readDraft(text, step) ?? value));
}
