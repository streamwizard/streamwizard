import { describe, expect, it } from "bun:test";
import { lateText, minutesLate, scheduleCheckMs, scheduleNotice } from "@/lib/cms/publish/schedule-notice";

const AT = "2026-11-03T09:00:00+00:00";
const after = (minutes: number) => Date.parse(AT) + minutes * 60_000;
const scheduled = { status: "scheduled", publish_at: AT, schedule_error: null };
const failed = { status: "draft", publish_at: null, schedule_error: "no_author" };

describe("scheduleNotice", () => {
  it("says nothing while a post is on time", () => {
    expect(scheduleNotice(scheduled, null, after(-60))).toBeNull();
    expect(scheduleNotice(scheduled, null, after(3))).toBeNull();
    expect(scheduleNotice({ status: "draft", publish_at: null, schedule_error: null }, null)).toBeNull();
  });

  it("calls a post late once it is more than three minutes over its time", () => {
    expect(scheduleNotice(scheduled, null, after(3.5))).toEqual({ kind: "late", minutes: 3, retrying: false });
    expect(scheduleNotice(scheduled, null, after(12))).toEqual({ kind: "late", minutes: 12, retrying: false });
  });

  it("knows when another try is coming", () => {
    // Postgres and JavaScript write the same moment differently.
    const failure = { publish_at: "2026-11-03T09:00:00.000Z", retry_at: "2026-11-03T09:07:00Z", problems: [] };
    expect(scheduleNotice(scheduled, failure, after(5))).toMatchObject({ retrying: true });
  });

  it("ignores a failure from before the post got a new time", () => {
    const failure = { publish_at: "2026-11-02T09:00:00Z", retry_at: "2026-11-02T09:07:00Z", problems: [] };
    expect(scheduleNotice(scheduled, failure, after(5))).toMatchObject({ retrying: false });
  });

  it("gives the missed time and the reason of a failed schedule", () => {
    expect(scheduleNotice(failed, { publish_at: AT, retry_at: null, problems: [] })).toEqual({
      kind: "failed",
      missedAt: AT,
      reason: "It doesn't have an author. Add one first.",
    });
    const stopped = { ...failed, schedule_error: "not_ready" };
    expect(scheduleNotice(stopped, { publish_at: AT, retry_at: null, problems: ["Pick a cover image."] })).toMatchObject({
      reason: "It doesn't pass the checks anymore. Pick a cover image.",
    });
    expect(scheduleNotice(failed, null)).toMatchObject({ kind: "failed", missedAt: null });
  });

  it("never shows text that isn't one of ours", () => {
    const raw = { ...failed, schedule_error: "duplicate key value violates unique constraint" };
    expect(JSON.stringify(scheduleNotice(raw, null))).not.toContain("duplicate key");
  });
});

describe("minutesLate", () => {
  it("only counts scheduled posts", () => {
    expect(minutesLate(scheduled, after(12))).toBe(12);
    expect(minutesLate({ status: "published", publish_at: AT }, after(12))).toBeNull();
    expect(minutesLate({ status: "scheduled", publish_at: null }, after(12))).toBeNull();
  });
});

describe("lateText", () => {
  it("counts in minutes, then hours, then days", () => {
    expect(lateText(12)).toBe("Should have gone live 12 minutes ago");
    expect(lateText(60)).toBe("Should have gone live 1 hour ago");
    expect(lateText(47 * 60)).toBe("Should have gone live 47 hours ago");
    expect(lateText(49 * 60)).toBe("Should have gone live 2 days ago");
  });
});

describe("scheduleCheckMs", () => {
  it("waits until a minute after the publish time, then asks every minute", () => {
    expect(scheduleCheckMs(scheduled, after(-10))).toBe(11 * 60_000);
    expect(scheduleCheckMs(scheduled, after(1))).toBe(60_000);
    expect(scheduleCheckMs(scheduled, after(500))).toBe(60_000);
  });

  it("never hands a timer more than it can hold", () => {
    expect(scheduleCheckMs(scheduled, after(-90 * 24 * 60))).toBe(2 ** 31 - 1);
  });

  it("has nothing to ask for a post that isn't scheduled", () => {
    expect(scheduleCheckMs({ status: "draft", publish_at: null })).toBeNull();
  });
});
