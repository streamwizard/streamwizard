import { describe, expect, it } from "bun:test";
import type { TestRow } from "../../../lib/server-test-client";
import { createViewerTestClient } from "../../../lib/viewer-test-client";
import {
  claimMessageSchedules,
  createMessageSchedule,
  deleteMessageSchedule,
  type DiscordMessageSchedule,
  failScheduleRun,
  finishScheduleRun,
  listMessageSchedules,
  mayRetryScheduleRun,
  type MessageScheduleInput,
  retryScheduleRun,
  updateMessageSchedule,
} from "./message-schedules";

const NOW = new Date("2027-03-01T12:00:00.000Z");
const PAST = "2027-03-01T11:59:50.000Z";
const FUTURE = "2027-03-02T09:00:00.000Z";

const input: MessageScheduleInput = {
  message_id: "m1",
  channel_id: "7",
  every_minutes: 1440,
  timezone: "UTC",
  next_run_at: FUTURE,
  enabled: true,
  delete_previous: false,
};
const IDLE = { claimed_at: null, attempts: 0, first_tried_at: null };
const CLAIM = { claimed_at: "2027-03-01T11:59:55.000Z", attempts: 1, first_tried_at: "2027-03-01T11:59:55.000Z" };

function setUp(values: TestRow = {}) {
  const row: TestRow = {
    id: "s1",
    guild_id: "one",
    ...input,
    ...IDLE,
    last_message_ids: ["old"],
    last_run_at: null,
    failures: 0,
    last_error: null,
    ...values,
  };
  const { client, tables, calls } = createViewerTestClient({
    discord_built_messages: [
      { id: "m1", guild_id: "one" },
      { id: "m2", guild_id: "one" },
      { id: "foreign", guild_id: "two" },
    ],
    discord_message_schedules: [row],
    discord_server_problems: [
      { guild_id: "one", feature: "messages", code: "missing_permission", subject_id: "s1" },
      { guild_id: "one", feature: "messages", code: "missing_permission", subject_id: "s2" },
    ],
  });
  return { client, tables, calls, row, claimed: { ...row } as unknown as DiscordMessageSchedule };
}

describe("createMessageSchedule", () => {
  it("saves it for this server", async () => {
    const { client, tables } = setUp();
    expect(await createMessageSchedule(client, "one", input, NOW)).toMatchObject({
      schedule: { guild_id: "one", next_run_at: FUTURE },
    });
    expect(tables.discord_message_schedules).toHaveLength(2);
  });

  it("starts one that repeats at its next moment when the first has passed", async () => {
    const saved = await createMessageSchedule(
      setUp().client,
      "one",
      { ...input, next_run_at: "2027-02-20T18:00:00Z" },
      NOW,
    );
    expect(saved).toMatchObject({ schedule: { next_run_at: "2027-03-01T18:00:00.000Z" } });
  });

  it("refuses another server's message, and one time in the past", async () => {
    const { client, tables } = setUp();
    expect(await createMessageSchedule(client, "one", { ...input, message_id: "foreign" }, NOW)).toEqual({
      refused: "message_gone",
    });
    expect(
      await createMessageSchedule(client, "one", { ...input, every_minutes: null, next_run_at: PAST }, NOW),
    ).toEqual({ refused: "in_the_past" });
    expect(tables.discord_message_schedules).toHaveLength(1);
  });
});

describe("updateMessageSchedule", () => {
  it("leaves a run alone when the timing stays the same", async () => {
    const { client, row } = setUp({ next_run_at: PAST, ...CLAIM });
    const saved = await updateMessageSchedule(
      client,
      "one",
      "s1",
      { message_id: "m2", next_run_at: "2027-03-01T11:59:50Z", enabled: true },
      NOW,
    );
    expect(saved).toMatchObject({ schedule: { message_id: "m2" } });
    expect(Date.parse(row.next_run_at as string)).toBe(Date.parse(PAST));
    expect(row).toMatchObject({ ...CLAIM, last_message_ids: ["old"] });
  });

  it("starts over with another time", async () => {
    const { client, row } = setUp({ next_run_at: PAST, ...CLAIM });
    await updateMessageSchedule(client, "one", "s1", { next_run_at: FUTURE }, NOW);
    expect(row).toMatchObject({ next_run_at: FUTURE, ...IDLE });
    // 90 minutes from the moment it was planned for.
    await updateMessageSchedule(client, "one", "s1", { next_run_at: PAST, every_minutes: 90 }, NOW);
    expect(row.next_run_at).toBe("2027-03-01T13:29:50.000Z");
  });

  it("starts over with another interval or time zone too", async () => {
    for (const [change, next] of [
      [{ every_minutes: 120 }, "2027-03-01T13:59:50.000Z"],
      [{ timezone: "Europe/Amsterdam" }, "2027-03-02T11:59:50.000Z"],
    ] as const) {
      const { client, row } = setUp({ next_run_at: PAST, ...CLAIM });
      await updateMessageSchedule(client, "one", "s1", change, NOW);
      expect(row).toMatchObject({ next_run_at: next, ...IDLE });
    }
  });

  it("doesn't send what it missed while it was off", async () => {
    const { client, row } = setUp({ enabled: false, next_run_at: "2027-02-20T18:00:00Z" });
    await updateMessageSchedule(client, "one", "s1", { enabled: true }, NOW);
    expect(row).toMatchObject({ enabled: true, next_run_at: "2027-03-01T18:00:00.000Z" });
  });

  it("only switches a message that goes out once on again with a new time", async () => {
    const { client, row } = setUp({ enabled: false, every_minutes: null, next_run_at: PAST });
    expect(await updateMessageSchedule(client, "one", "s1", { enabled: true }, NOW)).toEqual({
      refused: "in_the_past",
    });
    expect(row.enabled).toBe(false);
    expect(await updateMessageSchedule(client, "one", "s1", { enabled: true, next_run_at: FUTURE }, NOW)).toMatchObject(
      { schedule: { enabled: true } },
    );
  });

  it("forgets the last post when the channel changes: it isn't in the new one", async () => {
    const { client, row } = setUp();
    await updateMessageSchedule(client, "one", "s1", { channel_id: "7", delete_previous: true }, NOW);
    expect(row.last_message_ids).toEqual(["old"]);
    await updateMessageSchedule(client, "one", "s1", { channel_id: "8" }, NOW);
    expect(row.last_message_ids).toEqual([]);
  });

  it("refuses another server's schedule or message", async () => {
    const { client, row } = setUp();
    expect(await updateMessageSchedule(client, "two", "s1", { channel_id: "8" }, NOW)).toEqual({ refused: "gone" });
    expect(await updateMessageSchedule(client, "one", "s1", { message_id: "foreign" }, NOW)).toEqual({
      refused: "message_gone",
    });
    expect(row).toMatchObject({ channel_id: "7", message_id: "m1" });
  });
});

describe("a run", () => {
  it("is claimed with a limit", async () => {
    const { client, calls } = createViewerTestClient({}, { claim_discord_message_schedules: [{ id: "s1" }] });
    expect(await claimMessageSchedules(client, 5)).toHaveLength(1);
    expect(calls[0]?.args).toEqual({ p_limit: 5 });
  });

  it("goes on to the next moment when the message is up", async () => {
    const { client, row, claimed } = setUp({
      next_run_at: PAST,
      ...CLAIM,
      failures: 2,
      last_error: "The channel is gone.",
    });
    await finishScheduleRun(client, claimed, ["a", "b"], NOW);
    expect(row).toMatchObject({
      next_run_at: "2027-03-02T11:59:50.000Z",
      last_message_ids: ["a", "b"],
      last_run_at: NOW.toISOString(),
      enabled: true,
      failures: 0,
      last_error: null,
      ...IDLE,
    });
  });

  it("switches a message that goes out once off, whether it worked or not", async () => {
    const sent = setUp({ next_run_at: PAST, every_minutes: null, ...CLAIM });
    await finishScheduleRun(sent.client, sent.claimed, ["a"], NOW);
    expect(sent.row).toMatchObject({ enabled: false, ...IDLE });

    const failed = setUp({ next_run_at: PAST, every_minutes: null, ...CLAIM });
    await failScheduleRun(failed.client, failed.claimed, "The channel is gone.", NOW);
    expect(failed.row).toMatchObject({ enabled: false, last_error: "The channel is gone.", ...IDLE });
  });

  it("counts a failure, keeps the last post and goes on to the next moment", async () => {
    const { client, row, claimed } = setUp({ next_run_at: PAST, ...CLAIM, failures: 1 });
    await failScheduleRun(client, claimed, "The channel is gone.", NOW);
    expect(row).toMatchObject({
      failures: 2,
      last_error: "The channel is gone.",
      last_message_ids: ["old"],
      last_run_at: null,
      next_run_at: "2027-03-02T11:59:50.000Z",
      enabled: true,
    });
  });

  it("doesn't overrule a new time, or a switch that went off, set while it was sending", async () => {
    const moved = setUp({ next_run_at: PAST, ...CLAIM });
    await updateMessageSchedule(moved.client, "one", "s1", { next_run_at: FUTURE }, NOW);
    await finishScheduleRun(moved.client, moved.claimed, ["a"], NOW);
    expect(moved.row).toMatchObject({ next_run_at: FUTURE, last_message_ids: ["a"] });

    const off = setUp({ next_run_at: PAST, ...CLAIM });
    await updateMessageSchedule(off.client, "one", "s1", { enabled: false }, NOW);
    await finishScheduleRun(off.client, off.claimed, ["a"], NOW);
    expect(off.row.enabled).toBe(false);
  });

  it("doesn't take a post in the old channel for one in the new", async () => {
    const { client, row, claimed } = setUp({ next_run_at: PAST, ...CLAIM });
    await updateMessageSchedule(client, "one", "s1", { channel_id: "8" }, NOW);
    await finishScheduleRun(client, claimed, ["a"], NOW);
    expect(row).toMatchObject({ channel_id: "8", last_message_ids: [], ...IDLE });
  });

  it("can be tried again for 3 minutes, and counts as the same run", async () => {
    const tried = (seconds: number) =>
      mayRetryScheduleRun({ first_tried_at: new Date(NOW.getTime() - seconds * 1000).toISOString() }, NOW);
    expect([tried(0), tried(179), tried(180)]).toEqual([true, true, false]);

    const { client, row, claimed } = setUp({ next_run_at: PAST, ...CLAIM });
    await retryScheduleRun(client, claimed);
    expect(row).toMatchObject({
      claimed_at: null,
      attempts: 1,
      first_tried_at: CLAIM.first_tried_at,
      next_run_at: PAST,
    });
  });
});

it("lists what goes out next on top, and what is off at the bottom", async () => {
  const { client, tables } = setUp({ next_run_at: "2027-03-05T00:00:00Z" });
  const other = (id: string, values: TestRow) =>
    tables.discord_message_schedules?.push({ id, guild_id: "one", enabled: true, ...values });
  other("off", { enabled: false, next_run_at: "2027-03-01T00:00:00Z" });
  other("first", { next_run_at: "2027-03-02T00:00:00Z" });
  other("other", { guild_id: "two", next_run_at: "2027-03-02T00:00:00Z" });
  expect((await listMessageSchedules(client, "one")).map((schedule) => schedule.id)).toEqual(["first", "s1", "off"]);
});

it("deletes a schedule of this server with its problems", async () => {
  const { client, tables } = setUp();
  await deleteMessageSchedule(client, "two", "s1");
  expect(tables.discord_message_schedules).toHaveLength(1);
  await deleteMessageSchedule(client, "one", "s1");
  expect(tables.discord_message_schedules).toEqual([]);
  expect(tables.discord_server_problems?.map((problem) => problem.subject_id)).toEqual(["s2"]);
});
