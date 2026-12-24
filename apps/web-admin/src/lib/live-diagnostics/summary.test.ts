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

/** 10 s windows from `from` (s) on, one per state. */
const windows = (from: number, ...states: string[]) => states.map((state, i) => ({ time: new Date((from + 10 * i) * S).toISOString(), state }));

describe("feed periods and marks", () => {
  test("a period ends at the next window with another state, or with the last window", () => {
    expect(feedPeriods([...windows(0, "live", "live", "down", "down", "recovering", "live", "degraded", "live", "down")], [])).toEqual([
      { state: "down", fromMs: 20 * S, toMs: 40 * S },
      { state: "degraded", fromMs: 60 * S, toMs: 70 * S },
      { state: "down", fromMs: 80 * S, toMs: 90 * S },
    ]);
    expect(feedPeriods(windows(0, "degraded", "down", "live"), []).map((p) => [p.state, p.toMs - p.fromMs])).toEqual([["degraded", 10 * S], ["down", 10 * S]]);
  });

  test("a stream that ended while the feed was down: not down until the next stream", () => {
    const run = [...windows(0, "live", "down", "down"), ...windows(7200, "live", "live")];
    const next = [ev(28 * S, "connection", "disconnect"), ev(29 * S, "session", "end"), ev(7195 * S, "session", "start"), ev(7196 * S, "connection", "connect")];
    expect(feedPeriods(run, next)).toEqual([{ state: "down", fromMs: 10 * S, toMs: 30 * S }]);
    // The next stream starting down is a period of its own.
    expect(feedPeriods([...windows(0, "down"), ...windows(7200, "down")], next)).toHaveLength(2);
  });

  test("the phone came back to the same live session: down all along", () => {
    const run = [...windows(90, "down"), ...windows(160, "live")];
    const back = [ev(98 * S, "connection", "disconnect"), ev(158 * S, "connection", "reconnect", true)];
    expect(feedPeriods(run, back)).toEqual([{ state: "down", fromMs: 90 * S, toMs: 160 * S }]);
  });

  test("a window or two without data doesn't end it", () => {
    expect(feedPeriods([...windows(0, "down"), ...windows(30, "live")], [])).toEqual([{ state: "down", fromMs: 0, toMs: 30 * S }]);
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

const tagCounts = (list: ServerEvent[]) => {
  const counts: Record<string, number> = {};
  for (const e of list) counts[e.tag] = (counts[e.tag] ?? 0) + 1;
  return counts;
};

describe("buildSummary", () => {
  const feed = feedPeriods([...windows(20, "down", "down", "degraded", "live"), ...windows(60, "down")], events);
  const phone = [
    { timeMs: 1, text: "sender error: x", problem: true },
    { timeMs: 2, text: "stream: live", problem: false },
  ];

  test("counts from sample data, problems first, every count in words", () => {
    expect(buildSummary({ server: { tagCounts: tagCounts(events), feed }, phone, appCrashes: 0, unread: [] }).map((i) => [i.text, i.problem])).toEqual([
      ["Feed down 2× (about 30 s)", true],
      ["Feed degraded 1×", true],
      ["1 reconnect", true],
      ["4 switches skipped", true],
      ["1 failed switch", true],
      ["1 API error", true],
      ["1 phone error", true],
      ["No revoked sessions", false],
      ["No Cloud OBS problems", false],
      ["No app crashes during this time", false],
    ]);
  });

  test("a revoked session is counted", () => {
    const items = buildSummary({ server: { tagCounts: { "session:revoked": 1 }, feed: [] }, phone: [], appCrashes: 0, unread: [] });
    expect(items[0]).toMatchObject({ text: "1 session revoked", problem: true });
  });

  test("without the server side only the phone counts show", () => {
    expect(buildSummary({ server: null, phone: [], appCrashes: 2, unread: [] }).map((i) => i.text)).toEqual(["2 app crashes during this time", "No phone errors"]);
  });

  test("a source that wasn't read says nothing, unless something was counted", () => {
    const server = { tagCounts: { "connection:reconnect": 1 }, feed: [] };
    const unread = ["Sessions", "Feed state", "Scene switches", "OBS events", "API errors", "event log", "exit reasons"];
    expect(buildSummary({ server, phone: [], appCrashes: 0, unread }).map((i) => i.text)).toEqual(["1 reconnect"]);
    expect(buildSummary({ server, phone: [], appCrashes: 0, unread: ["Feed state", "event log"] }).map((i) => i.text)).toEqual([
      "1 reconnect",
      "No revoked sessions",
      "No skipped switches",
      "No failed switches",
      "No API errors",
      "No Cloud OBS problems",
      "No app crashes during this time",
    ]);
  });

  test("formatDuration", () => {
    expect([formatDuration(25 * S), formatDuration(185 * S), formatDuration(3720 * S)]).toEqual(["25 s", "3 min 5 s", "1 h 2 min"]);
  });
});
