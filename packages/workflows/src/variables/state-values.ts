import type { TemplateScope } from "./resolve";
import type { StateKeys } from "./state-paths";

/** Reads saved values: `@repo/user-state` services, or a fake in tests. */
export type StateReader = {
  channel: { get(userId: string, key: string): Promise<unknown> };
  viewer: {
    definition(userId: string, key: string): Promise<unknown>;
    get(userId: string, key: string, viewerId: string): Promise<{ value: unknown }>;
  };
};

/**
 * The saved values `keys` names, as the `state` and `viewer` parts of a scope.
 * Viewer values are those of `viewerId`, the event's viewer; an event without
 * one (a schedule) reads them as empty, as does a deleted viewer value. The
 * engine and the "Try it" preview both read this way, so they take the same path.
 */
export async function readStateValues(
  state: StateReader,
  userId: string,
  viewerId: string | null,
  keys: StateKeys,
): Promise<Pick<TemplateScope, "state" | "viewer">> {
  const [channel, viewer] = await Promise.all([
    Promise.all(keys.channel.map(async (key) => [key, await state.channel.get(userId, key)] as const)),
    Promise.all(
      keys.viewer.map(async (key) => {
        if (viewerId === null || !(await state.viewer.definition(userId, key))) return [key, null] as const;
        return [key, (await state.viewer.get(userId, key, viewerId)).value] as const;
      }),
    ),
  ]);
  return { state: Object.fromEntries(channel), viewer: Object.fromEntries(viewer) };
}
