import { describe, expect, test } from "bun:test";
import { autoSwitcherDecisionPoint } from "../auto-switcher-metrics";
import { liveApiErrorPoint } from "../live-api-metrics";
import { liveEventsFlux, liveFeedStateFlux, liveWindowsFlux, LIVE_INGEST_FIELDS } from "./live-diagnostics-queries";

const USER = "4f1b6a52-6a43-4b8e-9d0e-000000000001";
const RANGE = { fromMs: Date.UTC(2026, 11, 18, 10), toMs: Date.UTC(2026, 11, 18, 11) };

describe("live diagnostics Flux", () => {
  test("only a UUID user and a finite, ordered range reach the query", () => {
    for (const bad of [`${USER}" or true or "`, "x", "", USER.slice(1)]) {
      expect(() => liveFeedStateFlux(bad, RANGE)).toThrow("Invalid user id");
    }
    for (const range of [{ fromMs: NaN, toMs: 1 }, { fromMs: 0, toMs: Infinity }, { fromMs: 5, toMs: 5 }]) {
      expect(() => liveEventsFlux("live_api_error", USER, range, false)).toThrow("Invalid range");
    }
  });

  test("absolute bounds and the user filter", () => {
    const flux = liveWindowsFlux("ingest_stream", USER, RANGE, LIVE_INGEST_FIELDS, "mean");
    expect(flux).toContain('from(bucket: "ingest-nodes") |> range(start: time(v: "2026-12-18T10:00:00.000Z"), stop: time(v: "2026-12-18T11:00:00.001Z"))');
    expect(flux).toContain(`r._measurement == "ingest_stream" and r.user_id == "${USER}"`);
    expect(flux).toContain("aggregateWindow(every: 10s, fn: mean");
    expect(flux).not.toContain("difference");
  });

  test("obs_output reads obs-nodes; counters become per-window increases", () => {
    const flux = liveWindowsFlux("obs_output", USER, RANGE, ["dropped_frames"], "sum", true);
    expect(flux).toContain('from(bucket: "obs-nodes")');
    expect(flux).toContain("difference(nonNegative: true)");
  });

  test("decisions come from auto-switcher, API errors from rest-api", () => {
    expect(liveEventsFlux("auto_switcher_decision", USER, RANGE, true)).toContain('from(bucket: "auto-switcher")');
    expect(liveEventsFlux("live_api_error", USER, RANGE, false)).toContain('from(bucket: "rest-api")');
  });
});

describe("points", () => {
  const line = (p: ReturnType<typeof liveApiErrorPoint>) => p.toLineProtocol();

  test("live_api_error: codes only", () => {
    const p = liveApiErrorPoint({ userId: USER, action: "create", reason: "invalid_key", status: 403 }).timestamp(1);
    expect(line(p)).toBe(`live_api_error,action=create,reason=invalid_key,status=403,user_id=${USER} count=1i 1`);
  });

  test("auto_switcher_decision: tags, string fields when present, time = at", () => {
    const p = autoSwitcherDecisionPoint({
      userId: USER,
      at: 1_766_000_000_000,
      outcome: "failed",
      reason: "low_bitrate",
      fromScene: "Live",
      toScene: "BRB",
      detail: null,
      error: "timeout",
      sessionId: "s1",
    });
    expect(line(p)).toBe(
      `auto_switcher_decision,outcome=failed,reason=low_bitrate,user_id=${USER} count=1i,error="timeout",from_scene="Live",session_id="s1",to_scene="BRB" 1766000000000000000`, // ns by default; the write API converts to its ms
    );
  });
});
