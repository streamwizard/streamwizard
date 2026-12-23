import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../types/supabase";
import { withMetrics } from "../../lib/with-metrics";
import type { CmsContentType } from "./content";

/** Who has these slugs: drafts, live posts, ones that moved away and ones that will move there. Service-role client only. */

type DBClient = SupabaseClient<Database>;

/** Posts of a type whose draft has one of these slugs. Nothing keeps two drafts from sharing one. */
export const listCmsDraftSlugHolders = withMetrics(
  "cms_content",
  "select",
  async (client: DBClient, type: CmsContentType, slugs: string[]) =>
    client.from("cms_content").select("id, title, status, slug").eq("type", type).in("slug", slugs).is("deleted_at", null),
);

/** The posts that are live at these slugs: at most one per slug. */
export const listCmsLiveSlugHolders = withMetrics(
  "cms_content_published",
  "select",
  async (client: DBClient, type: CmsContentType, slugs: string[]) =>
    client.from("cms_content_published").select("id:content_id, title, slug").eq("type", type).in("slug", slugs),
);

/** The posts that used to live at these slugs, when their old links lead to them (or will, once they are back on the site). */
export const listCmsRedirectSlugHolders = withMetrics(
  "cms_slug_redirects",
  "select",
  async (client: DBClient, type: CmsContentType, slugs: string[]) =>
    client.from("cms_slug_redirects").select("slug:old_slug, post:cms_content(id, title)").eq("type", type).in("old_slug", slugs),
);

/** The live posts whose planned update moves them to one of these slugs. */
export const listCmsPlannedSlugHolders = withMetrics(
  "cms_content",
  "select",
  async (client: DBClient, type: CmsContentType, slugs: string[]) =>
    client
      .from("cms_content")
      .select("id, title, planned:cms_revisions!cms_content_planned_revision_id_fkey!inner(slug:snapshot->>slug)")
      .eq("type", type)
      .in("planned.snapshot->>slug", slugs),
);
