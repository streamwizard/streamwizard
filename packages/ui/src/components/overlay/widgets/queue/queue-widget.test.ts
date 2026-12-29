import { describe, expect, test } from "bun:test";
import type { OverlayQueue } from "@repo/schemas/viewer-queue";
import { queueWidgetItemConfigSchema } from "../../../../overlay-schemas";
import { EXAMPLE_QUEUE, buildQueueView } from "./queue-view";
import { createDefaultQueueWidgetConfig, normalizeQueueWidgetConfig, type QueueWidgetItemConfig } from "./queue-widget-config";

const EMPTY: OverlayQueue = { open: false, playing: [], next: [], waiting: 0, join: "!join" };
const view = (queue: Partial<OverlayQueue>, cfg: Partial<QueueWidgetItemConfig> = {}) =>
  buildQueueView({ ...EMPTY, ...queue }, { ...createDefaultQueueWidgetConfig(), ...cfg });

describe("when it shows", () => {
  test("hidden while closed and empty, and before it is read", () => {
    expect(view({})).toBeNull();
    expect(buildQueueView(null, createDefaultQueueWidgetConfig())).toBeNull();
  });

  test("an open queue with nobody in it says how to join", () => {
    expect(view({ open: true })).toEqual({ groups: [], joinText: "!join to play", waitingText: "0 waiting" });
  });

  test("a closed one stays as long as somebody plays or waits, and says nothing about joining", () => {
    expect(view({ playing: ["Ann"] })).toMatchObject({ groups: [{ id: "playing", names: ["Ann"] }], joinText: "", waitingText: "" });
    expect(view({ next: ["Bo"], waiting: 1 })).toMatchObject({ groups: [{ id: "next", names: ["Bo"] }], joinText: "", waitingText: "1 waiting" });
  });

  test("hidden when all that is left is switched off", () => {
    expect(view({ playing: ["Ann"] }, { showPlaying: false })).toBeNull();
    expect(view({ open: true }, { showJoin: false, showWaiting: false })).toBeNull();
  });
});

describe("what it says", () => {
  test("shows as many of the next ones as the streamer picked, and counts everybody", () => {
    const shown = view(EXAMPLE_QUEUE, { nextCount: 2 })!;
    expect(shown.groups.map(({ names }) => names.length)).toEqual([3, 2]);
    expect(shown.waitingText).toBe("12 waiting");
  });

  test("a big game ends in how many more there are", () => {
    const playing = Array.from({ length: 13 }, (_, i) => `P${i}`);
    expect(view({ playing })!.groups[0]).toMatchObject({ names: playing.slice(0, 10), more: "+3" });
  });

  test("no command to show when !join is off", () => {
    expect(view({ open: true, join: null })!.joinText).toBe("");
  });

  test("uses the streamer's own words", () => {
    const shown = view(EXAMPLE_QUEUE, { playingLabel: "Speelt nu", joinLabel: "", waitingLabel: "wachten" })!;
    expect([shown.groups[0]!.label, shown.joinText, shown.waitingText]).toEqual(["Speelt nu", "!join", "12 wachten"]);
  });
});

describe("its settings", () => {
  test("an empty row gets the same defaults everywhere", () => {
    expect(normalizeQueueWidgetConfig({})).toEqual(createDefaultQueueWidgetConfig());
    expect(queueWidgetItemConfigSchema.parse({})).toEqual(createDefaultQueueWidgetConfig());
  });

  test("a broken row still draws", () => {
    const cfg = normalizeQueueWidgetConfig({ preset: "poster", nextCount: 99, fontSize: "big", accentColor: "red", playingLabel: "x".repeat(99) });
    expect(cfg).toMatchObject({ preset: "list", nextCount: 10, fontSize: 22, accentColor: "#9e7aff" });
    expect(cfg.playingLabel).toHaveLength(40);
  });
});
