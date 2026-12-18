import { describe, expect, test } from "bun:test";
import { RANGE_CAP_MS, RANGE_PAD_MS, serverRange } from "./range";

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
    expect(serverRange(files, SENT)).toEqual({ fromMs: T - 3 * H - RANGE_PAD_MS, toMs: T - 30 * 60_000 + RANGE_PAD_MS, capped: false });
  });

  test("no file times: created_at, padded both ways", () => {
    expect(serverRange([{ from_ms: null, to_ms: null }], SENT)).toEqual({ fromMs: T - RANGE_PAD_MS, toMs: T + RANGE_PAD_MS, capped: false });
    expect(serverRange([], SENT)).toEqual({ fromMs: T - RANGE_PAD_MS, toMs: T + RANGE_PAD_MS, capped: false });
  });

  test("only one side known still gives an ordered range", () => {
    const r = serverRange([{ from_ms: T - H, to_ms: null }], SENT);
    expect(r).toEqual({ fromMs: T - H - RANGE_PAD_MS, toMs: T - H + RANGE_PAD_MS, capped: false });
  });

  test("more than 12 hours: the newest 12 hours", () => {
    const r = serverRange([{ from_ms: T - 48 * H, to_ms: T }], SENT);
    expect(r).toEqual({ fromMs: T + RANGE_PAD_MS - RANGE_CAP_MS, toMs: T + RANGE_PAD_MS, capped: true });
  });
});
