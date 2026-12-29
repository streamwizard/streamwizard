import type { ValueSettings } from "@repo/workflows/definition/value-update";
import { StateRefusedError, type StateServices, type ViewerValue } from "../types";

/**
 * In-memory state services for tests: channel values in one map, viewer
 * values per key and viewer, and every write recorded with its op id.
 */
export function fakeState(seed: { channel?: Record<string, unknown>; viewerKeys?: Record<string, { valueType: "number" | "text" | "boolean"; defaultValue: unknown; allowNegative?: boolean }>; channelSettings?: Record<string, Partial<ValueSettings>> } = {}) {
  const channel = new Map(Object.entries(seed.channel ?? {}));
  const viewers = new Map<string, { value: unknown; name: string | null }>();
  const keys = seed.viewerKeys ?? {};
  const writes: { op: string; key: string; value?: unknown; viewerId?: string; opId: string }[] = [];
  const read = (key: string, viewerId: string): ViewerValue => {
    const row = viewers.get(`${key}:${viewerId}`);
    return row ? { value: row.value, exists: true } : { value: keys[key]?.defaultValue ?? null, exists: false };
  };

  const state: StateServices = {
    channel: {
      get: async (_u, key) => channel.get(key) ?? null,
      set: async (_u, key, value, opId) => {
        writes.push({ op: "set", key, value, opId });
        channel.set(key, value);
        return value;
      },
      increment: async (_u, key, delta, opId) => {
        writes.push({ op: "increment", key, value: delta, opId });
        const current = channel.get(key) ?? 0;
        if (typeof current !== "number") throw new StateRefusedError("not_a_number");
        const next = current + delta;
        channel.set(key, next);
        return next;
      },
      toggle: async (_u, key, opId) => {
        writes.push({ op: "toggle", key, opId });
        const current = channel.get(key) ?? false;
        if (typeof current !== "boolean") throw new StateRefusedError("not_yes_no");
        channel.set(key, !current);
        return !current;
      },
      clear: async (_u, key, opId) => {
        writes.push({ op: "delete", key, opId });
        channel.delete(key);
      },
      settings: async (_u, key) => ({ type: null, allowNegative: true, ...seed.channelSettings?.[key] }),
    },
    viewer: {
      definition: async (_u, key) => (keys[key] ? { allowNegative: false, ...keys[key] } : null),
      get: async (_u, key, viewerId) => read(key, viewerId),
      set: async (_u, key, viewer, value, opId) => {
        writes.push({ op: "set", key, value, viewerId: viewer.id, opId });
        viewers.set(`${key}:${viewer.id}`, { value, name: viewer.name });
        return { value, exists: true };
      },
      increment: async (_u, key, viewer, delta, opId) => {
        writes.push({ op: "increment", key, value: delta, viewerId: viewer.id, opId });
        const current = read(key, viewer.id).value;
        const value = (typeof current === "number" ? current : 0) + delta;
        viewers.set(`${key}:${viewer.id}`, { value, name: viewer.name });
        return { value, exists: true };
      },
      toggle: async (_u, key, viewer, opId) => {
        writes.push({ op: "toggle", key, viewerId: viewer.id, opId });
        const value = read(key, viewer.id).value !== true;
        viewers.set(`${key}:${viewer.id}`, { value, name: viewer.name });
        return { value, exists: true };
      },
      clear: async (_u, key, viewerId, opId) => {
        writes.push({ op: "delete", key, viewerId, opId });
        viewers.delete(`${key}:${viewerId}`);
      },
      top: async (_u, key, limit) =>
        [...viewers.entries()]
          .filter(([id, row]) => id.startsWith(`${key}:`) && typeof row.value === "number")
          .map(([id, row]) => ({ viewerId: id.slice(key.length + 1), viewerName: row.name, value: row.value as number }))
          .sort((a, b) => b.value - a.value)
          .slice(0, limit),
    },
  };
  return { state, writes, channel, viewers };
}
