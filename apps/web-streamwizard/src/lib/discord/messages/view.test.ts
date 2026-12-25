import { describe, expect, test } from "bun:test";
import { describeNext, describeTimes, type MessageTime, timesOf } from "./view";

const time = (more: Partial<MessageTime> = {}): MessageTime => ({
  id: "t1",
  timing: { everyMinutes: 1440, weekday: 5, date: "2026-11-06", time: "20:00", timeZone: "Europe/Amsterdam" },
  channelId: "1",
  enabled: true,
  deletePrevious: true,
  nextRunAt: "2026-11-06T19:00:00Z",
  lastRunAt: null,
  problems: [],
  ...more,
});
const once = { ...time().timing, everyMinutes: null };

describe("when it goes out", () => {
  test("is the next moment on the clock it was picked on", () => {
    expect(describeNext(time())).toBe("Next one: Fri 6 Nov, 20:00, Amsterdam time");
  });

  test("is off, sent, or given up", () => {
    expect(describeNext(time({ enabled: false, lastRunAt: "2026-11-05T19:00:00Z" }))).toBe("Off");
    const lastRunAt = "2026-11-06T19:00:12Z";
    expect(describeNext(time({ enabled: false, timing: once, lastRunAt }))).toBe("Went out Fri 6 Nov, 20:00, Amsterdam time");
    // A run that failed isn't in lastRunAt.
    expect(describeNext(time({ enabled: false, timing: once, problems: ["The channel is gone."] }))).toBe("It didn't go out, so it's off");
  });

  test("of one that goes out once and is off, still says when it was for", () => {
    expect(describeNext(time({ enabled: false, timing: once }))).toBe("Off. Set for Fri 6 Nov, 20:00, Amsterdam time");
    // It went out before, and got a later moment since.
    expect(describeNext(time({ enabled: false, timing: once, lastRunAt: "2026-11-02T19:00:12Z" }))).toBe("Off. Set for Fri 6 Nov, 20:00, Amsterdam time");
  });

  test("is one line in the list, with only the times that are on", () => {
    const later = time({ nextRunAt: "2026-11-09T19:00:00Z" });
    expect(describeTimes([])).toBeNull();
    expect(describeTimes([time({ enabled: false })])).toBeNull();
    expect(describeTimes([time()])).toBe("Every day at 20:00");
    expect(describeTimes([later, time({ timing: once })])).toBe("Goes out Fri 6 Nov, 20:00, Amsterdam time, and 1 more");
  });
});

test("a time gets its own problems, not those of a role button or another message", () => {
  const schedule = { id: "t1", message_id: "m1", channel_id: "1", every_minutes: 1440, timezone: "UTC", next_run_at: "2026-11-06T19:00:00Z", enabled: true, delete_previous: false, last_run_at: null };
  const problem = (subject_id: string, detail: string, feature = "messages") => ({ feature, subject_id, code: "x", detail });
  const times = timesOf(
    "m1",
    [schedule, { ...schedule, id: "t2", message_id: "m2" }] as never,
    [problem("t1", "Pick another channel."), problem("t2", "No."), problem("500000000000000041", "No."), problem("t1", "No.", "clips")] as never,
  );
  expect(times.map(({ id, problems }) => [id, problems])).toEqual([["t1", ["Pick another channel."]]]);
});
