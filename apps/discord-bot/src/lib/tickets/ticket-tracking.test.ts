import { beforeEach, describe, expect, mock, test } from "bun:test";
import type { GuildMember } from "discord.js";
import type { DiscordTicket } from "@repo/supabase/queries/tickets/tickets";

const sent: { userId: string; event: string; properties: Record<string, unknown> }[] = [];
// Every export kept: mock.module stays in place for later test files in the run.
const real = await import("@repo/posthog/server");
mock.module("@repo/posthog/server", () => ({
  ...real,
  trackServer: (userId: string, event: string, properties: Record<string, unknown>) => {
    sent.push({ userId, event, properties });
  },
}));

const { closedBy, trackTicketEvent } = await import("./ticket-tracking");

const OPENER = "111111111111111111";
const STAFF = "222222222222222222";
const member = (id: string) => ({ id }) as GuildMember;

function ticket(overrides: Partial<DiscordTicket> = {}): DiscordTicket {
  return {
    opener_user_id: "user-1",
    opener_discord_user_id: OPENER,
    ticket_number: 42,
    category: "support",
    product: "overlays",
    subject: "My overlay is broken",
    close_code: "manual",
    claimed_by_discord_user_id: STAFF,
    created_at: new Date(Date.now() - 60_000).toISOString(),
    transcript_message_count: 7,
    ...overrides,
  } as DiscordTicket;
}

beforeEach(() => {
  sent.length = 0;
});

describe("trackTicketEvent", () => {
  test("skips openers without a linked account", () => {
    trackTicketEvent(ticket({ opener_user_id: null }), "opened", member(OPENER));
    expect(sent).toEqual([]);
  });

  test("sends the open on the opener's account, without the subject", () => {
    trackTicketEvent(ticket(), "opened", member(OPENER));
    expect(sent).toEqual([
      {
        userId: "user-1",
        event: "support_ticket_opened",
        properties: { ticket_number: 42, category: "support", product: "overlays", opened_by_staff: false },
      },
    ]);
  });

  test("marks a ticket staff opened for someone", () => {
    trackTicketEvent(ticket(), "opened", member(STAFF));
    expect(sent[0]?.properties.opened_by_staff).toBe(true);
  });

  test("sends the close with who closed it and how long it ran", () => {
    trackTicketEvent(ticket(), "closed", member(STAFF));
    const props = sent[0]?.properties;
    expect(sent[0]?.event).toBe("support_ticket_closed");
    expect(props?.closed_by).toBe("staff");
    expect(props?.claimed).toBe(true);
    expect(props?.message_count).toBe(7);
    expect(props?.duration_seconds).toBeGreaterThanOrEqual(59);
  });

  test("sends the rating once, never the comment", () => {
    trackTicketEvent(ticket(), "feedback_submitted", null, { rating: 4 });
    trackTicketEvent(ticket(), "feedback_submitted", null, { rating: 4, comment: "thanks" });
    expect(sent).toEqual([
      { userId: "user-1", event: "support_ticket_rated", properties: { ticket_number: 42, category: "support", rating: 4 } },
    ]);
  });

  test("ignores other timeline types", () => {
    trackTicketEvent(ticket(), "claimed", member(STAFF));
    expect(sent).toEqual([]);
  });
});

describe("closedBy", () => {
  test("tells the opener, staff and no one apart", () => {
    expect(closedBy(ticket(), member(OPENER))).toBe("opener");
    expect(closedBy(ticket(), member(STAFF))).toBe("staff");
    expect(closedBy(ticket(), null)).toBe("system");
  });
});
