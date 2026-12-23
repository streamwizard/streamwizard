import { beforeEach, expect, test } from "bun:test";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../types/supabase";
import { createTestClient, type TestRow } from "../../lib/test-client";
import { listTicketsWithFilesToPurge, markTicketFilesPurged, ticketFilesPrefix } from "./purged-files";

// rest-api deletes the image copies of tickets whose transcript was purged.
// It must never be handed a ticket that still has its transcript.

const PURGED_AT = "2027-01-01T00:00:00.000Z";
const DONE_AT = "2027-01-02T00:00:00.000Z";

let tickets: TestRow[];
let client: SupabaseClient<Database>;

beforeEach(() => {
  tickets = [
    { id: "open", guild_id: "g1", transcript_purged_at: null, transcript_files_purged_at: null },
    { id: "purged", guild_id: "g1", transcript_purged_at: PURGED_AT, transcript_files_purged_at: null },
    { id: "purged-too", guild_id: "g2", transcript_purged_at: PURGED_AT, transcript_files_purged_at: null },
    { id: "done", guild_id: "g1", transcript_purged_at: PURGED_AT, transcript_files_purged_at: DONE_AT },
  ];
  client = createTestClient({ discord_tickets: tickets });
});

test("ticketFilesPrefix is the ticket's own folder", () => {
  expect(ticketFilesPrefix("g1", "ticket-1")).toBe("discord-tickets/g1/ticket-1/");
});

test("listTicketsWithFilesToPurge lists purged tickets whose files are still there", async () => {
  const listed = await listTicketsWithFilesToPurge(client, 10);
  expect(listed.map((ticket) => ticket.id)).toEqual(["purged", "purged-too"]);
});

test("listTicketsWithFilesToPurge stops at the limit", async () => {
  expect(await listTicketsWithFilesToPurge(client, 1)).toHaveLength(1);
});

test("markTicketFilesPurged stamps a purged ticket once", async () => {
  await markTicketFilesPurged(client, "purged", new Date(DONE_AT));
  expect(tickets[1]).toMatchObject({ transcript_files_purged_at: DONE_AT });

  await markTicketFilesPurged(client, "purged", new Date("2027-02-01T00:00:00.000Z"));
  expect(tickets[1]).toMatchObject({ transcript_files_purged_at: DONE_AT });
});

test("markTicketFilesPurged leaves a ticket that still has its transcript alone", async () => {
  await markTicketFilesPurged(client, "open", new Date(DONE_AT));
  expect(tickets[0]).toMatchObject({ transcript_files_purged_at: null });
});
