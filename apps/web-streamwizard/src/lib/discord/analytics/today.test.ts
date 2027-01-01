import { expect, test } from "bun:test";
import { hourPoints } from "./numbers";
import { lastHour, todayPoint, withToday } from "./today";

const channel = (channel_id: string, messages: number, messages_before = 0) => ({ channel_id, messages, reactions: 0, voice_seconds: 60, messages_before, voice_seconds_before: 0 });

test("a channel has today in its number, and is compared without it", () => {
  const shown = withToday([channel("1", 10, 5)], [channel("1", 3, 99), channel("2", 4, 99)]);
  expect(shown).toMatchObject([
    { channel_id: "1", messages: 13, voice_seconds: 120, messages_before: 5, whole: { messages: 10, voice: 60 } },
    { channel_id: "2", messages: 4, messages_before: 0, whole: { messages: 0, voice: 0 } },
  ]);
});

test("today is never a whole day, also before anything happened", () => {
  expect(todayPoint(null, "2027-03-08")).toMatchObject({ day: "2027-03-08", messages: 0, counted: "today" });
});

test("the line of today stops at the hour it is now", () => {
  const at = (time: string) => new Date(`2027-03-01T${time}Z`);
  const quiet = hourPoints([]);
  expect(lastHour(quiet, "2027-03-01", "Europe/Amsterdam", at("08:30:00"))).toBe(9);
  expect(lastHour(quiet, "2027-03-01", "Europe/Amsterdam", at("23:30:00"))).toBe(23);
  expect(lastHour(quiet, "2027-03-02", "Europe/Amsterdam", at("23:30:00"))).toBe(0);
  expect(lastHour(hourPoints([{ hour: 10, messages: 1, voice_seconds: 0 }]), "2027-03-01", "Europe/Amsterdam", at("08:30:00"))).toBe(10);
});
