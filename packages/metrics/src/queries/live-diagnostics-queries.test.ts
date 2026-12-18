import { describe, expect, test } from "bun:test";
import { autoSwitcherDecisionPoint } from "../auto-switcher-metrics";
import { liveApiErrorPoint } from "../live-api-metrics";
import {
  liveEventsFlux,
  liveFeedStateFlux,
  liveWindowsFlux,
  LIVE_INGEST_FIELDS,
  toApiError,
  toObsInstanceEvent,
  toSwitchDecision,
  toWindowRow,
} from "./live-diagnostics-queries";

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

// Rows as tableMeta.toObject() hands them over: result/table/_start/_stop
// columns, numbers for numeric columns, tags and string fields as strings,
// a field missing from a pivoted row as null.
describe("row mapping on Influx-shaped rows", () => {
  const meta = { result: "_result", table: 0, _start: "2026-12-18T10:00:00Z", _stop: "2026-12-18T11:00:00Z", _measurement: "x", user_id: USER };

  test("a pivoted decision row", () => {
    const row = { ...meta, _time: "2026-12-18T10:05:00Z", outcome: "skipped", reason: "cooldown", count: 1, from_scene: "Live", to_scene: "BRB", detail: null, error: "", session_id: "s1" };
    expect(toSwitchDecision(row)).toEqual({
      time: "2026-12-18T10:05:00Z",
      outcome: "skipped",
      reason: "cooldown",
      fromScene: "Live",
      toScene: "BRB",
      detail: null,
      error: null,
      sessionId: "s1",
    });
  });

  test("count rows of OBS events and API errors (the _field filter leaves _value = count)", () => {
    expect(toObsInstanceEvent({ ...meta, _time: "t", _field: "count", _value: 1, event: "crash", node_id: "n", instance_id: "i" })).toEqual({ time: "t", event: "crash", reason: null });
    expect(toApiError({ ...meta, _time: "t", _field: "count", _value: 1, action: "renew", reason: "rate_limited", status: "429" })).toEqual({
      time: "t",
      action: "renew",
      reason: "rate_limited",
      status: 429,
    });
  });

  test("a pivoted window row keeps only the asked fields that hold numbers", () => {
    const row = { ...meta, _time: "t", kbps: 4200.5, loss_pct: 0, drop_pct: null, links: "2", feed_state: "live" };
    expect(toWindowRow(row, ["kbps", "loss_pct", "drop_pct", "links", "rtt_ms", "feed_state"])).toEqual({ time: "t", kbps: 4200.5, loss_pct: 0, links: 2 });
  });
});

describe("Flux shape details", () => {
  test("feed states are sorted before last() picks one per window", () => {
    const flux = liveFeedStateFlux(USER, RANGE);
    expect(flux.indexOf('sort(columns: ["_time"])')).toBeLessThan(flux.indexOf("aggregateWindow"));
  });

  test("ingest asks for the percent rates, not packet counts", () => {
    expect(LIVE_INGEST_FIELDS).toContain("loss_pct");
    expect(LIVE_INGEST_FIELDS).toContain("drop_pct");
    expect(LIVE_INGEST_FIELDS as readonly string[]).not.toContain("pkt_recv_loss");
  });
});
