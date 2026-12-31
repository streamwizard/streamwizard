import { describe, expect, test } from "bun:test";
import type { ChatTimer } from "@repo/supabase/queries/commands/chat-timers";
import { fromTimerDraft, minutesText, timerDraft, timerStatus } from "./timers";

const timer: ChatTimer = {
  id: "a",
  name: "Discord",
  messages: ["Join us"],
  every_minutes: 15,
  min_chat_messages: 5,
  highlight: false,
  enabled: true,
  enabled_at: "2026-12-01T10:00:00Z",
  last_posted_at: null,
  posts: 0,
  messages_missing: null,
  problem: null,
};

test("minutes as people say them", () => {
  expect([1, 15, 60, 90, 120, 1440].map(minutesText)).toEqual(["1 minute", "15 minutes", "1 hour", "1 hour and 30 minutes", "2 hours", "24 hours"]);
});

describe("what a timer does now", () => {
  const at = (time: string) => Date.parse(`2026-12-29T${time}Z`);
  const stream = { startedAt: new Date(at("20:00:00")) };
  const status = (change: Partial<ChatTimer>, now = "20:09:30", live: typeof stream | null = stream) => timerStatus({ ...timer, ...change }, live, at(now))?.text;

  test("in one line, whatever keeps it", () => {
    expect(status({ enabled: false, problem: "x" })).toBeUndefined();
    // What it waited for was in the last stream.
    expect(status({ messages_missing: 3 }, "20:09:30", null)).toBe("Starts when you're live");
    expect(status({})).toBe("Next in about 6 minutes");
    expect(status({}, "20:14:30")).toBe("Next in about 1 minute");
    expect(status({}, "20:15:10")).toBe("Up next");
    expect(status({ messages_missing: 3 }, "20:16:00")).toBe("Waits for 3 more chat messages");
    expect(status({ messages_missing: 1 }, "20:16:00")).toBe("Waits for 1 more chat message");
    expect(status({ every_minutes: 200 })).toBe("Next in about 3 hours");
  });

  test("a problem goes first, also when they aren't live", () => {
    expect(timerStatus({ ...timer, problem: "Slow mode is on" }, null, 0)).toEqual({ text: "Slow mode is on", isProblem: true });
  });
});

describe("the window", () => {
  test("a new one only needs a name and a message", () => {
    const draft = timerDraft(null);
    expect(fromTimerDraft(draft).errors).toEqual({ name: "Give it a name.", messages: { key: 0, text: "Type what the bot says." } });
    expect(fromTimerDraft({ ...draft, name: "Discord", messages: [{ key: 0, text: "Join us" }] }).timer).toEqual({
      name: "Discord",
      messages: ["Join us"],
      every_minutes: 15,
      min_chat_messages: 5,
      highlight: false,
      enabled: true,
    });
  });

  test("names the message that is wrong, and a number that isn't there", () => {
    const messages = [
      { key: 0, text: "Join us" },
      { key: 4, text: "/ban me" },
    ];
    const { errors } = fromTimerDraft({ ...timerDraft(timer), messages, everyMinutes: "", minChatMessages: "" });
    expect(errors?.messages?.key).toBe(4);
    expect(errors?.every_minutes).toContain("between 5 minutes");
    expect(errors?.min_chat_messages).toContain("0 to 1000");
  });

  test("says that half a minute or half a message doesn't work", () => {
    const { errors } = fromTimerDraft({ ...timerDraft(timer), everyMinutes: "7.5", minChatMessages: "2.5" });
    expect(errors).toEqual({ every_minutes: "Pick a whole number of minutes, between 5 minutes and 24 hours.", min_chat_messages: "Pick a whole number from 0 to 1000." });
  });

  test("changes nothing by opening it", () => {
    expect(timer).toMatchObject(fromTimerDraft(timerDraft(timer)).timer!);
  });
});
