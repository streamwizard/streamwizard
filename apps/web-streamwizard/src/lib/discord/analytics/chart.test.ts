import { expect, test } from "bun:test";
import { timeTicks, uncountedStart } from "./chart";
import type { DayPoint } from "./numbers";

const day = (at: number, changes: Partial<DayPoint> = {}): DayPoint => ({
  day: `2027-03-0${at}`, messages: 10, voice_seconds: 0, reactions: 0, joins: 0, leaves: 0, active_members: null, members: null, live: false, counted: "all", readBack: false, ...changes,
});

test("days nobody counted are not quiet days", () => {
  const points = [day(1, { counted: "not", messages: 0 }), day(2, { readBack: true }), day(3), day(4, { active_members: 3 })];
  expect(uncountedStart(points, "messages")).toEqual({ from: "2027-03-01", to: "2027-03-01" });
  expect(uncountedStart(points, "voice_seconds")).toEqual({ from: "2027-03-01", to: "2027-03-02" });
  expect(uncountedStart(points, "active_members")).toEqual({ from: "2027-03-01", to: "2027-03-03" });
  expect(uncountedStart(points.slice(2), "messages")).toBeNull();
  expect(uncountedStart([day(1, { counted: "not" })], "messages")).toEqual({ from: "2027-03-01", to: "2027-03-01" });
});

test("a scale of time goes up in whole steps", () => {
  const hours = (most: number) => timeTicks(most).map((seconds) => seconds / 3600);
  expect(timeTicks(20)).toEqual([0, 60, 120, 180]);
  expect(hours(5.2 * 3600)).toEqual([0, 2, 4, 6]);
  expect(hours(100 * 3600)).toEqual([0, 48, 96, 144]);
});
