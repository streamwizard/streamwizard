import { afterAll, beforeEach, describe, expect, spyOn, test } from "bun:test";
import type { AdminActionInsert } from "@repo/supabase/queries/platform/admin-actions";

const ACTOR = "aaaaaaaa-0000-4000-8000-000000000001";
const USER = "bbbbbbbb-0000-4000-8000-000000000002";

let rows: AdminActionInsert[];
let insertFails: boolean;
let reports: { code: string; extra: unknown }[];

const insert = spyOn(await import("@repo/supabase/queries/platform/admin-actions"), "insertAdminAction").mockImplementation(async (_client, row) => {
  if (insertFails) throw new Error("no such table");
  rows.push(row);
});
const report = spyOn(await import("@repo/sentry"), "reportError").mockImplementation((_error, code, extra) => {
  reports.push({ code, extra });
});

const { logged } = await import("./logged");

const row = (fields: Partial<AdminActionInsert>): AdminActionInsert => ({
  actor_user_id: ACTOR,
  action: "users.ban",
  subject_user_id: null,
  target: null,
  result: "done",
  ...fields,
});

beforeEach(() => {
  rows = [];
  reports = [];
  insertFails = false;
});

afterAll(() => {
  insert.mockRestore();
  report.mockRestore();
});

describe("what a row says", () => {
  test("who, what, for whom, on what and that it worked", async () => {
    expect(await logged(ACTOR, "users.ban", { userId: USER, target: 42 }, async () => "answer")).toBe("answer");
    expect(rows).toEqual([row({ subject_user_id: USER, target: "42" })]);
  });

  test("the id of something new comes from the answer", async () => {
    await logged(ACTOR, "nodes.create", (created) => ({ target: created.data.id }), async () => ({ data: { id: "node-1" }, error: null }));
    expect(rows).toEqual([row({ action: "nodes.create", target: "node-1" })]);
  });

  test.each([
    ["an error next to the data", { data: null, error: new Error("db down") }],
    ["an error message", { error: "Couldn't do that." }],
    ["ok: false", { ok: false, error: "The bot is offline." }],
    ["false", false],
    ["null", null],
  ])("an answer with %s failed", async (_name, answer) => {
    expect(await logged(ACTOR, "users.ban", { userId: USER }, async () => answer)).toBe(answer);
    expect(rows).toEqual([row({ subject_user_id: USER, result: "failed" })]);
  });

  test("so did an action that throws, and its error goes on", async () => {
    const failing = logged(ACTOR, "users.ban", { userId: USER }, async () => {
      throw new Error("db down");
    });
    expect(failing).rejects.toThrow("db down");
    await failing.catch(() => {});
    expect(rows).toEqual([row({ subject_user_id: USER, result: "failed" })]);
  });

  test("what an action answers never ends up in it", async () => {
    await logged(ACTOR, "nodes.read-obs-password", { userId: USER, target: "instance-1" }, async () => "hunter2");
    expect(JSON.stringify(rows)).not.toContain("hunter2");
  });
});

describe("when the row can't be written", () => {
  beforeEach(() => {
    insertFails = true;
  });

  test("a screen or a password stays closed", async () => {
    const opening = logged(ACTOR, "nodes.read-obs-password", { userId: USER, target: "instance-1" }, async () => "hunter2");
    expect(opening).rejects.toThrow("nothing was opened");
    await opening.catch(() => {});
    expect(reports.map(({ code }) => code)).toEqual(["admin-log.write"]);
  });

  test("anything else already happened: its answer stands and the missing row is reported", async () => {
    expect(await logged(ACTOR, "users.ban", { userId: USER }, async () => "banned")).toBe("banned");
    expect(reports).toEqual([{ code: "admin-log.write", extra: row({ subject_user_id: USER }) }]);
  });
});

describe("an action the page repeats by itself", () => {
  const save = (target: string, answer: unknown = true) => logged(ACTOR, "cms.save-draft", { target }, async () => answer);

  test("gives one row an hour per target and result", async () => {
    await save("post-1");
    await save("post-1");
    await save("post-2");
    await save("post-1", false);
    expect(rows.map(({ target, result }) => [target, result])).toEqual([
      ["post-1", "done"],
      ["post-2", "done"],
      ["post-1", "failed"],
    ]);
  });

  test("a row that didn't land is tried again the next time", async () => {
    insertFails = true;
    await save("post-3");
    insertFails = false;
    await save("post-3");
    expect(rows).toHaveLength(1);
  });

  test("any other action gives a row every time", async () => {
    await logged(ACTOR, "users.ban", { userId: USER }, async () => true);
    await logged(ACTOR, "users.ban", { userId: USER }, async () => true);
    expect(rows).toHaveLength(2);
  });
});
