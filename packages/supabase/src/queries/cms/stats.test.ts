import { beforeEach, expect, test } from "bun:test";
import { createClient } from "@supabase/supabase-js";
import type { Database } from "../../types/supabase";
import { listCmsOldPosts, listCmsPublishedIds } from "./stats";

let sent: URLSearchParams[] = [];
const client = createClient<Database>("http://localhost", "test", {
  global: {
    fetch: (async (url: string) => {
      sent.push(new URL(url).searchParams);
      return Response.json([{ id: "a" }]);
    }) as unknown as typeof fetch,
  },
  auth: { persistSession: false },
});

beforeEach(() => {
  sent = [];
});

test("only posts that are or were on the site are counted", async () => {
  expect(await listCmsPublishedIds(client)).toEqual({ data: ["a"], error: null });
  expect(sent[0]!.get("first_published_at")).toBe("not.is.null");
});

test("an old post is live, had a view, and wasn't updated since", async () => {
  await listCmsOldPosts(client, "2026-07-01T04:00:00.000Z");
  const query = sent[0]!;
  // `!inner` leaves out posts that aren't live or were never counted.
  expect(query.get("select")).toContain("live:cms_content_published!inner(");
  expect(query.get("select")).toContain("stats:cms_content_stats!inner(");
  expect(query.get("live.content_updated_at")).toBe("lt.2026-07-01T04:00:00.000Z");
  expect(query.get("stats.views")).toBe("gt.0");
});
