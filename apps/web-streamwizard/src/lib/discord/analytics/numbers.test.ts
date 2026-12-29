import { describe, expect, test } from "bun:test";
import type { AnalyticsDay } from "@repo/supabase/queries/discord/servers/analytics";
import { changeOf, compareLive, dayPoints, gapsNote, headline, hourPoints, liveSentence, TIME_WORDS, todaySentence, totalsOf, voiceTime } from "./numbers";
import { addDays, ANALYTICS_RANGES, analyticsRange, analyticsView, dayIn, longDay, periodOf, shortDay, TODAY } from "./periods";

const DAY = 86_400;
const row = (day: string, values: Partial<AnalyticsDay> = {}): AnalyticsDay => ({
  day,
  messages: 0,
  reactions: 0,
  voice_seconds: 0,
  joins: 0,
  leaves: 0,
  members: null,
  counted_seconds: DAY,
  read_seconds: 0,
  live_seconds: 0,
  live_read_seconds: 0,
  live_messages: 0,
  live_voice_seconds: 0,
  left_early: 0,
  replies: 0,
  files: 0,
  thread_messages: 0,
  voice_peak: 0,
  boosts: null,
  active_members: null,
  ...values,
});
const totals = (messages: number, voice_seconds = 0) => ({ messages, voice_seconds, joins: 0 });
const month = analyticsRange("30d");

describe("periods", () => {
  test("a range is one of ours, or 30 days", () => {
    expect(ANALYTICS_RANGES.map(({ key }) => analyticsRange(key).days)).toEqual([7, 30, 90]);
    for (const wrong of [undefined, "all", ["7d"], 7]) expect(analyticsRange(wrong)).toBe(month);
    expect([analyticsView("today"), analyticsView("7d").key, analyticsView("nope")]).toEqual([TODAY, "7d", month]);
  });

  test("ends yesterday on the clock of the server, with as many days before it", () => {
    const now = new Date("2027-03-08T23:30:00Z");
    expect(periodOf(analyticsRange("7d"), "UTC", now)).toEqual({ before: "2027-02-22", from: "2027-03-01", to: "2027-03-07", today: "2027-03-08" });
    expect(periodOf(analyticsRange("7d"), "Europe/Amsterdam", now)).toMatchObject({ from: "2027-03-02", to: "2027-03-08", today: "2027-03-09" });
    expect(dayIn("America/New_York", new Date("2027-01-01T03:00:00Z"))).toBe("2026-12-31");
  });

  test("goes over the end of a month and a changing clock", () => {
    expect(addDays("2027-02-28", 1)).toBe("2027-03-01");
    expect(addDays("2027-03-29", -2)).toBe("2027-03-27");
    expect([shortDay("2027-03-01"), longDay("2027-03-01")]).toEqual(["1 Mar", "Monday 1 March"]);
  });
});

describe("dayPoints", () => {
  const rows = [row("2027-03-01", { messages: 5, live_seconds: 60 }), row("2027-03-03", { counted_seconds: 1000 })];
  const points = dayPoints(rows, { from: "2027-03-01", to: "2027-03-04" });

  test("has every day, and says which ones weren't counted", () => {
    expect(points.map(({ day, counted, live }) => [day, counted, live])).toEqual([
      ["2027-03-01", "all", true],
      ["2027-03-02", "not", false],
      ["2027-03-03", "partly", false],
      ["2027-03-04", "not", false],
    ]);
    expect(totalsOf(rows).messages).toBe(5);
  });

  test("a day that was read back has all of its messages, and nobody counted the rest", () => {
    const [read, both] = dayPoints(
      [row("2027-03-01", { counted_seconds: 0, read_seconds: DAY, live_read_seconds: 60 }), row("2027-03-02", { counted_seconds: DAY / 2, read_seconds: DAY / 2 })],
      { from: "2027-03-01", to: "2027-03-02" },
    );
    expect(read).toMatchObject({ counted: "all", readBack: true, live: true });
    expect(both).toMatchObject({ counted: "all", readBack: false });
    expect(gapsNote([read!, both!], "2027-02-01")).toBeNull();
  });

  test("the gaps are told, but not the start on the first day", () => {
    expect(gapsNote(points, "2027-03-01")).toContain("on 3 of these days");
    expect(gapsNote(points, "2027-03-03")).toContain("all of 4 Mar");
    expect(gapsNote(points, "2027-03-04")).toBeNull();
  });
});

describe("changeOf", () => {
  test("says it in words", () => {
    expect(changeOf(112, 100)).toEqual({ direction: "up", text: "12% more" });
    expect(changeOf(88, 100)).toEqual({ direction: "down", text: "12% fewer" });
    expect(changeOf(88, 100, TIME_WORDS)?.text).toBe("12% less");
    expect(changeOf(101, 100)?.direction).toBe("same");
    expect(changeOf(400, 100)?.text).toBe("4 times as many");
    expect(changeOf(400, 100, TIME_WORDS)?.text).toBe("4 times as much");
    expect(changeOf(3, 0)?.text).toBe("none before");
  });

  test("says nothing without something to compare with", () => {
    expect(changeOf(5, null)).toBeNull();
    expect(changeOf(0, 0)).toBeNull();
  });
});

test("the headline is a whole sentence whatever happened", () => {
  const say = (now: ReturnType<typeof totals>, before: ReturnType<typeof totals> | null, range: typeof month) => headline(now, now, before, range);
  expect(say(totals(112), totals(100), month)).toBe("Your server got busier: 12% more messages than the 30 days before.");
  expect(say(totals(50), totals(100), month)).toBe("Your server got quieter: 50% fewer messages than the 30 days before.");
  expect(say(totals(500), totals(100), month)).toBe("Your server got busier: 5 times as many messages as in the 30 days before.");
  expect(say(totals(100), totals(100), month)).toBe("Your server is about as busy as the 30 days before.");
  expect(say(totals(1), null, month)).toBe("People sent 1 message in the last 30 days.");
  expect(say(totals(1200), totals(0), month)).toBe("People sent 1,200 messages in the last 30 days.");
  expect(say(totals(0), totals(9), month)).toContain("Nobody wrote or talked");
  // Today is in the total, and never in what is compared.
  expect(headline(totals(130), totals(100), totals(100), month)).toBe("Your server is about as busy as the 30 days before.");
  expect(headline(totals(130), totals(100), null, month)).toBe("People sent 130 messages in the last 30 days.");
});

test("today has every hour, and a sentence", () => {
  const hours = hourPoints([{ hour: 20, messages: 5, voice_seconds: 60 }]);
  expect([hours.length, hours[20], hours[3]]).toEqual([24, { hour: 20, messages: 5, voice_seconds: 60 }, { hour: 3, messages: 0, voice_seconds: 0 }]);
  expect(todaySentence({ messages: 1, voice_seconds: 0, joins: 2 })).toBe("Today so far: 1 message, 0 min in voice and 2 new members.");
  expect(todaySentence(totals(0))).toBe("Nothing happened yet today.");
});

test("voiceTime", () => {
  expect([0, 2700, 3600, 12_000, 460_800].map(voiceTime)).toEqual(["0 min", "45 min", "1 h", "3 h 20 min", "128 h"]);
});

describe("with and without a stream", () => {
  test("compares per hour, not per day", () => {
    const comparison = compareLive([row("2027-03-01", { messages: 100, live_messages: 60, live_seconds: 2 * 3600, counted_seconds: 10 * 3600, voice_seconds: 36_000, live_voice_seconds: 21_600 })]);
    expect(comparison).toEqual({ messages: { live: 30, offline: 5 }, talking: { live: 3, offline: 0.5 } });
    expect(liveSentence(comparison!)).toBe("While you're live, people write 6 times as much.");
  });

  test("days that were read back say something about messages, and nothing about voice", () => {
    const read = row("2027-03-01", { messages: 100, live_messages: 60, counted_seconds: 0, read_seconds: 10 * 3600, live_read_seconds: 2 * 3600 });
    expect(compareLive([read])).toEqual({ messages: { live: 30, offline: 5 }, talking: null });
    const counted = row("2027-03-02", { live_seconds: 3600, counted_seconds: 2 * 3600, live_voice_seconds: 7200, voice_seconds: 10_800 });
    expect(compareLive([read, counted])).toMatchObject({ talking: { live: 2, offline: 1 } });
  });

  test("waits until there is an hour of both", () => {
    expect(compareLive([row("2027-03-01", { live_seconds: 600 })])).toBeNull();
    expect(compareLive([])).toBeNull();
  });

  test("has a sentence for every outcome", () => {
    const say = (live: number, offline: number) => liveSentence({ messages: { live, offline }, talking: { live: 0, offline: 0 } });
    expect([say(15, 10), say(10, 10), say(5, 10), say(5, 0), say(0, 0)]).toEqual([
      "While you're live, people write 50% more.",
      "People write as much when you're live as when you're not.",
      "People write more when you're not live. Your viewers may be in your Twitch chat then.",
      "People only write while you're live.",
      "Nobody wrote anything, live or not.",
    ]);
  });
});
