import { describe, expect, test } from "bun:test";
import { POSTGREST_MAX_ROWS } from "../../lib/fetch-all-pages";
import { getWorkflowWaitUser, listOpenWorkflowWaits } from "./waits";

// An event is checked against every run that waits for it. A wait the query
// leaves out never sees its event and ends in "Time ran out".

const USER = "a0000000-0000-4000-8000-000000000001";
const LATER = "2999-01-01T00:00:00.000Z";

type Wait = { id: string; user_id: string; topic: string; match: { personId?: string; command?: string }; expires_at: string; consumed_at: string | null };

function wait(n: number, over: Partial<Wait> = {}): Wait {
  const id = `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
  return { id, user_id: USER, topic: "stream.follow", match: {}, expires_at: LATER, consumed_at: null, ...over };
}

/** A workflow_waits table that answers the query like the API does, 1000 rows per response included. */
function fakeClient(waits: Wait[], onRequest: () => void = () => undefined) {
  const valueOf = (row: Wait, column: string) => (column === "match->>personId" ? (row.match.personId ?? null) : row[column as keyof Wait]);
  const from = () => {
    let rows = [...waits];
    let max = POSTGREST_MAX_ROWS;
    const keep = (test: (row: Wait) => boolean) => {
      rows = rows.filter(test);
      return chain;
    };
    const chain = {
      select: () => chain,
      eq: (column: string, value: unknown) => keep((row) => valueOf(row, column) === value),
      is: (column: string, value: null) => keep((row) => valueOf(row, column) === value),
      gt: (column: string, value: string) => keep((row) => String(valueOf(row, column)) > value),
      // Only the shape the query sends: "<column>.is.null" and "<column>.eq.<quoted value>".
      or: (filters: string) =>
        keep((row) =>
          filters.split(",").some((filter) => {
            const [column = "", op, ...value] = filter.split(".");
            return valueOf(row, column) === (op === "is" ? null : JSON.parse(value.join(".")));
          }),
        ),
      order: (column: string) => {
        rows.sort((a, b) => String(valueOf(a, column)).localeCompare(String(valueOf(b, column))));
        return chain;
      },
      limit: (count: number) => {
        max = Math.min(count, POSTGREST_MAX_ROWS);
        return chain;
      },
      // biome-ignore lint/suspicious/noThenProperty: a PostgREST query runs when it is awaited.
      then: (resolve: (result: unknown) => unknown) => {
        const data = rows.slice(0, max).map((row) => ({ id: row.id, match: row.match }));
        onRequest();
        return Promise.resolve({ data, error: null }).then(resolve);
      },
    };
    return chain;
  };
  return { from } as unknown as Parameters<typeof listOpenWorkflowWaits>[0];
}

const ids = (rows: { id: string }[]) => rows.map((row) => row.id);

describe("listOpenWorkflowWaits", () => {
  test("finds the wait of one viewer among hundreds of others", async () => {
    const waits = Array.from({ length: 300 }, (_, i) => wait(i, { match: { personId: String(i) } }));
    expect(ids(await listOpenWorkflowWaits(fakeClient(waits), USER, "stream.follow", "250"))).toEqual([wait(250).id]);
  });

  test("finds every wait for anyone, past the API's 1000 rows", async () => {
    const waits = Array.from({ length: 1200 }, (_, i) => wait(i));
    expect(new Set(ids(await listOpenWorkflowWaits(fakeClient(waits), USER, "stream.follow", "7"))).size).toBe(1200);
  });

  test("a wait claimed between two pages hides no other wait", async () => {
    const waits = Array.from({ length: 1200 }, (_, i) => wait(i));
    let pages = 0;
    const client = fakeClient(waits, () => {
      if (++pages === 1) waits.splice(0, 1);
    });
    expect(await listOpenWorkflowWaits(client, USER, "stream.follow", "7")).toHaveLength(1200);
  });

  test("an event without a person only meets the waits for anyone", async () => {
    const waits = [wait(1), wait(2, { match: { personId: "7" } })];
    expect(ids(await listOpenWorkflowWaits(fakeClient(waits), USER, "stream.follow", null))).toEqual([wait(1).id]);
  });

  test("leaves out other streamers, other events, claimed and expired waits", async () => {
    const waits = [
      wait(1, { user_id: "someone-else" }),
      wait(2, { topic: "stream.raid" }),
      wait(3, { consumed_at: "2026-12-21T10:00:00.000Z" }),
      wait(4, { expires_at: "2020-01-01T00:00:00.000Z" }),
      wait(5),
    ];
    expect(ids(await listOpenWorkflowWaits(fakeClient(waits), USER, "stream.follow", "7"))).toEqual([wait(5).id]);
  });
});

describe("whose wait it is", () => {
  const row = (over: Partial<Wait>) => ({ from: () => ({ select: () => ({ eq: () => ({ eq: () => ({ maybeSingle: async () => ({ data: wait(1, over), error: null }) }) }) }) }) }) as never;

  test.each([
    ["still waits", {}, true],
    ["went on already", { consumed_at: "2026-12-29T12:00:00.000Z" }, false],
    ["ran out of time", { expires_at: "2026-12-29T12:00:00.000Z" }, false],
  ] satisfies [string, Partial<Wait>, boolean][])("a run that %s", async (_name, over, open) => {
    expect(await getWorkflowWaitUser(row(over), "w", "phone.photo")).toEqual({ userId: USER, open });
  });
});
