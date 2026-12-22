"use server";

import { z } from "zod";
import { withKnownType, type ContentType } from "@repo/cms";
import { reportError } from "@repo/sentry";
import { guidSchema } from "@repo/schemas/ids";
import { supabaseAdmin } from "@repo/supabase/next/admin";
import { listCmsContentByIds, type CmsContentListRow } from "@repo/supabase/queries/cms/content";
import { searchCmsContent } from "@repo/supabase/queries/cms/search";
import { toDataError, type DataResult } from "@/lib/actions/action-error";
import { parseCmsInput, requireCmsAdmin } from "@/lib/cms/action";
import { MAX_RECENT_POSTS } from "@/lib/cms/recent-posts";
import type { PalettePost } from "@/types/cms";

const MAX_RESULTS = 6;

// Longer input is cut, not refused: the command menu sends whatever was typed.
const querySchema = z.string().transform((query) => query.trim().slice(0, 300));
const recentSchema = z.array(guidSchema).max(MAX_RECENT_POSTS);

/** The rows the menu can show. */
const shown = <Row extends CmsContentListRow>(rows: Row[]) =>
  withKnownType(rows, (error) => reportError(error, "cms.palette"));

const palettePost = (row: CmsContentListRow & { type: ContentType }): PalettePost => ({
  id: row.id,
  type: row.type,
  status: row.status as PalettePost["status"],
  title: row.title,
  match: null,
});

/** Posts for the command menu: the same search the posts list runs, cut to a handful. */
export async function searchPostsForPalette(query: string): Promise<DataResult<PalettePost[]>> {
  try {
    await requireCmsAdmin();
    const search = parseCmsInput(querySchema, query);
    if (search.length < 2) return { data: [], error: null };

    const { data, error } = await searchCmsContent(supabaseAdmin, { search }, 1, MAX_RESULTS);
    if (error) throw error;
    return {
      data: shown(data).map((row) => ({ ...palettePost(row), match: { section: row.section_title, snippet: row.snippet } })),
      error: null,
    };
  } catch (error) {
    return toDataError(error, "cms.palette-search", "Couldn't search posts. Try again?");
  }
}

/** The posts this browser opened last, as they are now and in the order given. Trashed ones are left out. */
export async function recentPostsForPalette(ids: string[]): Promise<DataResult<PalettePost[]>> {
  try {
    await requireCmsAdmin();
    const wanted = parseCmsInput(recentSchema, ids);
    if (wanted.length === 0) return { data: [], error: null };

    const { data, error } = await listCmsContentByIds(supabaseAdmin, wanted);
    if (error) throw error;
    const byId = new Map(shown(data).filter((row) => !row.deleted_at).map((row) => [row.id, palettePost(row)]));
    return { data: wanted.flatMap((id) => byId.get(id) ?? []), error: null };
  } catch (error) {
    return toDataError(error, "cms.palette-recent", "Couldn't load your recent posts.");
  }
}
