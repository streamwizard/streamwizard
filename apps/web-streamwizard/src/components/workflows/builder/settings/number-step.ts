/** The number in the box, or null when it's empty or something else (text left from before). */
export function typedNumber(value: string): number | null {
  const number = Number(value);
  return value.trim() === "" || !Number.isFinite(number) ? null : number;
}

/** What the minus (-1) and plus (1) buttons make of the box. Minus stops at `min`; a lower number can still be typed. */
export function stepNumber(value: string, by: 1 | -1, min: number): string {
  const current = typedNumber(value);
  if (current === null) return String(min);
  // 1.1 + 1 is 2.1, not 2.1000000000000001.
  const next = Number((current + by).toPrecision(15));
  return String(by < 0 ? Math.max(next, Math.min(current, min)) : next);
}
