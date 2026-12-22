import type { ContentType } from "@repo/cms";
import { supabaseAdmin } from "@repo/supabase/next/admin";
import {
  listCmsDraftSlugHolders,
  selectCmsLiveSlugHolder,
  selectCmsRedirectSlugHolder,
} from "@repo/supabase/queries/cms/content";
import { slugUse, type SlugUse } from "@/lib/cms/publish/slug-use";

/** Server-only: who else has post `id`'s slug, for the editor's hint and the publish check. */
export async function loadSlugUse(id: string, type: ContentType, slug: string): Promise<SlugUse | null> {
  const [live, drafts, moved] = await Promise.all([
    selectCmsLiveSlugHolder(supabaseAdmin, type, slug),
    listCmsDraftSlugHolders(supabaseAdmin, type, slug),
    selectCmsRedirectSlugHolder(supabaseAdmin, type, slug),
  ]);
  if (live.error) throw live.error;
  if (drafts.error) throw drafts.error;
  if (moved.error) throw moved.error;
  return slugUse(id, live.data, drafts.data, moved.data?.post);
}
