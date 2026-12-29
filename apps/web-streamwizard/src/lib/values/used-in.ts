import { readDefinition } from "@repo/workflows/definition/migrate";
import { savedValuesUsed } from "@repo/workflows/try-it-preview";

export type UsedIn = { id: string; name: string; enabled: boolean }[];

/** Which workflows read or change each saved value, by key. One that can't be read is left out. */
export function valuesUsedIn(workflows: readonly (UsedIn[number] & { definition: unknown })[]) {
  const used = { channel: new Map<string, UsedIn>(), viewer: new Map<string, UsedIn>() };
  for (const { id, name, enabled, definition } of workflows) {
    let keys: ReturnType<typeof savedValuesUsed>;
    try {
      keys = savedValuesUsed(readDefinition(definition));
    } catch {
      continue;
    }
    for (const scope of ["channel", "viewer"] as const) {
      for (const key of new Set(keys[scope])) used[scope].set(key, [...(used[scope].get(key) ?? []), { id, name, enabled }]);
    }
  }
  return used;
}
