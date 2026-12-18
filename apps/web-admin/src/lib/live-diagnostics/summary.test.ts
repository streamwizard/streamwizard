import { describe, expect, test } from "bun:test";
import type { ServerEvent } from "./server-events";
import { buildSummary, feedPeriods, formatDuration, switchMarks } from "./summary";

const ev = (timeMs: number, kind: ServerEvent["kind"], tag: string, problem = false): ServerEvent => ({
  timeMs,
  kind,
  title: tag,
  detail: null,
  problem,
  tag: `${kind}:${tag}`,
  sessionId: null,
});

const S = 1000;
const events: ServerEvent[] = [
  ev(0, "session", "start"),
  ev(10 * S, "connection", "connect"),
  ev(20 * S, "feed", "down", true),
  ev(45 * S, "feed", "recovering"),
  ev(50 * S, "connection", "reconnect", true),
  ev(60 * S, "feed", "degraded", true),
  ev(70 * S, "feed", "live"),
  ...[1, 2, 3, 4].map((i) => ev((80 + i) * S, "switch", "skipped", true)),
  ev(90 * S, "switch", "failed", true),
  ev(91 * S, "switch", "done"),
  ev(92 * S, "switch", "skipped_user"),
  ev(95 * S, "api", "error", true),
  ev(96 * S, "obs", "auto_restarted"),
  ev(100 * S, "feed", "down", true),
  ev(110 * S, "session", "end"),
];

describe("feed periods and marks", () => {
  test("a period ends at the next feed state or when the session ends", () => {
    expect(feedPeriods(events, 999 * S)).toEqual([
      { state: "down", fromMs: 20 * S, toMs: 45 * S },
      { state: "degraded", fromMs: 60 * S, toMs: 70 * S },
      { state: "down", fromMs: 100 * S, toMs: 110 * S },
    ]);
  });
  test("a period still open runs to the end of the range", () => {
    expect(feedPeriods([ev(5 * S, "feed", "down", true)], 30 * S)).toEqual([{ state: "down", fromMs: 5 * S, toMs: 30 * S }]);
  });
  test("switch marks carry the event title for the tooltip", () => {
    expect(switchMarks(events).map((m) => [m.title, m.problem])).toEqual([
      ["skipped", true],
      ["skipped", true],
      ["skipped", true],
      ["skipped", true],
      ["failed", true],
      ["done", false],
      ["skipped_user", false],
    ]);
  });
});

describe("buildSummary", () => {
  const feed = feedPeriods(events, 999 * S);
  const phone = [
    { timeMs: 1, text: "sender error: x", problem: true },
    { timeMs: 2, text: "stream: live", problem: false },
  ];

  test("counts from sample data, problems first, every count in words", () => {
    expect(buildSummary({ events, feed, phone, appCrashes: 0 }).map((i) => [i.text, i.problem])).toEqual([
      ["Feed down 2× (35 s)", true],
      ["Feed degraded 1×", true],
      ["1 reconnect", true],
      ["4 switches skipped", true],
      ["1 failed switch", true],
      ["1 API error", true],
      ["1 phone error", true],
      ["No Cloud OBS problems", false],
      ["No app crashes", false],
    ]);
  });

  test("without the server side only the phone counts show", () => {
    expect(buildSummary({ events: null, feed: [], phone: [], appCrashes: 2 }).map((i) => i.text)).toEqual(["2 app crashes", "No phone errors"]);
  });

  test("formatDuration", () => {
    expect([formatDuration(25 * S), formatDuration(185 * S), formatDuration(3720 * S)]).toEqual(["25 s", "3 min 5 s", "1 h 2 min"]);
  });
});
