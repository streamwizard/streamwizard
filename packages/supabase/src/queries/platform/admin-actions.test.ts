import { beforeEach, describe, expect, test } from "bun:test";
import { listAdminActions } from "./admin-actions";

const ACTOR = "aaaaaaaa-0000-4000-8000-000000000001";
const NAMELESS = "bbbbbbbb-0000-4000-8000-000000000002";
const GONE = "cccccccc-0000-4000-8000-000000000003";

type Answer = { data: unknown; count?: number | null; error: unknown };

let log: Answer;
let calls: [string, ...unknown[]][];

/** Records the calls on the log and answers with `log`; the names come from two accounts. */
function client() {
  const query = (table: string) => {
    const chain: Record<string, unknown> = {
      then: (resolve: (answer: Answer) => unknown) =>
        resolve(
          table === "users"
            ? { data: [{ id: ACTOR, name: "Ann" }, { id: NAMELESS, name: null }], error: null }
            : log,
        ),
    };
    for (const method of ["select", "eq", "order", "range", "in"]) {
      chain[method] = (...args: unknown[]) => {
        if (table === "admin_actions") calls.push([method, ...args]);
        return chain;
      };
    }
    return chain;
  };
  return { from: query } as unknown as Parameters<typeof listAdminActions>[0];
}

const row = (id: number, subject: string | null) => ({
  id,
  created_at: "2026-12-23T10:00:00+00:00",
  actor_user_id: ACTOR,
  action: "users.ban",
  subject_user_id: subject,
  target: null,
  result: "done",
});

beforeEach(() => {
  calls = [];
  log = { data: [], count: 0, error: null };
});

describe("listAdminActions", () => {
  test("names the people, and tells an account without a name from a deleted one", async () => {
    log = { data: [row(3, NAMELESS), row(2, GONE), row(1, null)], count: 3, error: null };
    const { rows, total } = await listAdminActions(client(), {}, 1, 50);
    expect(total).toBe(3);
    expect(rows[0]!.actor).toEqual({ id: ACTOR, name: "Ann", deleted: false });
    expect(rows.map((entry) => entry.subject)).toEqual([
      { id: NAMELESS, name: null, deleted: false },
      { id: GONE, name: null, deleted: true },
      null,
    ]);
  });

  test("reads one page, newest first, for one user when asked", async () => {
    await listAdminActions(client(), { subjectUserId: GONE }, 3, 50);
    expect(calls).toContainEqual(["eq", "subject_user_id", GONE]);
    expect(calls).toContainEqual(["order", "id", { ascending: false }]);
    expect(calls).toContainEqual(["range", 100, 149]);
  });

  test("a page past the last one is empty, and any other error is thrown", async () => {
    log = { data: null, count: null, error: { code: "PGRST103" } };
    expect(await listAdminActions(client(), {}, 9, 50)).toEqual({ rows: [], total: 0 });
    log = { data: null, count: null, error: { code: "42P01" } };
    expect(listAdminActions(client(), {}, 1, 50)).rejects.toEqual({ code: "42P01" });
  });
});
