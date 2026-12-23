import { describe, expect, it } from "bun:test";
import { createClient } from "@supabase/supabase-js";
import type { Database } from "../../types/supabase";
import { listCmsAssets } from "./assets";
import { listCmsContent } from "./content";
import { listCmsPlannedUpdates, listCmsScheduledPosts, listCmsScheduleProblems } from "./schedule";
import { listCmsFirstPublishes, listCmsVersionsPutLive } from "./went-live";

// Pages are separate queries. Without a unique last sort field Postgres may
// put rows with equal values in another order each time, so a row shows up on
// two pages and another on none.

/** A real client that answers every request itself and records the query string. */
function recordingClient(rows: unknown[] = []) {
  const requests: URLSearchParams[] = [];
  const answer = async (url: string | URL | Request) => {
    requests.push(new URL(String(url)).searchParams);
    return new Response(JSON.stringify(rows), { headers: { "content-type": "application/json", "content-range": "*/0" } });
  };
  const client = createClient<Database>("http://localhost", "test", {
    global: { fetch: answer as typeof fetch },
    auth: { persistSession: false },
  });
  return { client, requests };
}

it("the posts list says when the content last changed, for its badges", async () => {
  const { client, requests } = recordingClient();
  await listCmsContent(client, {}, 1, 25);
  expect(requests[0]?.get("select")?.split(",")).toContain("draft_saved_at");
});

it("scheduled posts are the ones with a planned update too", async () => {
  const { client, requests } = recordingClient();
  await listCmsContent(client, { status: "scheduled" }, 1, 25);
  expect(requests[0]?.get("or")).toBe("(status.eq.scheduled,planned_revision_id.not.is.null)");
  await listCmsContent(client, { status: "published" }, 1, 25);
  expect([requests[1]?.get("status"), requests[1]?.get("or")]).toEqual(["eq.published", null]);
});

it("planned updates come soonest first, within the asked days", async () => {
  const row = { id: "a", type: "guide", publish_at: "2027-01-04T09:00:00Z", version: { id: "v", title: "OBS 32" } };
  const { client, requests } = recordingClient([row]);
  const { data } = await listCmsPlannedUpdates(client, { from: "2027-01-01", to: "2027-02-01" });
  expect(data).toEqual([{ id: "a", type: "guide", publish_at: row.publish_at, title: "OBS 32", revision_id: "v" }]);
  expect(requests[0]?.getAll("publish_at")).toEqual(["gte.2027-01-01", "lt.2027-02-01"]);
  expect(requests[0]?.get("order")).toBe("publish_at.asc,id.asc");
  expect(requests[0]?.get("deleted_at")).toBe("is.null");
});

it("scheduled posts, first publishes and updates are read for a range, in an order that never changes", async () => {
  const range = { from: "2027-01-01", to: "2027-02-01" };
  const { client, requests } = recordingClient();
  await listCmsScheduledPosts(client, range);
  await listCmsFirstPublishes(client, range);
  await listCmsVersionsPutLive(client, range);
  expect(["publish_at", "first_published_at", "created_at"].map((column, index) => requests[index]?.getAll(column))).toEqual(
    Array.from({ length: 3 }, () => ["gte.2027-01-01", "lt.2027-02-01"]),
  );
  expect(requests.map((request) => request.get("order"))).toEqual([
    "publish_at.asc,id.asc",
    "first_published_at.asc,content_id.asc",
    "created_at.asc,id.asc",
  ]);
  expect([requests[0]?.get("status"), requests[0]?.get("deleted_at"), requests[2]?.get("kind")]).toEqual([
    "eq.scheduled",
    "is.null",
    "eq.publish",
  ]);
});

it("schedules that went wrong are the failed ones and the ones over their time", async () => {
  const { client, requests } = recordingClient();
  await listCmsScheduleProblems(client, "2027-01-01T09:00:00.000Z");
  expect(requests[0]?.get("or")).toBe(
    '(schedule_error.not.is.null,and(publish_at.lt."2027-01-01T09:00:00.000Z",or(status.eq.scheduled,planned_revision_id.not.is.null)))',
  );
});

describe("paged CMS lists sort by id last", () => {
  const cases: [string, string, (client: ReturnType<typeof recordingClient>["client"]) => Promise<unknown>][] = [
    ["posts, last edited", "updated_at.desc,id.asc", (c) => listCmsContent(c, {}, 2, 25)],
    [
      "posts, last published",
      "first_published_at.desc.nullslast,id.asc",
      (c) => listCmsContent(c, { sort: "published" }, 2, 25),
    ],
    ["posts, by title", "title.asc,id.asc", (c) => listCmsContent(c, { sort: "title" }, 2, 25)],
    ["images", "created_at.desc,id.asc", (c) => listCmsAssets(c, { search: "cover" }, 2, 25)],
  ];

  for (const [name, order, run] of cases) {
    it(name, async () => {
      const { client, requests } = recordingClient();
      await run(client);
      expect(requests).toHaveLength(1);
      expect(requests[0]?.get("order")).toBe(order);
      expect(requests[0]?.get("offset")).toBe("25");
    });
  }
});
