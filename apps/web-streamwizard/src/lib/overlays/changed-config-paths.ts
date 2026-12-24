const CONFIG_DIFF_MAX_DEPTH = 4;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Dotted paths of the values that differ between two configs, descending one
 * level at a time so nested settings name themselves (`variants.follow.title`,
 * `layout.x`) instead of collapsing into their container key. Arrays and
 * non-objects compare as leaves.
 */
export function changedConfigPaths(
  prev: unknown,
  next: unknown,
  prefix = "",
  depth = 0
): string[] {
  if (Object.is(prev, next)) return [];
  if (
    depth >= CONFIG_DIFF_MAX_DEPTH ||
    !isPlainRecord(prev) ||
    !isPlainRecord(next)
  ) {
    return [prefix || "*"];
  }

  const paths: string[] = [];
  for (const key of new Set([...Object.keys(prev), ...Object.keys(next)])) {
    paths.push(
      ...changedConfigPaths(
        prev[key],
        next[key],
        prefix ? `${prefix}.${key}` : key,
        depth + 1
      )
    );
  }
  return paths;
}
