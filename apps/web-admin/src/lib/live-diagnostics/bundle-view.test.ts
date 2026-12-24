import { describe, expect, test } from "bun:test";
import type { LiveDiagnosticsFile } from "@repo/supabase/queries/live/diagnostics";
import { composeBundle, listedFiles } from "./bundle-view";
import { MAX_PHONE_EVENTS } from "./phone-events";
import type { ServerSideData } from "./server-side";

const T = Date.UTC(2026, 11, 18, 2, 0, 0);
const file = (name: string, kind: string, from_ms: number | null, to_ms: number | null): LiveDiagnosticsFile => ({ name, kind, size_bytes: 10, from_ms, to_ms });
const files = [
  file("event-log.txt.gz", "event-log", T - 60_000, T),
  file("exit-reasons.txt.gz", "exit-reasons", T + 600_000, T + 600_000),
  file("crashes.txt.gz", "crash", T - 30 * 86_400_000, T - 29 * 86_400_000),
];
const server: ServerSideData = {
  range: { fromMs: T - 660_000, toMs: T + 1_200_000, capped: false, clamped: false },
  sessions: [],
  ingest: [{ time: new Date(T - 30_000).toISOString(), kbps: 4000 }],
  obsOutput: [],
  events: [{ timeMs: T - 20_000, kind: "switch", title: "Switch skipped: A to B", detail: null, problem: true, tag: "switch:skipped", sessionId: null }],
  eventsCut: 7,
  tagCounts: { "switch:skipped": 8 },
  feed: [],
  failedEventSources: [],
};
// The phone is UTC+1: its last line, 03:00:00.000, is T.
const eventLog = ["02:59:00.000 stream: live", "02:59:30.000 heat: status 1", "03:00:00.000 sender error: closed"].join("\n");
const exits = ["2026-12-18 02:59:10 crash, importance 100, status 0", "2026-11-01 10:00:00 crash, importance 100, status 0"].join("\n");

describe("composeBundle", () => {
  const view = composeBundle({ files, createdAt: new Date(T + 600_000).toISOString(), server, eventLogText: eventLog, exitText: exits, unreadPhoneFiles: ["exit reasons"] });

  test("the server side goes without its events; they are the timeline", () => {
    expect(Object.keys(view.server!).sort()).toEqual(["failedEventSources", "ingest", "obsOutput", "range", "sessions"]);
    expect(view.timeline.map((i) => [i.source, i.title])).toEqual([
      ["phone", "stream: live"],
      ["switcher", "Switch skipped: A to B"],
      ["phone", "sender error: closed"],
    ]);
  });

  test("counts come from every event (before the cut), crashes only from this time", () => {
    const texts = view.summary.map((i) => i.text);
    expect(texts).toContain("8 switches skipped");
    expect(texts).toContain("1 app crash during this time");
    expect(texts).toContain("1 phone error");
    expect(view.timelineNotes).toEqual(["Couldn't load: the phone's exit reasons. Not on this list.", expect.stringContaining("newest 1000 server events; 7 older")]);
  });

  test("unread phone files are passed on; charts fit the data", () => {
    expect(view.unreadPhoneFiles).toEqual(["exit reasons"]);
    expect(view.marks?.switches).toEqual([{ timeMs: T - 20_000, title: "Switch skipped: A to B", problem: true }]);
    expect(view.marks?.domain).toEqual([T - 40_000, T - 10_000]);
  });

  test("no server side: phone counts only, no marks", () => {
    const v = composeBundle({ files, createdAt: new Date(T).toISOString(), server: null, eventLogText: "", exitText: "", unreadPhoneFiles: [] });
    expect(v.server).toBeNull();
    expect(v.marks).toBeNull();
    expect(v.summary.map((i) => i.text)).toEqual(["No app crashes during this time", "No phone errors"]);
  });

  test("the summary doesn't say \"none\" about what wasn't read", () => {
    const createdAt = new Date(T).toISOString();
    const v = composeBundle({ files, createdAt, server: null, eventLogText: null, exitText: null, unreadPhoneFiles: ["event log", "exit reasons"] });
    expect(v.summary).toEqual([]);
    const partly = { ...server, tagCounts: {}, failedEventSources: ["Scene switches"] };
    const texts = composeBundle({ files, createdAt, server: partly, eventLogText: "", exitText: "", unreadPhoneFiles: [] }).summary.map((i) => i.text);
    expect(texts).toContain("No API errors");
    expect(texts).not.toContain("No skipped switches");
  });

  test("a phone file that wasn't sent is named, and not counted as nothing happened", () => {
    const v = composeBundle({ files: [file("info.txt.gz", "info", T, T)], createdAt: new Date(T).toISOString(), server: null, eventLogText: null, exitText: null, unreadPhoneFiles: [] });
    expect(v.notSent).toEqual(["event log", "exit reasons"]);
    expect(v.summary).toEqual([]);
  });

  test("a stream sent the next morning still counts the crash that ended it, and one before the send", () => {
    const sent = T + 14 * 3_600_000;
    const late = [file("app-log.txt.gz", "app-log", T - 3_600_000, T), file("exit-reasons.txt.gz", "exit-reasons", sent, sent), file("event-log.txt.gz", "event-log", T - 60_000, T)];
    const exitText = ["2026-12-18 03:00:01 crash", "2026-12-18 16:30:00 native crash", "2026-12-17 20:00:00 crash"].map((line) => `${line}, importance 100, status 0`).join("\n");
    const v = composeBundle({ files: late, createdAt: new Date(sent).toISOString(), server: null, eventLogText: eventLog, exitText, unreadPhoneFiles: [] });
    expect(v.summary.map((i) => i.text)).toContain("2 app crashes during this time");
  });

  test(`the timeline keeps the newest ${MAX_PHONE_EVENTS} phone lines and says so`, () => {
    const many = Array.from({ length: MAX_PHONE_EVENTS + 5 }, (_, i) => `02:${String(Math.floor(i / 60) % 60).padStart(2, "0")}:${String(i % 60).padStart(2, "0")}.000 stream: ${i}`).join("\n");
    const v = composeBundle({ files, createdAt: new Date(T).toISOString(), server: null, eventLogText: many, exitText: null, unreadPhoneFiles: [] });
    expect(v.timeline).toHaveLength(MAX_PHONE_EVENTS);
    expect(v.timeline[0]!.title).toBe("stream: 5");
    expect(v.timelineNotes).toEqual(["Couldn't load: what the servers stored. Not on this list.", `Showing the newest ${MAX_PHONE_EVENTS} phone lines; 5 older ones are in the event log file.`]);
  });
});

describe("listedFiles", () => {
  test("a name that isn't a bundle file name never becomes a storage path", () => {
    const names = listedFiles([file("event-log.txt.gz", "event-log", null, null), file("../other/x.txt.gz", "event-log", null, null), file("A.txt.gz", "info", null, null)]).map((f) => f.name);
    expect(names).toEqual(["event-log.txt.gz"]);
  });
});
