import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../types/supabase";
import { fetchAllPages } from "../../lib/fetch-all-pages";
import { withMetrics } from "../../lib/with-metrics";

/** When the posts that are on the site now went live, and when they changed there. Service-role client only. */

type DBClient = SupabaseClient<Database>;

/** Between two moments: `from` is inclusive, `to` isn't. */
interface Range {
  from: string;
  to: string;
}

const listFirstPublishesPage = withMetrics(
  "cms_content_published",
  "select",
  async (client: DBClient, range: Range, first: number, last: number) =>
    client
      .from("cms_content_published")
      .select("id:content_id, type, title, first_published_at")
      .gte("first_published_at", range.from)
      .lt("first_published_at", range.to)
      .order("first_published_at")
      .order("content_id")
      .range(first, last),
);

/** The live posts that went live for the first time in this range, with the title they have on the site. Throws. */
export async function listCmsFirstPublishes(client: DBClient, range: Range) {
  return fetchAllPages((first, last) => listFirstPublishesPage(client, range, first, last));
}

const listVersionsPutLivePage = withMetrics(
  "cms_revisions",
  "select",
  async (client: DBClient, range: Range, first: number, last: number) =>
    client
      .from("cms_revisions")
      .select(
        "created_at, post:cms_content!cms_revisions_content_id_fkey!inner(id, type, published:cms_content_published!inner(title, first_published_at))",
      )
      .eq("kind", "publish")
      .gte("created_at", range.from)
      .lt("created_at", range.to)
      .order("created_at")
      .order("id")
      .range(first, last),
);

/**
 * Every time in this range that a version of a post went on the site, small
 * fixes included, for the posts that are live now. The first publish is one of
 * them: then `created_at` is the post's `first_published_at`. Throws.
 */
export async function listCmsVersionsPutLive(client: DBClient, range: Range) {
  return fetchAllPages((first, last) => listVersionsPutLivePage(client, range, first, last));
}
