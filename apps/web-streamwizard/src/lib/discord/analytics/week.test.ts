import { expect, test } from "bun:test";
import { channelName, type CountableChannels, isCounted } from "./channels";
import { busiestMoments, momentText, scaleText, scaleTop, usualText, weekMoments } from "./week";

const hour = (weekday: number, at: number, messages: number, counted_seconds = 3600, voice_seconds = 0, read_seconds = 0) => ({ weekday, hour: at, messages, voice_seconds, counted_seconds, read_seconds });

test("an hour is as busy as it usually is, however often it was counted", () => {
  const moments = weekMoments([hour(5, 20, 100, 4 * 3600), hour(6, 20, 50), hour(1, 4, 0), hour(2, 4, 90, 60)], "messages");
  expect(moments.get("5-20")).toMatchObject({ value: 25, level: 3 });
  expect(moments.get("6-20")).toMatchObject({ value: 50, level: 5 });
  expect(moments.get("1-4")).toMatchObject({ value: 0, level: 0 });
  // A minute of counting says nothing about an hour.
  expect(moments.has("2-4")).toBe(false);
  expect(busiestMoments(moments, 5).map(momentText)).toEqual(["Saturday 20:00 to 21:00", "Friday 20:00 to 21:00"]);
});

test("a quiet server doesn't look like a busy one", () => {
  const quiet = weekMoments([hour(1, 20, 1), hour(2, 20, 2)], "messages");
  expect([...quiet.values()].map(({ level }) => level)).toEqual([1, 2]);
  expect(scaleText("messages", scaleTop(quiet.values(), "messages"))).toBe("5 messages an hour");
  expect(scaleText("voice", scaleTop([{ value: 3.5 }], "voice"))).toBe("3.5 people talking");
});

test("for voice it is how many people talk at the same time", () => {
  const moment = weekMoments([hour(7, 23, 0, 3600, 9000)], "voice").get("7-23")!;
  expect([momentText(moment), usualText("voice", moment.value)]).toEqual(["Sunday 23:00 to 00:00", "about 2.5 people talking"]);
  expect([usualText("voice", 1), usualText("messages", 1), usualText("messages", 0), usualText("messages", 0.01), usualText("messages", 45.4)]).toEqual([
    "about 1 person talking",
    "about 1 message",
    "no messages",
    "almost no messages",
    "about 45 messages",
  ]);
});

test("an hour that was read back counts for messages only", () => {
  const hours = [hour(1, 20, 30, 3600, 3600, 2 * 3600), hour(2, 20, 8, 0, 0, 4 * 3600)];
  expect([...weekMoments(hours, "messages").values()].map(({ value }) => value)).toEqual([10, 2]);
  expect([...weekMoments(hours, "voice").values()].map(({ value }) => value)).toEqual([1]);
});

test("a private channel only counts when they want it, and a channel that is gone still has a row", () => {
  const open = { id: "1", name: "#general", group: "", isPrivate: false };
  const mods = { ...open, id: "2", name: "#mods", isPrivate: true };
  expect([isCounted(open, {}), isCounted(mods, {}), isCounted(open, { 1: false }), isCounted(mods, { 2: true })]).toEqual([true, false, false, true]);
  const answer: CountableChannels = { status: "ready", channels: [open] };
  expect([channelName(answer, "1"), channelName(answer, "9"), channelName({ status: "unread", text: "" }, "1")]).toEqual(["#general", "A hidden or deleted channel", "A channel"]);
});
