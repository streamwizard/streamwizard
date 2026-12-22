import { describe, expect, test } from "bun:test";
import { POSTGREST_MAX_ROWS } from "../../lib/fetch-all-pages";
import { listScheduleTriggers } from "./triggers";

// The schedule tick reads every streamer's schedules at once, so it is the
// first query to meet the API's limits: 1000 rows per response, and a request
// URL of about 8 kB (an `.in()` filter travels in the URL).

const URL_LIMIT = 8000;

type Row = Record<string, unknown>;

/** Answers the filters, order and limit the queries send like the API does, its own limits included. */
function fakeClient(tables: Record<string, Row[]>, onRequest: (table: string) => void = () => undefined) {
  const requests: string[] = [];
  const from = (table: string) => {
    let rows = [...(tables[table] ?? [])];
    let max = POSTGREST_MAX_ROWS;
    let urlLength = 0;
    const chain = {
      select: () => chain,
      eq(column: string, value: unknown) {
        rows = rows.filter((row) => row[column] === value);
        return chain;
      },
      in(column: string, values: string[]) {
        urlLength += encodeURIComponent(values.join(",")).length;
        rows = rows.filter((row) => values.includes(row[column] as string));
        return chain;
      },
      order(column: string) {
        rows.sort((a, b) => String(a[column]).localeCompare(String(b[column])));
        return chain;
      },
      gt(column: string, value: string) {
        rows = rows.filter((row) => String(row[column]) > value);
        return chain;
      },
      limit(count: number) {
        max = Math.min(count, POSTGREST_MAX_ROWS);
        return chain;
      },
      // biome-ignore lint/suspicious/noThenProperty: a PostgREST query runs when it is awaited.
      then(resolve: (result: unknown) => unknown) {
        requests.push(table);
        if (urlLength > URL_LIMIT) return Promise.resolve({ data: null, error: { message: "URI too long" } }).then(resolve);
        const data = rows.slice(0, max);
        onRequest(table);
        return Promise.resolve({ data, error: null }).then(resolve);
      },
    };
    return chain;
  };
  return { client: { from } as unknown as Parameters<typeof listScheduleTriggers>[0], requests };
}

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

function schedules(count: number) {
  const ids = Array.from({ length: count }, (_, i) => i);
  return {
    workflow_triggers: ids.map((i) => ({
      workflow_id: uuid(i),
      user_id: uuid(100_000 + i),
      event_type: "schedule.time",
      "workflows.enabled": true,
      config: { n: i },
    })),
    integrations_twitch: ids.map((i) => ({ user_id: uuid(100_000 + i), twitch_user_id: `channel-${i}` })),
  };
}

describe("listScheduleTriggers", () => {
  test("finds the Twitch channel of every streamer when hundreds have a schedule", async () => {
    const { client } = fakeClient(schedules(450));
    const found = await listScheduleTriggers(client);
    expect(found).toHaveLength(450);
    expect(found.filter((schedule) => schedule.twitchUserId === null)).toEqual([]);
    expect(found[449]).toEqual({ workflowId: uuid(449), userId: uuid(100_449), twitchUserId: "channel-449", config: { n: 449 } });
  });

  test("reads past the first 1000 schedules", async () => {
    const { client, requests } = fakeClient(schedules(2300));
    const found = await listScheduleTriggers(client);
    expect(new Set(found.map((schedule) => schedule.workflowId)).size).toBe(2300);
    expect(requests.filter((table) => table === "workflow_triggers")).toHaveLength(3);
  });

  test("a workflow switched off between two pages hides no other schedule", async () => {
    const tables = schedules(1500);
    let pages = 0;
    const { client } = fakeClient(tables, (table) => {
      if (table === "workflow_triggers" && ++pages === 1) tables.workflow_triggers.splice(0, 1);
    });
    expect(await listScheduleTriggers(client)).toHaveLength(1500);
  });

  test("a streamer without a linked channel keeps their schedule, with no channel", async () => {
    const tables = schedules(1);
    const { client } = fakeClient({ ...tables, integrations_twitch: [] });
    expect((await listScheduleTriggers(client))[0]?.twitchUserId).toBeNull();
  });
});
