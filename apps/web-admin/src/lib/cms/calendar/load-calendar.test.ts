import { afterAll, expect, mock, test } from "bun:test";
import { createClient } from "@supabase/supabase-js";
import type { Database } from "@repo/supabase/types/supabase";

const realSentry = await import("@repo/sentry");
const reported: unknown[] = [];
mock.module("@repo/sentry", () => ({ ...realSentry, reportError: (error: unknown) => void reported.push(error) }));
const { loadCalendar } = await import("./load-calendar");
afterAll(() => {
  mock.module("@repo/sentry", () => realSentry);
});

const NOW = Date.parse("2026-10-20T12:00:00Z");

/** Answers what each of the five queries asks for. */
function clientWith(rows: Partial<Record<"scheduled" | "planned" | "wrong" | "first" | "putLive", unknown[]>>, down?: string) {
  const answer = async (url: string | URL | Request) => {
    const { pathname, searchParams } = new URL(String(url));
    const query = pathname.endsWith("cms_content_published")
      ? "first"
      : pathname.endsWith("cms_revisions")
        ? "putLive"
        : searchParams.has("or")
          ? "wrong"
          : searchParams.has("status")
            ? "scheduled"
            : "planned";
    if (query === down) return Response.json({ message: "down" }, { status: 400 });
    return Response.json(rows[query] ?? []);
  };
  return createClient<Database>("http://localhost", "test", {
    global: { fetch: answer as typeof fetch },
    auth: { persistSession: false },
  });
}

const load = (rows: Parameters<typeof clientWith>[0]) => loadCalendar(clientWith(rows), null, NOW);
const lines = ({ entries }: Awaited<ReturnType<typeof load>>) => entries.map(({ kind, id, title, at }) => [kind, id, title, at]);

test("a first publish is one line, and every version after it an update, by the title on the site", async () => {
  const first_published_at = "2026-10-01T09:00:00.123456+00:00";
  const post = { id: "a", type: "guide", published: { title: "On the site", first_published_at } };
  const result = await load({
    first: [{ id: "a", type: "guide", title: "On the site", first_published_at }],
    putLive: [
      { created_at: first_published_at, post },
      { created_at: "2026-10-02T09:00:00+00:00", post },
    ],
  });
  expect(lines(result)).toEqual([
    ["live", "a", "On the site", first_published_at],
    ["updated", "a", "On the site", "2026-10-02T09:00:00+00:00"],
  ]);
  expect(result.problems).toEqual([]);
});

test("a post that failed is on the day it should have gone live, and in the list of problems", async () => {
  const failed = { id: "f", type: "blog", title: "Failed", publish_at: null, planned_revision_id: null, schedule_error: "slug_taken" };
  const failure = { publish_at: "2026-10-19T09:00:00+00:00", retry_at: null, problems: [] };
  const result = await load({
    wrong: [
      { ...failed, status: "draft", failure },
      { ...failed, id: "u", status: "published", failure },
      // From before the times of failures were kept.
      { ...failed, id: "old", status: "draft", failure: null },
    ],
  });
  expect(lines(result)).toEqual([
    ["failed", "f", "Failed", failure.publish_at],
    ["failed", "u", "Failed", failure.publish_at],
  ]);
  expect(result.entries[0]?.reason).toContain("already uses its slug");
  expect(result.problems.map(({ id, live, due }) => [id, live, due])).toEqual([
    ["f", false, failure.publish_at],
    ["u", true, failure.publish_at],
    ["old", false, null],
  ]);
});

test("a late post stays on its day and says how late it is; one that is just due isn't a problem yet", async () => {
  const late = { id: "l", type: "blog", title: "Late", publish_at: "2026-10-20T11:30:00+00:00" };
  const due = { id: "d", type: "blog", title: "Due", publish_at: "2026-10-20T11:59:00+00:00" };
  const waiting = { status: "scheduled", planned_revision_id: null, schedule_error: null, failure: null };
  const result = await load({
    scheduled: [late, due],
    planned: [{ id: "p", type: "blog", publish_at: "2026-10-20T10:00:00+00:00", version: { id: "v", title: "As planned" } }],
    wrong: [
      { ...late, ...waiting },
      { ...due, ...waiting },
    ],
  });
  expect(result.entries.map(({ kind, title, lateMinutes }) => [kind, title, lateMinutes])).toEqual([
    ["scheduled", "Late", 30],
    ["scheduled", "Due", null],
    ["planned", "As planned", 120],
  ]);
  expect(result.problems.map(({ id, notice }) => [id, notice])).toEqual([["l", { kind: "late", minutes: 30, retrying: false }]]);
});

test("a type this version doesn't know is left out and reported", async () => {
  const result = await load({ scheduled: [{ id: "n", type: "podcast", title: "New", publish_at: "2026-10-21T09:00:00+00:00" }] });
  expect([result.entries, reported.length]).toEqual([[], 1]);
});

test.each(["scheduled", "planned", "wrong", "first", "putLive"])("throws when the %s query fails, instead of leaving posts out", async (query) => {
  await expect(loadCalendar(clientWith({}, query), null, NOW)).rejects.toMatchObject({ message: "down" });
});
