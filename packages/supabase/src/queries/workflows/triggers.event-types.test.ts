import { describe, expect, test } from "bun:test";
import { listActiveWorkflowEventTypes } from "./triggers";

// The producers forward only the event types this returns. A run that waits
// for an event the current version no longer mentions must still get it.

const USER = "a0000000-0000-4000-8000-000000000001";
const LATER = "2999-01-01T00:00:00.000Z";

type Row = Record<string, unknown>;

/** Answers the two queries from in-memory rows and counts the ones for waits. */
function fakeClient(tables: { triggers?: Row[]; waits?: Row[] }) {
  const rowsOf: Record<string, Row[]> = { workflow_triggers: tables.triggers ?? [], workflow_waits: tables.waits ?? [] };
  let waitQueries = 0;
  const from = (table: string) => {
    let rows = [...(rowsOf[table] ?? [])];
    const keep = (test: (row: Row) => boolean) => {
      rows = rows.filter(test);
      return chain;
    };
    const chain = {
      select: () => chain,
      eq: (column: string, value: unknown) => keep((row) => row[column] === value),
      is: (column: string, value: null) => keep((row) => row[column] === value),
      gt: (column: string, value: string) => keep((row) => String(row[column]) > value),
      order: (column: string) => {
        rows.sort((a, b) => String(a[column]).localeCompare(String(b[column])));
        return chain;
      },
      limit: (count: number) => {
        rows = rows.slice(0, count);
        return chain;
      },
      maybeSingle: async () => {
        waitQueries++;
        return { data: rows[0] ?? null, error: null };
      },
      // biome-ignore lint/suspicious/noThenProperty: a PostgREST query runs when it is awaited.
      then: (resolve: (result: unknown) => unknown) => Promise.resolve({ data: rows, error: null }).then(resolve),
    };
    return chain;
  };
  return { client: { from } as unknown as Parameters<typeof listActiveWorkflowEventTypes>[0], waitQueries: () => waitQueries };
}

const trigger = (over: Row = {}): Row => ({ user_id: USER, "workflows.enabled": true, event_type: "stream.raid", listens_to: [], ...over });
const wait = (topic: string, over: Row = {}): Row => ({ user_id: USER, topic, expires_at: LATER, consumed_at: null, ...over });

describe("listActiveWorkflowEventTypes", () => {
  test("a run still waits for a follow after that step was removed from the workflow", async () => {
    const { client } = fakeClient({ triggers: [trigger()], waits: [wait("stream.follow")] });
    expect(await listActiveWorkflowEventTypes(client, USER)).toEqual(["stream.raid", "stream.follow"]);
  });

  test("a Try it run of a switched-off workflow gets the event it waits for", async () => {
    const { client } = fakeClient({ triggers: [trigger({ "workflows.enabled": false })], waits: [wait("stream.cheer")] });
    expect(await listActiveWorkflowEventTypes(client, USER)).toEqual(["stream.cheer"]);
  });

  test("finds every awaited type with one query each, however many runs wait", async () => {
    const many = (topic: string) => Array.from({ length: 1500 }, () => wait(topic));
    const { client, waitQueries } = fakeClient({ waits: [...many("stream.chat_message"), ...many("stream.follow"), ...many("stream.raid")] });
    expect(await listActiveWorkflowEventTypes(client, USER)).toEqual(["stream.chat_message", "stream.follow", "stream.raid"]);
    expect(waitQueries()).toBe(4);
  });

  test("a claimed or expired wait, or another streamer's, adds nothing", async () => {
    const waits = [
      wait("stream.follow", { consumed_at: "2026-12-21T10:00:00.000Z" }),
      wait("stream.cheer", { expires_at: "2020-01-01T00:00:00.000Z" }),
      wait("stream.raid", { user_id: "someone-else" }),
    ];
    const { client, waitQueries } = fakeClient({ triggers: [trigger({ listens_to: ["stream.redemption"] })], waits });
    expect(await listActiveWorkflowEventTypes(client, USER)).toEqual(["stream.raid", "stream.redemption"]);
    expect(waitQueries()).toBe(1);
  });
});
