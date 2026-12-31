import { expect, test } from "bun:test";
import { dueAt, TimerSchema } from "./timers";

const timer = { name: "Discord", messages: ["Join us"], every_minutes: 15, min_chat_messages: 5, highlight: false, enabled: true };
const wrong = (change: object) => TimerSchema.safeParse({ ...timer, ...change }).error?.issues[0]?.message;

test("takes a timer, with its name as a mod would type it", () => {
  expect(TimerSchema.parse({ ...timer, name: "  Discord   link " })).toEqual({ ...timer, name: "Discord link" });
  expect(wrong({ messages: ["Live for {{ event.uptime }} with {{ state.deaths }} deaths"] })).toBeUndefined();
});

test("says what is wrong with one", () => {
  expect(wrong({ name: " " })).toBe("Give it a name.");
  expect(wrong({ messages: ["Hi", " "] })).toBe("Type what the bot says.");
  expect(wrong({ messages: ["/ban somebody"] })).toContain("can't start with /");
  expect(wrong({ messages: Array(11).fill("x") })).toContain("10 messages");
  // Nobody typed something, so there is no name and no value of a viewer.
  for (const path of ["event.name", "viewer.points", "global.random_number"]) expect(wrong({ messages: [`Hi {{ ${path} }}`] })).toContain("doesn't know");
  expect(wrong({ messages: ["Live for {{ event.uptime | a while }}"] })).toContain("as it's typed");
  for (const every_minutes of [4, 4.5, 1441, 1e20, Number.NaN]) expect(wrong({ every_minutes })).toBe("Pick between 5 minutes and 24 hours.");
  expect(wrong({ every_minutes: 7.5 })).toBe("Pick a whole number of minutes, between 5 minutes and 24 hours.");
  for (const min_chat_messages of [-1, 1001, 1e20, Number.NaN]) expect(wrong({ min_chat_messages })).toBe("Pick a number from 0 to 1000.");
  expect(wrong({ min_chat_messages: 7.5 })).toBe("Pick a whole number from 0 to 1000.");
});

test("its minutes count from its last message, or from when it could start", () => {
  const at = (time: string) => `2026-12-29T${time}:00Z`;
  const due = (last_posted_at: string | null, streamStartedAt: Date | null) => new Date(dueAt({ enabled_at: at("10:00"), last_posted_at, every_minutes: 15 }, streamStartedAt)).toISOString().slice(11, 16);
  expect(due(null, null)).toBe("10:15");
  expect(due(null, new Date(at("12:00")))).toBe("12:15");
  expect(due(at("12:30"), new Date(at("12:00")))).toBe("12:45");
  // Its last message was in the stream before this one.
  expect(due(at("09:00"), new Date(at("12:00")))).toBe("12:15");
});
