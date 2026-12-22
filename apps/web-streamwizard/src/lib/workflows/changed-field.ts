/** A value's own settings, none for an unset one, or null for a plain value (text, a number). */
function settingsIn(value: unknown): Record<string, unknown> | null {
  return typeof (value ?? {}) === "object" ? ((value ?? {}) as Record<string, unknown>) : null;
}

/**
 * Which setting differs between two versions of a step's settings, as a path
 * ("message", "embed.title"), or null when they are the same. More than one
 * at once are named together ("days,time"). Names a burst of typing, so an
 * unset value and an empty group count as the same.
 */
export function changedField(before: unknown, after: unknown): string | null {
  if (Object.is(before, after)) return null;
  const from = settingsIn(before);
  const to = settingsIn(after);
  if (!from || !to) return "";
  const changed = [...new Set([...Object.keys(from), ...Object.keys(to)])].flatMap((key) => {
    const path = changedField(from[key], to[key]);
    return path === null ? [] : [{ key, path }];
  });
  const [only] = changed;
  if (!only) return null;
  if (changed.length > 1) return changed.map(({ key }) => key).join(",");
  return only.path === "" ? only.key : `${only.key}.${only.path}`;
}
