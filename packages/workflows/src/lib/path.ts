/**
 * Variable and condition paths: `event.from.name`, `steps.<nodeId>.messageId`,
 * `global.random_number`, `state.deaths`, `viewer.points`. Segments are word characters or dashes (node ids may
 * contain dashes).
 */
export const PATH_PATTERN = /^(event|steps|global|state|viewer)(\.[A-Za-z0-9_-]+){1,6}$/;

export function isValidPath(path: string): boolean {
  return PATH_PATTERN.test(path);
}

/**
 * Reads a dotted path from a scope, own properties only, so a path like
 * `event.constructor` or `event.__proto__` never reaches the prototype chain.
 * Returns undefined for anything missing.
 */
export function readPath(scope: unknown, path: string): unknown {
  let current: unknown = scope;
  for (const segment of path.split(".")) {
    if (current === null || typeof current !== "object") return undefined;
    if (!Object.hasOwn(current, segment)) return undefined;
    current = (current as Record<string, unknown>)[segment];
  }
  return current;
}
