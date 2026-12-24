import { describe, expect, test } from "bun:test";
import type { LiveDiagnosticsFile } from "@repo/supabase/queries/live/diagnostics";
import { RANGE_CAP_MS, RANGE_LOOKBACK_MS, RANGE_PAD_MS, serverRange } from "./range";

const T = Date.UTC(2026, 11, 18, 12);
const SENT = new Date(T).toISOString();
const H = 60 * 60_000;
const file = (kind: string, from_ms: number | null, to_ms: number | null) => ({ kind, from_ms, to_ms }) as LiveDiagnosticsFile;

describe("serverRange", () => {
  test("earliest from_ms to latest to_ms over all files, padded 10 minutes", () => {
    const files = [
      file("event-log", T - 2 * H, T - H),
      file("event-log", T - 3 * H, T - 30 * 60_000),
      file("event-log", null, null),
    ];
    expect(serverRange(files, SENT)).toEqual({ fromMs: T - 3 * H - RANGE_PAD_MS, toMs: T - 30 * 60_000 + RANGE_PAD_MS, capped: false, clamped: false });
  });

  test("no file times: created_at, padded both ways", () => {
    expect(serverRange([file("event-log", null, null)], SENT)).toEqual({ fromMs: T - RANGE_PAD_MS, toMs: T + RANGE_PAD_MS, capped: false, clamped: false });
    expect(serverRange([], SENT)).toEqual({ fromMs: T - RANGE_PAD_MS, toMs: T + RANGE_PAD_MS, capped: false, clamped: false });
  });

  test("only one side known still gives an ordered range", () => {
    const r = serverRange([file("event-log", T - H, null)], SENT);
    expect(r).toEqual({ fromMs: T - H - RANGE_PAD_MS, toMs: T - H + RANGE_PAD_MS, capped: false, clamped: false });
  });

  test("more than 12 hours: the newest 12 hours", () => {
    const r = serverRange([file("event-log", T - 48 * H, T)], SENT);
    expect(r).toEqual({ fromMs: T + RANGE_PAD_MS - RANGE_CAP_MS, toMs: T + RANGE_PAD_MS, capped: true, clamped: false });
  });

  test("file times from a wrong phone clock are kept to the week before sending", () => {
    // In the future: the end is the send time plus the pad.
    expect(serverRange([file("event-log", T - H, T + 30 * 24 * H)], SENT)).toEqual({ fromMs: T - H - RANGE_PAD_MS, toMs: T + RANGE_PAD_MS, capped: false, clamped: true });
    // Years back: the start is a week before sending.
    const r = serverRange([file("event-log", 0, T - 3 * 24 * H)], SENT);
    expect(r).toMatchObject({ toMs: T - 3 * 24 * H + RANGE_PAD_MS, capped: true, clamped: true });
    expect(r.fromMs).toBeGreaterThanOrEqual(T - RANGE_LOOKBACK_MS);
    // All outside the window: the send time.
    expect(serverRange([file("event-log", T + 100 * H, T + 200 * H)], SENT)).toEqual({ fromMs: T - RANGE_PAD_MS, toMs: T + RANGE_PAD_MS, capped: false, clamped: true });
  });

  // What the phone sends: the logs with the stream's own times, the rest with the time of sending.
  const snapshots = ["info", "exit-reasons", "settings", "phone-state", "networks"].map((kind) => file(kind, T, T));

  test("sent soon after the stream: up to the moment of sending", () => {
    const files = [...snapshots, file("event-log", T - 3 * H, T - H), file("app-log", T - 2 * H, T - H)];
    expect(serverRange(files, SENT)).toEqual({ fromMs: T - 3 * H - RANGE_PAD_MS, toMs: T + RANGE_PAD_MS, capped: false, clamped: false });
  });

  test("sent the next day: the stream's own time, not the 12 hours before sending", () => {
    const [start, end] = [T - 16 * H, T - 14 * H];
    const range = { fromMs: start - RANGE_PAD_MS, toMs: end + RANGE_PAD_MS, capped: false, clamped: false };
    expect(serverRange([...snapshots, file("event-log", start, end)], SENT)).toEqual(range);
    expect(serverRange([...snapshots, file("app-log", start, end)], SENT)).toEqual(range);
    // Logs left out: the crash report.
    expect(serverRange([...snapshots, file("crash", start, end)], SENT)).toEqual(range);
  });

  test("an event log with older streams and a line from this morning: the 12 hours up to the end of the last stream", () => {
    const files = [...snapshots, file("event-log", T - 6 * 24 * H, T - H), file("app-log", T - 16 * H, T - 14 * H)];
    expect(serverRange(files, SENT)).toEqual({ fromMs: T - 26 * H + RANGE_PAD_MS, toMs: T - 14 * H + RANGE_PAD_MS, capped: true, clamped: false });
  });

  test("old crash reports don't stretch the range, and a log from weeks ago doesn't move it", () => {
    const files = [...snapshots, file("event-log", T - 2 * H, T - H), file("crash", T - 60 * 24 * H, T - 40 * 24 * H)];
    expect(serverRange(files, SENT)).toEqual({ fromMs: T - 2 * H - RANGE_PAD_MS, toMs: T + RANGE_PAD_MS, capped: false, clamped: false });
    expect(serverRange([...files, file("app-log", null, T - 20 * 24 * H)], SENT).toMs).toBe(T + RANGE_PAD_MS);
  });

  test("absurd numbers never reach toISOString(); a bad send time throws", () => {
    const r = serverRange([file("event-log", -1e20, 1e20), file("event-log", Number.NaN, Infinity)], SENT);
    expect(() => new Date(r.fromMs).toISOString() + new Date(r.toMs).toISOString()).not.toThrow();
    expect(r.clamped).toBe(true);
    expect(() => serverRange([], "not a date")).toThrow();
    expect(() => serverRange([], new Date(8.64e15).toISOString())).toThrow();
  });
});
