/** A wait in seconds as Discord gives it (a number, or a header's text), or null when there is none. */
function seconds(value: unknown): number | null {
  const wait = typeof value === "string" ? Number.parseFloat(value) : value;
  return typeof wait === "number" && Number.isFinite(wait) ? wait : null;
}

/**
 * How long a 429 asks us to wait. A block in front of Discord answers with a
 * page instead of JSON, and says how long only in the header. A minute when
 * nothing says how long.
 */
export function retryAfterSeconds(headers: Headers, inBody: unknown): number {
  return seconds(inBody) ?? seconds(headers.get("retry-after")) ?? 60;
}
