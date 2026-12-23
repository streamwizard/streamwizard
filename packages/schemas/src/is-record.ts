/** A plain JSON object: not null and not an array. Its values still need a check of their own. */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
