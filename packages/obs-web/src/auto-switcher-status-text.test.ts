import { describe, expect, it, test } from "bun:test";
import type { AutoSwitcherStatus } from "@repo/schemas/auto-switcher/auto-switcher";
import { AUTO_SWITCHER_PRESET_THRESHOLDS } from "@repo/schemas/auto-switcher/constants";
import { errorText, progressText, statusText, statusWithoutFrame, withProgress } from "./auto-switcher-status-text";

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

const going = (toward: "fallback" | "offline" | "recover" | null, elapsed_ms = 0, needed_ms = 4_000) => ({
  state: "live" as const,
  progress: { toward, elapsed_ms, needed_ms },
});

test("countdown to the next switch", () => {
  expect(progressText(null)).toBeNull();
  expect(progressText(going(null, 0, 0))).toBeNull();
  expect(progressText(going("fallback", 2_400))).toEqual({ text: "OBS switches scene in 2 s.", percent: 60 });
  expect(progressText({ ...going("recover", 9_000, 6_000), state: "offline" })).toEqual({
    text: "Back to live in 1 s.",
    percent: 100,
  });
  // Nothing comes in: no new frames, the time runs on. Bad samples do come with frames.
  expect(progressText(going("offline", 1_000, 9_000), 3_000)?.text).toBe("OBS switches scene in 5 s.");
  expect(progressText(going("fallback", 1_000), 3_000)?.text).toBe("OBS switches scene in 3 s.");
  expect(progressText({ ...going("fallback", 1_000), state: "startup" })).toBeNull();
  // The connection is still bad: the way back has not begun.
  expect(progressText({ ...going("recover", 0, 6_000), state: "degraded" })).toBeNull();
  expect(progressText({ ...going("recover", 0, 4_000), state: "startup" })?.text).toBe("Back to live in 4 s.");
});

test("live but heading for a switch is not called good", () => {
  expect(at(going("offline", 1_000)).title).toBe("No picture coming in");
  expect(at(going("fallback", 1_000)).title).toBe("Bad connection");
  expect(at(going(null)).title).toBe("Live");
});

describe("withProgress, for a status without the new fields", () => {
  const streaks = (bitrate: number, rtt: number, loss: number, side: "bad" | "good") => ({
    bitrate: { bad: 0, good: 0, [side]: bitrate },
    rtt: { bad: 0, good: 0, [side]: rtt },
    loss: { bad: 0, good: 0, [side]: loss },
  });
  const t = {
    ...AUTO_SWITCHER_PRESET_THRESHOLDS.balanced,
    bitrate_trigger_polls: 4,
    rtt_trigger_polls: 4,
    loss_trigger_polls: 3,
    bitrate_recover_polls: 6,
    rtt_recover_polls: 6,
    loss_recover_polls: 8,
  };

  it("live: the signal closest to its limit counts down, and the line is no longer good", () => {
    const s = withProgress({ ...old, thresholds: t, streaks: streaks(1, 0, 2, "bad") });
    expect(s.progress).toEqual({ toward: "fallback", elapsed_ms: 2_000, needed_ms: 3_000 });
    expect(progressText(s)?.text).toBe("OBS switches scene in 1 s.");
    expect(statusText(s, 0).title).toBe("Bad connection");
  });

  it("degraded: goes back when the slowest signal has been good long enough", () => {
    const s = withProgress({ ...old, state: "degraded", thresholds: t, streaks: streaks(20, 5, 5, "good") });
    expect(s.progress).toEqual({ toward: "recover", elapsed_ms: 5_000, needed_ms: 8_000 });
    expect(progressText(s)?.text).toBe("Back to live in 3 s.");
  });

  it("leaves a good connection, other states and the new switcher's status alone", () => {
    const good = { ...old, streaks: streaks(9, 9, 9, "good") };
    expect(withProgress(good)).toBe(good);
    const offline = { ...old, state: "offline" as const };
    expect(withProgress(offline)).toBe(offline);
    const fresh = { ...old, mode: "auto" as const, streaks: streaks(2, 0, 0, "bad") };
    expect(withProgress(fresh)).toBe(fresh);
  });
});

test("without a frame: socket down, a saved hold, or waiting", () => {
  expect(statusWithoutFrame(false, null, 0).title).toBe("No live status right now");
  expect(statusWithoutFrame(true, null, 0).title).toBe("Waiting for your stream");
  expect(statusWithoutFrame(true, { scene: "Lost", expiresAt: null }, 0)).toEqual({
    kind: "hold",
    title: "Holding Lost",
    detail: "The switcher waits until you release it.",
  });
});

describe("errorText", () => {
  const names = (uuid: string) => (uuid === "u1" ? "IRL" : null);
  it("says the known engine errors in plain words", () => {
    expect(errorText("scene missing: u1", names).text).toBe("The scene IRL is gone from OBS. Pick another scene and save.");
    expect(errorText("scene missing: u9", names).text).toBe("A scene is gone from OBS. Pick another scene and save.");
    expect(errorText("obs not running", names).text).toBe("OBS is not running.");
    expect(errorText("no running OBS instance", names).text).toBe("OBS is not running.");
    expect(errorText("warning source missing", names).raw).toBeUndefined();
  });
  it("keeps anything else general, with the raw text apart", () => {
    expect(errorText("rest-api unreachable, retrying", names)).toEqual({
      text: "The last scene switch did not work. Retrying.",
      raw: "rest-api unreachable, retrying",
    });
  });
});
