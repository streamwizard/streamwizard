import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../types/supabase";
import { withMetrics } from "../../lib/with-metrics";
import type { CmsContentType } from "./content";

/** Who has a slug: a draft, a live post, one that moved away or one that will move there. Service-role client only. */

type DBClient = SupabaseClient<Database>;

/** Posts of a type whose draft has this slug. Nothing keeps two drafts from sharing one. */
export const listCmsDraftSlugHolders = withMetrics(
  "cms_content",
  "select",
  async (client: DBClient, type: CmsContentType, slug: string) =>
    client
      .from("cms_content")
      .select("id, title, status")
      .eq("type", type)
      .eq("slug", slug)
      .is("deleted_at", null)
      .limit(20),
);

/** The post that is live at this slug: at most one per type. */
export const selectCmsLiveSlugHolder = withMetrics(
  "cms_content_published",
  "select",
  async (client: DBClient, type: CmsContentType, slug: string) =>
    client.from("cms_content_published").select("id:content_id, title").eq("type", type).eq("slug", slug).maybeSingle(),
);

/** The post that used to live at this slug, when its old links lead to it (or will, once it is back on the site). */
export const selectCmsRedirectSlugHolder = withMetrics(
  "cms_slug_redirects",
  "select",
  async (client: DBClient, type: CmsContentType, slug: string) =>
    client
      .from("cms_slug_redirects")
      .select("post:cms_content(id, title)")
      .eq("type", type)
      .eq("old_slug", slug)
      .maybeSingle(),
);

/** The live posts whose planned update moves them to this slug. */
export const listCmsPlannedSlugHolders = withMetrics(
  "cms_content",
  "select",
  async (client: DBClient, type: CmsContentType, slug: string) =>
    client
      .from("cms_content")
      .select("id, title, planned:cms_revisions!cms_content_planned_revision_id_fkey!inner(id)")
      .eq("type", type)
      .eq("planned.snapshot->>slug", slug)
      .limit(20),
);
