import { describe, expect, test } from "bun:test";
import { selectDueTickets, type SweepCandidate } from "@/lib/tickets/automation/sweep-rules";

const NOW = new Date("2026-09-18T12:00:00.000Z");
const hoursAgo = (hours: number) => new Date(NOW.getTime() - hours * 60 * 60 * 1000).toISOString();

const ticket = (id: string, overrides: Partial<SweepCandidate> = {}): SweepCandidate => ({
  id,
  created_at: hoursAgo(100),
  last_message_at: null,
  stale_warned_at: null,
  stale_closes_at: null,
  ...overrides,
});

const ids = (tickets: SweepCandidate[]) => tickets.map((t) => t.id);

describe("selectDueTickets", () => {
  test("both timers off: nothing happens, however old the tickets", () => {
    const plan = selectDueTickets({ staleAfterHours: null, autoCloseAfterHours: 24 }, [ticket("a")], NOW);
    expect(plan).toEqual({ warn: [], close: [], expire: [] });
  });

  test("expired close requests are found whatever the stale timers say", () => {
    const plan = selectDueTickets(
      { staleAfterHours: null, autoCloseAfterHours: null },
      [
        ticket("expired", { close_request_expires_at: hoursAgo(1) }),
        ticket("waiting", { close_request_expires_at: hoursAgo(-1) }),
        ticket("none"),
      ],
      NOW,
    );
    expect(ids(plan.expire)).toEqual(["expired"]);
  });

  test("warns tickets quiet for the stale hours, counting from the last person's message or the opening", () => {
    const plan = selectDueTickets(
      { staleAfterHours: 48, autoCloseAfterHours: null },
      [
        ticket("fresh", { last_message_at: hoursAgo(1) }),
        ticket("quiet", { last_message_at: hoursAgo(49) }),
        ticket("never-answered", { created_at: hoursAgo(50) }),
        ticket("new", { created_at: hoursAgo(2) }),
        ticket("exactly", { last_message_at: hoursAgo(48) }),
      ],
      NOW,
    );
    expect(ids(plan.warn)).toEqual(["quiet", "never-answered", "exactly"]);
    expect(plan.close).toEqual([]);
  });

  test("a warned ticket isn't warned again", () => {
    const plan = selectDueTickets(
      { staleAfterHours: 1, autoCloseAfterHours: null },
      [ticket("warned", { last_message_at: hoursAgo(80), stale_warned_at: hoursAgo(30) })],
      NOW,
    );
    expect(plan).toEqual({ warn: [], close: [], expire: [] });
  });

  test("closes only after the reminder has stood unanswered for the auto-close hours", () => {
    const plan = selectDueTickets(
      { staleAfterHours: 48, autoCloseAfterHours: 24 },
      [
        ticket("due", { last_message_at: hoursAgo(80), stale_warned_at: hoursAgo(25), stale_closes_at: hoursAgo(1) }),
        ticket("not-yet", { last_message_at: hoursAgo(80), stale_warned_at: hoursAgo(23), stale_closes_at: hoursAgo(-1) }),
        // Someone wrote after the reminder but the archive missed clearing it: still alive.
        ticket("replied", { last_message_at: hoursAgo(10), stale_warned_at: hoursAgo(30), stale_closes_at: hoursAgo(6) }),
        ticket("unwarned", { last_message_at: hoursAgo(80) }),
      ],
      NOW,
    );
    expect(ids(plan.close)).toEqual(["due"]);
    expect(ids(plan.warn)).toEqual(["unwarned"]);
  });

  test("auto-close counts from the reminder, not from the last message", () => {
    // Quiet for a week, but warned only an hour ago: the member gets their full 24 hours.
    const plan = selectDueTickets(
      { staleAfterHours: 48, autoCloseAfterHours: 24 },
      [ticket("just-warned", { last_message_at: hoursAgo(168), stale_warned_at: hoursAgo(1), stale_closes_at: hoursAgo(-23) })],
      NOW,
    );
    expect(plan.close).toEqual([]);
  });

  test("auto-close off leaves warned tickets open forever", () => {
    const plan = selectDueTickets(
      { staleAfterHours: 48, autoCloseAfterHours: null },
      [ticket("warned", { last_message_at: hoursAgo(500), stale_warned_at: hoursAgo(400), stale_closes_at: hoursAgo(376) })],
      NOW,
    );
    expect(plan).toEqual({ warn: [], close: [], expire: [] });
  });

  test("a reminder that didn't say the ticket closes is followed by one that does, and nothing closes on it", () => {
    const plan = selectDueTickets(
      { staleAfterHours: 48, autoCloseAfterHours: 24 },
      [
        ticket("not-told", { last_message_at: hoursAgo(500), stale_warned_at: hoursAgo(400) }),
        // What an earlier reminder said, before they answered that one.
        ticket("told-before", { last_message_at: hoursAgo(500), stale_warned_at: hoursAgo(400), stale_closes_at: hoursAgo(600) }),
        // Somebody wrote since, or it isn't quiet for long enough with the hours of now.
        ticket("replied", { last_message_at: hoursAgo(100), stale_warned_at: hoursAgo(300) }),
        ticket("not-quiet-yet", { last_message_at: hoursAgo(30), stale_warned_at: hoursAgo(5) }),
      ],
      NOW,
    );
    expect(ids(plan.warn)).toEqual(["not-told", "told-before"]);
    expect(plan.close).toEqual([]);
  });

  test("another time to close never makes it sooner than the reminder said, and can make it later", () => {
    const told = [
      ticket("told-72-hours", { last_message_at: hoursAgo(90), stale_warned_at: hoursAgo(30), stale_closes_at: hoursAgo(-42) }),
      ticket("told-24-hours", { last_message_at: hoursAgo(90), stale_warned_at: hoursAgo(30), stale_closes_at: hoursAgo(6) }),
    ];
    const closing = (autoCloseAfterHours: number) => ids(selectDueTickets({ staleAfterHours: 48, autoCloseAfterHours }, told, NOW).close);
    expect(closing(24)).toEqual(["told-24-hours"]);
    expect(closing(72)).toEqual([]);
  });
});
