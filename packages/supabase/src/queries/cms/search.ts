import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../types/supabase";
import { withMetrics } from "../../lib/with-metrics";
import { listCmsContentByIds, type CmsContentListFilters, type CmsContentListRow, type CmsContentSort } from "./content";

/** Searching posts and guides by everything in them (cms_search_content). Service-role client only. */

type DBClient = SupabaseClient<Database>;

export interface CmsContentSearchFilters extends Omit<CmsContentListFilters, "sort" | "status"> {
  /** Empty finds every post the filters let through. */
  search: string;
  /** 'changed': live posts edited after they were last published. */
  status?: CmsContentListFilters["status"] | "changed";
  /** Best match first, unless another order is asked for. */
  sort?: CmsContentSort | "relevance";
}

/** A row of the admin list, and where in the text the search found it. */
export interface CmsContentSearchRow extends CmsContentListRow {
  /** The guide section that matched, null for a post's own text or when only the title or details matched. */
  section_title: string | null;
  /** The piece of text around the match. */
  snippet: string | null;
}

/** One page of posts that match every word, with the number of matches on all pages. */
export const searchCmsContent = withMetrics(
  "cms_content",
  "select",
  async (client: DBClient, filters: CmsContentSearchFilters, page: number, pageSize: number) => {
    const found = await client.rpc("cms_search_content", {
      p_query: filters.search,
      p_type: filters.type,
      p_status: filters.status,
      p_review_state: filters.reviewState,
      p_author_id: filters.authorId,
      p_category_id: filters.categoryId,
      p_trash: filters.trash,
      p_sort: filters.sort ?? "relevance",
      p_limit: pageSize,
      p_offset: (page - 1) * pageSize,
    });
    if (found.error || found.data.length === 0) return { ...found, data: [] as CmsContentSearchRow[], count: null };

    const rows = await listCmsContentByIds(
      client,
      found.data.map((match) => match.id),
    );
    if (rows.error) return { ...rows, data: [] as CmsContentSearchRow[], count: null };

    const byId = new Map(rows.data.map((row) => [row.id, row]));
    return {
      ...rows,
      data: found.data.flatMap((match): CmsContentSearchRow[] => {
        const row = byId.get(match.id);
        return row ? [{ ...row, section_title: match.section_title, snippet: match.snippet }] : [];
      }),
      count: found.data[0]?.total ?? null,
    };
  },
);
