import type { TestChange } from "@repo/workflows/definition/value-update";
import type { StateServices } from "../steps/types";

/** Saved values as a test run sees them: what is saved, with the changes its earlier steps only made on paper. */
export function asTested(state: StateServices, changes: readonly TestChange[]): StateServices {
  if (changes.length === 0) return state;
  const channel = new Map(changes.filter((c) => c.viewerId === null).map((c) => [c.key, c.value]));
  const viewer = new Map(changes.filter((c) => c.viewerId !== null).map((c) => [`${c.viewerId}:${c.key}`, c.value]));
  return {
    channel: {
      ...state.channel,
      get: async (userId, key) => (channel.has(key) ? (channel.get(key) ?? null) : state.channel.get(userId, key)),
    },
    viewer: {
      ...state.viewer,
      get: async (userId, key, viewerId) => {
        const id = `${viewerId}:${key}`;
        if (!viewer.has(id)) return state.viewer.get(userId, key, viewerId);
        const value = viewer.get(id);
        // Removed: the viewer reads the starting value again.
        if (value === undefined) return { value: (await state.viewer.definition(userId, key))?.defaultValue ?? null, exists: false };
        return { value, exists: true };
      },
    },
  };
}
