import {
  OVERLAY_ITEMS_ADDED_EVENT,
  OVERLAY_LIVE_STATE_EVENT,
  overlayItemLiveStateSchema,
  overlayItemsAddedSchema,
  type OverlayItemLiveState,
} from "@repo/schemas/overlay-live";
import type { OverlayItem } from "../types/item";

/**
 * What workflows changed about an overlay's elements, laid over the design.
 * Pure: `useLiveOverlay` holds the state and the socket.
 */

export type LiveEntry = { state: OverlayItemLiveState; /** Date.now() when it came in; a running timer counts on from here. */ receivedAt: number };
export type LiveStates = ReadonlyMap<string, LiveEntry>;

/** Adds what just came in. An older revision than the one held is a message that arrived late. */
export function mergeLiveStates(current: LiveStates, incoming: readonly OverlayItemLiveState[], now: number): LiveStates {
  const next = new Map(current);
  for (const state of incoming) {
    const held = next.get(state.itemId);
    if (!held || state.revision >= held.state.revision) next.set(state.itemId, { state, receivedAt: now });
  }
  return next;
}

export type LiveFrame = { kind: "state"; state: OverlayItemLiveState } | { kind: "items_added" };

/** A socket frame about this overlay, or null for everything else in the room. */
export function liveFrame(raw: unknown, sceneId: string): LiveFrame | null {
  if (typeof raw !== "object" || raw === null) return null;
  const { type, payload } = raw as { type?: unknown; payload?: unknown };
  if (type === OVERLAY_LIVE_STATE_EVENT) {
    const parsed = overlayItemLiveStateSchema.safeParse(payload);
    return parsed.success && parsed.data.sceneId === sceneId ? { kind: "state", state: parsed.data } : null;
  }
  if (type === OVERLAY_ITEMS_ADDED_EVENT) {
    const parsed = overlayItemsAddedSchema.safeParse(payload);
    return parsed.success && parsed.data.sceneId === sceneId ? { kind: "items_added" } : null;
  }
  return null;
}

export function isShown(item: OverlayItem, states: LiveStates): boolean {
  return states.get(item.id)?.state.visible ?? item.is_visible !== false;
}

/** The ids of the elements that appear and disappear between two states. */
export function visibilityChanges(items: readonly OverlayItem[], before: LiveStates, after: LiveStates): { came: string[]; gone: string[] } {
  const changed = items.filter((item) => isShown(item, before) !== isShown(item, after));
  return {
    came: changed.filter((item) => isShown(item, after)).map((item) => item.id),
    gone: changed.filter((item) => !isShown(item, after)).map((item) => item.id),
  };
}

/** The item with its live text in place of the designed one. The same object when there is none. */
export function withLiveText(item: OverlayItem, states: LiveStates): OverlayItem {
  const text = states.get(item.id)?.state.text;
  if (item.type !== "text_widget" || text === null || text === undefined) return item;
  return { ...item, config: { ...item.config, text } as OverlayItem["config"] };
}

/** Elements the page didn't have yet, added to the ones it has. Those stay as they are: an open overlay doesn't change under the streamer. */
export function addNewItems(held: OverlayItem[], loaded: readonly OverlayItem[]): OverlayItem[] {
  const ids = new Set(held.map((item) => item.id));
  const added = loaded.filter((item) => !ids.has(item.id));
  return added.length > 0 ? [...held, ...added] : held;
}

/** What a timer shows now, in ms: time left for a countdown (never below zero), time passed for a stopwatch. */
export function liveTimerMs(entry: LiveEntry, stopwatch: boolean, now: number): number | null {
  const { timer } = entry.state;
  if (!timer) return null;
  if (timer.runningForMs === null) return timer.ms;
  const passed = timer.runningForMs + (now - entry.receivedAt);
  return Math.max(0, stopwatch ? timer.ms + passed : timer.ms - passed);
}
