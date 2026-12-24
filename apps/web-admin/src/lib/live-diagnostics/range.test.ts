import { describe, expect, test } from "bun:test";
import { RANGE_CAP_MS, RANGE_LOOKBACK_MS, RANGE_PAD_MS, serverRange } from "./range";

const T = Date.UTC(2026, 11, 18, 12);
const SENT = new Date(T).toISOString();
const H = 60 * 60_000;

describe("serverRange", () => {
  test("earliest from_ms to latest to_ms over all files, padded 10 minutes", () => {
    const files = [
      { from_ms: T - 2 * H, to_ms: T - H },
      { from_ms: T - 3 * H, to_ms: T - 30 * 60_000 },
      { from_ms: null, to_ms: null },
    ];
    expect(serverRange(files, SENT)).toEqual({ fromMs: T - 3 * H - RANGE_PAD_MS, toMs: T - 30 * 60_000 + RANGE_PAD_MS, capped: false, clamped: false });
  });

  test("no file times: created_at, padded both ways", () => {
    expect(serverRange([{ from_ms: null, to_ms: null }], SENT)).toEqual({ fromMs: T - RANGE_PAD_MS, toMs: T + RANGE_PAD_MS, capped: false, clamped: false });
    expect(serverRange([], SENT)).toEqual({ fromMs: T - RANGE_PAD_MS, toMs: T + RANGE_PAD_MS, capped: false, clamped: false });
  });

  test("only one side known still gives an ordered range", () => {
    const r = serverRange([{ from_ms: T - H, to_ms: null }], SENT);
    expect(r).toEqual({ fromMs: T - H - RANGE_PAD_MS, toMs: T - H + RANGE_PAD_MS, capped: false, clamped: false });
  });

  test("more than 12 hours: the newest 12 hours", () => {
    const r = serverRange([{ from_ms: T - 48 * H, to_ms: T }], SENT);
    expect(r).toEqual({ fromMs: T + RANGE_PAD_MS - RANGE_CAP_MS, toMs: T + RANGE_PAD_MS, capped: true, clamped: false });
  });

  test("file times from a wrong phone clock are kept to the week before sending", () => {
    // In the future: the end is the send time plus the pad.
    expect(serverRange([{ from_ms: T - H, to_ms: T + 30 * 24 * H }], SENT)).toEqual({ fromMs: T - H - RANGE_PAD_MS, toMs: T + RANGE_PAD_MS, capped: false, clamped: true });
    // Years back: the start is a week before sending.
    const r = serverRange([{ from_ms: 0, to_ms: T - 3 * 24 * H }], SENT);
    expect(r).toMatchObject({ toMs: T - 3 * 24 * H + RANGE_PAD_MS, capped: true, clamped: true });
    expect(r.fromMs).toBeGreaterThanOrEqual(T - RANGE_LOOKBACK_MS);
    // All outside the window: the send time.
    expect(serverRange([{ from_ms: T + 100 * H, to_ms: T + 200 * H }], SENT)).toEqual({ fromMs: T - RANGE_PAD_MS, toMs: T + RANGE_PAD_MS, capped: false, clamped: true });
  });

  test("absurd numbers never reach toISOString(); a bad send time throws", () => {
    const r = serverRange([{ from_ms: -1e20, to_ms: 1e20 }, { from_ms: Number.NaN, to_ms: Infinity }], SENT);
    expect(() => new Date(r.fromMs).toISOString() + new Date(r.toMs).toISOString()).not.toThrow();
    expect(r.clamped).toBe(true);
    expect(() => serverRange([], "not a date")).toThrow();
    expect(() => serverRange([], new Date(8.64e15).toISOString())).toThrow();
  });
});
