import { describe, expect, test } from "bun:test";
import type { OverlayItemLiveState } from "@repo/schemas/overlay-live";
import type { OverlayItem } from "../types/item";
import { addNewItems, isShown, liveFrame, liveTimerMs, mergeLiveStates, visibilityChanges, withLiveText, type LiveStates } from "./live-state";

const SCENE = "11111111-1111-4111-8111-111111111111";
const ITEM = "22222222-2222-4222-8222-222222222222";
const NONE: LiveStates = new Map();

function state(over: Partial<OverlayItemLiveState> = {}): OverlayItemLiveState {
  return { itemId: ITEM, sceneId: SCENE, revision: 2, visible: null, text: null, timer: null, ...over };
}
function item(over: Partial<OverlayItem> = {}): OverlayItem {
  return { id: ITEM, scene_id: SCENE, type: "text_widget", is_visible: true, config: { text: "Designed", color: "#fff" }, ...over } as OverlayItem;
}

describe("mergeLiveStates", () => {
  test("a late message doesn't undo a newer one", () => {
    const newest = mergeLiveStates(NONE, [state({ revision: 5, visible: false })], 0);
    expect(mergeLiveStates(newest, [state({ revision: 4, visible: true })], 1).get(ITEM)?.state.visible).toBe(false);
    expect(mergeLiveStates(newest, [state({ revision: 6, visible: true })], 1).get(ITEM)?.state.visible).toBe(true);
  });
});

describe("liveFrame", () => {
  test("takes frames about this overlay only", () => {
    const frame = (type: string, payload: unknown) => liveFrame({ type, payload }, SCENE);
    expect(frame("workflow.overlay_state", state())).toEqual({ kind: "state", state: state() });
    expect(frame("workflow.overlay_state", state({ sceneId: ITEM }))).toBeNull();
    expect(frame("workflow.overlay_state", { itemId: ITEM })).toBeNull();
    expect(frame("overlay.items_added", { sceneId: SCENE })).toEqual({ kind: "items_added" });
    expect(frame("overlay.items_added", { sceneId: ITEM })).toBeNull();
    expect(frame("channel.follow", state())).toBeNull();
    expect(liveFrame(null, SCENE)).toBeNull();
  });
});

describe("what is drawn", () => {
  const shown = mergeLiveStates(NONE, [state({ visible: true })], 0);
  const hidden = mergeLiveStates(NONE, [state({ visible: false })], 0);

  test("a workflow's choice wins from the design, and without one the design counts", () => {
    expect(isShown(item(), NONE)).toBe(true);
    expect(isShown(item({ is_visible: false }), NONE)).toBe(false);
    expect(isShown(item(), hidden)).toBe(false);
    expect(isShown(item({ is_visible: false }), shown)).toBe(true);
  });

  test("showing what already shows is no change", () => {
    expect(visibilityChanges([item()], NONE, shown)).toEqual({ came: [], gone: [] });
    expect(visibilityChanges([item()], NONE, hidden)).toEqual({ came: [], gone: [ITEM] });
    expect(visibilityChanges([item()], hidden, shown)).toEqual({ came: [ITEM], gone: [] });
  });

  test("a live text replaces the designed one, an empty one too, and only on a text", () => {
    const live = (text: string | null) => mergeLiveStates(NONE, [state({ text })], 0);
    expect(withLiveText(item(), live("Hi"))).toMatchObject({ config: { text: "Hi", color: "#fff" } });
    expect(withLiveText(item(), live(""))).toMatchObject({ config: { text: "" } });
    const designed = item();
    expect(withLiveText(designed, live(null))).toBe(designed);
    const clock = item({ type: "clock_widget" });
    expect(withLiveText(clock, live("Hi"))).toBe(clock);
  });

  test("a reload only adds elements", () => {
    const held = [item({ label: "Mine" })];
    expect(addNewItems(held, [item({ label: "Edited" })])).toBe(held);
    expect(addNewItems(held, [item({ label: "Edited" }), item({ id: RUNNING })]).map((i) => [i.id, i.label])).toEqual([[ITEM, "Mine"], [RUNNING, undefined as unknown as string]]);
  });
});

const RUNNING = "33333333-3333-4333-8333-333333333333";

test("a running timer goes on from what it was sent with; a paused one stands still", () => {
  const at = (timer: OverlayItemLiveState["timer"]) => ({ state: state({ timer }), receivedAt: 1_000 });
  expect(liveTimerMs(at({ ms: 60_000, runningForMs: 5_000 }), false, 11_000)).toBe(45_000);
  expect(liveTimerMs(at({ ms: 60_000, runningForMs: 5_000 }), true, 11_000)).toBe(75_000);
  expect(liveTimerMs(at({ ms: 60_000, runningForMs: 90_000 }), false, 11_000)).toBe(0);
  expect(liveTimerMs(at({ ms: 60_000, runningForMs: null }), false, 99_000)).toBe(60_000);
  expect(liveTimerMs(at(null), false, 0)).toBeNull();
});
