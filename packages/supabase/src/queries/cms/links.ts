import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../types/supabase";
import { withMetrics } from "../../lib/with-metrics";

/** Links between posts: who links to one, and where it lives. Service-role client only. */

type DBClient = SupabaseClient<Database>;
export type CmsLinkedFromRow = Database["public"]["Functions"]["cms_linked_from"]["Returns"][number];

/**
 * Every post that links to this one or shows it under Related, on the site and
 * in drafts. Reads every stored body, so ask when someone opens something, not
 * on a page load.
 */
export const listCmsLinkedFrom = withMetrics(
  "cms_content",
  "select",
  async (
    client: DBClient,
    contentId: string,
    /** CONTENT_BASE_PATHS from @repo/cms. */
    basePaths: Record<string, string>,
    /** The site's host. Without it only links like "/guides/setup" are found, no full addresses. */
    siteHost: string | null,
    signal: AbortSignal,
  ) =>
    client
      .rpc("cms_linked_from", {
        p_content_id: contentId,
        p_base_paths: basePaths,
        p_site_host: siteHost ?? undefined,
      })
      .abortSignal(signal),
);

/** Where a post is on the site (null when it isn't) and the old slugs that belong to it. */
export const getCmsAddresses = withMetrics(
  "cms_content",
  "select",
  async (client: DBClient, contentId: string, signal: AbortSignal) =>
    client
      .from("cms_content")
      .select("type, slug, published:cms_content_published(slug), old:cms_slug_redirects(old_slug)")
      .eq("id", contentId)
      .abortSignal(signal)
      .maybeSingle(),
);
