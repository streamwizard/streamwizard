import { describe, expect, it } from "bun:test";
import { createClient } from "@supabase/supabase-js";
import type { Database } from "../../types/supabase";
import { listCmsAssets } from "./assets";
import { listCmsContent } from "./content";

// Pages are separate queries. Without a unique last sort field Postgres may
// put rows with equal values in another order each time, so a row shows up on
// two pages and another on none.

/** A real client that answers every request itself and records the query string. */
function recordingClient() {
  const requests: URLSearchParams[] = [];
  const answer = async (url: string | URL | Request) => {
    requests.push(new URL(String(url)).searchParams);
    return new Response("[]", { headers: { "content-type": "application/json", "content-range": "*/0" } });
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
