import { describe, expect, test } from "bun:test";
import type { AutoSwitcherStatus } from "@repo/schemas/auto-switcher/auto-switcher";
import { AUTO_SWITCHER_PRESET_THRESHOLDS } from "@repo/schemas/auto-switcher/constants";
import { frozenMarkerPercent, heldNow, cameraOptions, optionsSummary, sceneStrip, switcherView } from "./auto-switcher-view";

const frame = (over: Partial<AutoSwitcherStatus> = {}): AutoSwitcherStatus => ({
  state: "live",
  armed: true,
  override: null,
  selected_session: null,
  streaks: { bitrate: { bad: 0, good: 0 }, rtt: { bad: 0, good: 0 }, loss: { bad: 0, good: 0 } },
  thresholds: AUTO_SWITCHER_PRESET_THRESHOLDS.balanced,
  warning_shown: false,
  latest: null,
  last_switch: null,
  last_error: null,
  offline_since: null,
  auto_stop_deadline: null,
  ...over,
});

const scenes = {
  live: [
    { uuid: "irl", name: "IRL" },
    { uuid: "walk", name: "Walk" },
  ],
  low: null,
  offline: { uuid: "lost", name: "Connection lost" },
};
const brief = (s: ReturnType<typeof sceneStrip>) =>
  s.map((t) => `${t.situation}: ${t.name}${t.onAir ? " (on air)" : ""}`);

describe("sceneStrip", () => {
  test("nothing marked when the scene on air is unknown", () => {
    expect(brief(sceneStrip(scenes, null))).toEqual(["Good connection: IRL", "No connection: Connection lost"]);
  });

  test("without a frame: the first match in the order good, bad, no connection", () => {
    expect(brief(sceneStrip(scenes, { uuid: null, name: "Walk" }))).toEqual([
      "Good connection: Walk (on air)",
      "No connection: Connection lost",
    ]);
    // The same scene name as both bad and no connection: marked once, as bad.
    const same = { live: scenes.live, low: { uuid: "a", name: "BRB" }, offline: { uuid: "b", name: "BRB" } };
    expect(brief(sceneStrip(same, { uuid: null, name: "BRB" })).filter((t) => t.endsWith("(on air)"))).toEqual([
      "Bad connection: BRB (on air)",
    ]);
  });

  test("with a frame the scene's kind decides", () => {
    const same = { live: scenes.live, low: { uuid: "a", name: "BRB" }, offline: { uuid: "b", name: "BRB" } };
    expect(
      brief(sceneStrip(same, { uuid: "b", name: "BRB", kind: "offline" })).filter((t) => t.endsWith("(on air)")),
    ).toEqual(["No connection: BRB (on air)"]);
  });

  test("an unmanaged scene comes first as You picked; the low scene shows when set", () => {
    const withLow = { ...scenes, low: { uuid: "low", name: null } };
    expect(brief(sceneStrip(withLow, { uuid: "brb", name: "Break" }))).toEqual([
      "You picked: Break (on air)",
      "Good connection: IRL",
      "Bad connection: Unnamed scene",
      "No connection: Connection lost",
    ]);
  });
});

describe("switcherView", () => {
  const saved = {
    live_scenes: [{ uuid: "irl", name: "IRL old" }],
    scene_offline_uuid: "lost",
    scene_offline_name: "Lost",
  };
  const obs = [{ sceneUuid: "irl", sceneName: "IRL" }];
  const view = (over: Partial<Parameters<typeof switcherView>[0]>) =>
    switcherView({ status: null, socketConnected: true, now: 0, saved, scenes: obs, currentScene: null, ...over });

  test("uses the saved scenes with OBS's current names", () => {
    expect(brief(view({}).strip)).toEqual(["Good connection: IRL", "No connection: Lost"]);
  });

  test("without a frame, OBS on a scene outside the saved ones shows in the strip but is not called a pause", () => {
    const v = view({ currentScene: "Break" });
    expect(v.line.title).toBe("Waiting for your stream");
    expect(v.goBack).toBe(false);
    expect(brief(v.strip)[0]).toBe("You picked: Break (on air)");
  });

  test("without a frame, on one of its own scenes or unknown: waiting; socket down: no status", () => {
    expect(view({ currentScene: "IRL" }).line.title).toBe("Waiting for your stream");
    expect(view({}).line.title).toBe("Waiting for your stream");
    expect(view({ socketConnected: false, currentScene: "Break" }).line.title).toBe("No live status right now");
    expect(view({ currentScene: "IRL" }).goBack).toBe(false);
  });

  test("without a frame a saved hold shows, under OBS's name and without Go back, until it expires", () => {
    const hold = { ...saved, override_scene_uuid: "irl", override_expires_at: new Date(60_000).toISOString() };
    const on = view({ saved: hold, currentScene: "Break" });
    expect(on.line.kind).toBe("hold");
    expect(on.goBack).toBe(false);
    expect(view({ saved: hold, currentScene: "Break", now: 61_000 }).line.kind).toBe("idle");
  });

  test("with a frame, Go back only after an unmanaged scene", () => {
    const paused = (reason: string) =>
      view({
        status: frame({
          state: "paused",
          mode: "paused",
          pause_reason: reason,
          actual_scene: { uuid: "x", name: "Chat", kind: "other" },
        }),
      });
    expect(paused("unmanaged_scene").goBack).toBe(true);
    expect(paused("unmanaged_scene").line.title).toBe("Paused, you picked the scene Chat");
    expect(paused("manual_change").goBack).toBe(false);
  });
});

describe("heldNow", () => {
  const hold = { override_scene_uuid: "brb", override_expires_at: null };
  test("a frame decides, unless this page just acted", () => {
    expect(heldNow({ status: frame(), row: hold, now: 60_000, actedAt: 0 })).toBe(false);
    expect(heldNow({ status: frame(), row: hold, now: 60_000, actedAt: 55_000 })).toBe(true);
  });

  test("without a frame the saved row decides; an expired hold is no hold; nothing known is null", () => {
    expect(heldNow({ status: null, row: hold, now: 0, actedAt: 0 })).toBe(true);
    expect(
      heldNow({
        status: null,
        row: { override_scene_uuid: "brb", override_expires_at: new Date(1000).toISOString() },
        now: 2000,
        actedAt: 0,
      }),
    ).toBe(false);
    expect(heldNow({ status: null, row: null, now: 0, actedAt: 0 })).toBeNull();
  });
});

describe("cameraOptions", () => {
  const front = { id: "k1", label: "Camera", stream_key_prefix: "a3f9c2e1" };
  const back = { id: "k2", label: "Camera", stream_key_prefix: "b4e8d3f2" };
  const none = { id: null, label: null };

  test("two cameras with one name can be told apart", () => {
    expect(cameraOptions([front, { ...back, label: "Back" }], none).map(({ label }) => label)).toEqual(["Camera", "Back"]);
    expect(cameraOptions([front, back], none).map(({ label }) => label)).toEqual(["Camera (a3f9c2e1…)", "Camera (b4e8d3f2…)"]);
  });

  test("the saved camera is always in the list, once", () => {
    expect(cameraOptions([front], { id: "k1", label: "Old name" })).toEqual([{ id: "k1", label: "Camera" }]);
    expect(cameraOptions([], { id: "k1", label: "Camera" })).toEqual([{ id: "k1", label: "Camera" }]);
  });
});

describe("optionsSummary", () => {
  const off = {
    log_events_enabled: false,
    chat_notices_enabled: false,
    warning_source_enabled: false,
    auto_stop_enabled: false,
    pinned_stream_key_label: null,
  };
  test("says what is on and what is off", () => {
    expect(optionsSummary({ ...off, log_events_enabled: true })).toBe(
      "Event log on. Chat messages, warning and auto stop off.",
    );
    expect(optionsSummary(off)).toBe("Event log, chat messages, warning and auto stop off.");
    expect(
      optionsSummary({ ...off, chat_notices_enabled: true, auto_stop_enabled: true, pinned_stream_key_label: "Cam 1" }),
    ).toBe("Chat messages and auto stop on. Event log and warning off. Watches only Cam 1.");
  });
});

test("frozen marker sits on a 0 to 12 s line and stays at the end beyond it", () => {
  expect(frozenMarkerPercent(3)).toBe(25);
  expect(frozenMarkerPercent(12)).toBe(100);
  expect(frozenMarkerPercent(40)).toBe(100);
});
