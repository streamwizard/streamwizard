import { describe, expect, test } from "bun:test";
import type { AutoSwitcherStatus } from "@repo/schemas/auto-switcher/auto-switcher";
import { AUTO_SWITCHER_PRESET_THRESHOLDS } from "@repo/schemas/auto-switcher/constants";
import { frozenMarkerPercent, optionsSummary, progressText, sceneStrip, statusText } from "./auto-switcher-status-text";

// An old-style status: none of the new optional fields.
const old: AutoSwitcherStatus = {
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
};
const at = (over: Partial<AutoSwitcherStatus>) => statusText({ ...old, ...over }, 0);

test("every state has a line, also without the new fields", () => {
  const titles = (
    ["idle", "startup", "live", "degraded", "offline", "blind", "privacy", "paused", "override"] as const
  ).map((state) => at({ state }).title);
  expect(titles).toEqual([
    "Waiting for your stream",
    "Starting up",
    "Live",
    "Bad connection",
    "Connection lost",
    "No stats coming in",
    "Privacy scene on",
    "Paused",
    "Holding a scene",
  ]);
});

test("paused says why", () => {
  expect(
    at({
      state: "paused",
      mode: "paused",
      pause_reason: "unmanaged_scene",
      actual_scene: { uuid: "x", name: "Chat", kind: "other" },
    }),
  ).toEqual({
    kind: "paused",
    title: "Paused, you picked the scene Chat",
    detail: "It starts again when you go to one of its own scenes.",
  });
  expect(at({ state: "paused", mode: "paused", pause_reason: "manual_change" })).toEqual({
    kind: "paused",
    title: "You changed the scene yourself",
    detail: "It stays until your connection changes.",
  });
});

test("hold shows the time left", () => {
  const line = at({
    state: "override",
    mode: "hold",
    override: { scene_uuid: "b", scene_name: "BRB", expires_at: new Date(90_000).toISOString() },
  });
  expect(line).toEqual({ kind: "hold", title: "Holding BRB", detail: "The switcher takes over again in 1m 30s." });
});

test("modes without a stream", () => {
  expect(at({ mode: "obs_unavailable", state: "idle" }).kind).toBe("obs_unavailable");
  expect(at({ mode: "unconfigured", state: "idle" }).kind).toBe("unconfigured");
});

test("progress toward the next switch", () => {
  expect(progressText(undefined)).toBeNull();
  expect(progressText({ toward: null, elapsed_ms: 0, needed_ms: 0 })).toBeNull();
  expect(progressText({ toward: "fallback", elapsed_ms: 2_400, needed_ms: 4_000 })).toEqual({
    text: "Bad connection for 2 of 4 s. Then OBS switches away.",
    percent: 60,
  });
  expect(progressText({ toward: "recover", elapsed_ms: 9_000, needed_ms: 6_000 })?.percent).toBe(100);
});

describe("sceneStrip", () => {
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

  test("nothing marked when the scene on air is unknown", () => {
    expect(brief(sceneStrip(scenes, null))).toEqual(["Good connection: IRL", "No connection: Connection lost"]);
  });

  test("marks the scene on air, by uuid or by name", () => {
    expect(brief(sceneStrip(scenes, { uuid: "lost", name: "x" }))).toEqual([
      "Good connection: IRL",
      "No connection: Connection lost (on air)",
    ]);
    expect(brief(sceneStrip(scenes, { uuid: null, name: "Walk" }))).toEqual([
      "Good connection: Walk (on air)",
      "No connection: Connection lost",
    ]);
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
