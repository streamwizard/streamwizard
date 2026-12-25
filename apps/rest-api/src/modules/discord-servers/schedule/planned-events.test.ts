import { describe, expect, it } from "bun:test";
import type { ScheduleSegment } from "@repo/twitch-api";
import { plannedEvents } from "./planned-events";

const NOW = new Date("2027-03-01T12:00:00Z");
const segment = (values: Partial<ScheduleSegment> = {}): ScheduleSegment => ({
  id: "a",
  start_time: "2027-03-02T18:00:00Z",
  end_time: "2027-03-02T21:00:00Z",
  title: "Speedruns",
  canceled_until: null,
  category: { id: "1", name: "Portal" },
  is_recurring: false,
  ...values,
});
const plan = (segments: ScheduleSegment[], vacation: { start_time: string; end_time: string } | null = null) =>
  plannedEvents({ segments, vacation }, "ann", NOW);
const nameOf = (values: Partial<ScheduleSegment>) => plan([segment(values)])[0]?.event.name ?? "";

it("makes an event on the streamer's Twitch channel out of a stream", () => {
  expect(plan([segment()])).toEqual([
    {
      segmentId: "a",
      startsAt: "2027-03-02T18:00:00.000Z",
      event: {
        name: "Speedruns",
        description: "Category: Portal",
        location: "https://twitch.tv/ann",
        scheduled_start_time: "2027-03-02T18:00:00.000Z",
        scheduled_end_time: "2027-03-02T21:00:00.000Z",
      },
      fingerprint: expect.stringMatching(/^[0-9a-f]{64}$/),
    },
  ]);
});

it("leaves out streams that started, were canceled or start during the vacation", () => {
  const vacation = { start_time: "2027-03-05T00:00:00Z", end_time: "2027-03-07T00:00:00Z" };
  const planned = plan(
    [
      segment({ id: "last day", start_time: "2027-03-06T23:00:00Z", end_time: null }),
      segment({ id: "back", start_time: "2027-03-07T00:00:00Z", end_time: null }),
      segment({ id: "before", start_time: "2027-03-04T23:00:00Z", end_time: "2027-03-05T03:00:00Z" }),
      segment({ id: "running", start_time: "2027-03-01T11:00:00Z" }),
      segment({ id: "canceled", canceled_until: "2027-03-02T21:00:00Z" }),
    ],
    vacation,
  );
  expect(planned.map(({ segmentId }) => segmentId)).toEqual(["before", "back"]);
});

describe("times", () => {
  it("are the same moment in any time zone, and then the same event", () => {
    const [inAmsterdam] = plan([segment({ start_time: "2027-03-02T19:00:00+01:00", end_time: "2027-03-02T22:00:00+01:00" })]);
    expect(inAmsterdam).toEqual(plan([segment()])[0]!);
  });

  it("without an end, or with one before the start, make it two hours", () => {
    for (const end_time of [null, "2027-03-02T17:00:00Z"]) {
      expect(plan([segment({ end_time })])[0]?.event.scheduled_end_time).toBe("2027-03-02T20:00:00.000Z");
    }
  });
});

describe("the name", () => {
  it("is cut to Discord's 100 characters, without half an emoji", () => {
    expect(nameOf({ title: "x".repeat(100) })).toBe("x".repeat(100));
    expect(nameOf({ title: "x".repeat(140) })).toBe(`${"x".repeat(99)}…`);
    expect(nameOf({ title: `${"x".repeat(98)}🎮 and more` })).toBe(`${"x".repeat(98)}…`);
    // One flag is two characters of two halves each.
    expect(nameOf({ title: `${"x".repeat(96)}🇳🇱 and more` })).toBe(`${"x".repeat(96)}…`);
  });

  it("is the category, and else a text of ours, when the stream has no title", () => {
    for (const title of ["", "  \n ", "\u200b\u200d"]) expect(nameOf({ title })).toBe("Portal");
    const [untitled] = plan([segment({ title: "", category: null })]);
    expect(untitled?.event).toMatchObject({ name: "Live on Twitch", description: null });
  });
});

it("gives another fingerprint for every change that shows", () => {
  const changes: Partial<ScheduleSegment>[] = [
    {},
    { title: "Other" },
    { start_time: "2027-03-02T18:30:00Z" },
    { end_time: "2027-03-02T22:00:00Z" },
    { category: { id: "2", name: "Doom" } },
  ];
  expect(new Set(changes.map((change) => plan([segment(change)])[0]?.fingerprint)).size).toBe(changes.length);
});
