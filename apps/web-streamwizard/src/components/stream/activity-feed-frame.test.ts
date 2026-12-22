import { describe, expect, test } from "bun:test";
import { activityEventFromFrame } from "./activity-feed-frame";

const START = "2026-12-08T10:00:00.000Z";
const NOW = Date.parse("2026-12-08T10:02:05.500Z");

describe("activityEventFromFrame", () => {
  test("maps a feed event with its time into the stream", () => {
    const payload = { user_name: "viewer", bits: 100 };
    expect(activityEventFromFrame({ type: "channel.cheer", payload }, START, NOW, "id-1")).toEqual({
      id: "id-1",
      event_type: "channel.cheer",
      event_data: payload,
      created_at: "2026-12-08T10:02:05.500Z",
      offset_seconds: 125,
    });
  });

  test("drops status frames and types the feed doesn't show", () => {
    expect(activityEventFromFrame({ type: "ws:open" }, START, NOW, "x")).toBeNull();
    expect(activityEventFromFrame({ type: "channel.chat.message", payload: {} }, START, NOW, "x")).toBeNull();
    expect(activityEventFromFrame(null, START, NOW, "x")).toBeNull();
    // Only rest-api sees these, and it doesn't send them to ws-server.
    expect(activityEventFromFrame({ type: "stream.online", payload: {} }, START, NOW, "x")).toBeNull();
  });

  test("offset is 0 without a start time or before it", () => {
    expect(activityEventFromFrame({ type: "channel.follow" }, null, NOW, "x")?.offset_seconds).toBe(0);
    expect(activityEventFromFrame({ type: "channel.follow" }, "2026-12-08T11:00:00Z", NOW, "x")?.offset_seconds).toBe(0);
  });
});
