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
  test("a period ends at the next feed state; a session end does not end it", () => {
    expect(feedPeriods(events, 130 * S)).toEqual([
      { state: "down", fromMs: 20 * S, toMs: 45 * S },
      { state: "degraded", fromMs: 60 * S, toMs: 70 * S },
      { state: "down", fromMs: 100 * S, toMs: 130 * S },
    ]);
  });
  test("a disconnect doesn't end it: down 98 s, disconnect 100 s, reconnect 160 s, live 165 s is 67 s", () => {
    const run = [ev(98 * S, "feed", "down", true), ev(100 * S, "connection", "disconnect"), ev(160 * S, "connection", "reconnect", true), ev(165 * S, "feed", "live")];
    expect(feedPeriods(run, 999 * S)).toEqual([{ state: "down", fromMs: 98 * S, toMs: 165 * S }]);
  });
  test("no feed state after it: the next connect, else the last ingest window, else no length", () => {
    expect(feedPeriods([ev(5 * S, "feed", "down", true), ev(9 * S, "connection", "disconnect"), ev(20 * S, "connection", "connect")], 99 * S)).toEqual([
      { state: "down", fromMs: 5 * S, toMs: 20 * S },
    ]);
    expect(feedPeriods([ev(5 * S, "feed", "down", true)], 30 * S)).toEqual([{ state: "down", fromMs: 5 * S, toMs: 30 * S }]);
    expect(feedPeriods([ev(5 * S, "feed", "down", true)], null)).toEqual([{ state: "down", fromMs: 5 * S, toMs: 5 * S }]);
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
  const feed = feedPeriods(events, 130 * S);
  const phone = [
    { timeMs: 1, text: "sender error: x", problem: true },
    { timeMs: 2, text: "stream: live", problem: false },
  ];

  test("counts from sample data, problems first, every count in words", () => {
    expect(buildSummary({ server: { tagCounts: tagCounts(events), feed }, phone, appCrashes: 0, unread: [] }).map((i) => [i.text, i.problem])).toEqual([
      ["Feed down 2× (55 s)", true],
      ["Feed degraded 1×", true],
      ["1 reconnect", true],
      ["4 switches skipped", true],
      ["1 failed switch", true],
      ["1 API error", true],
      ["1 phone error", true],
      ["No Cloud OBS problems", false],
      ["No app crashes during this time", false],
    ]);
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
