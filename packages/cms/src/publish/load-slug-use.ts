import type { SupabaseClient } from "@supabase/supabase-js";
import {
  listCmsDraftSlugHolders,
  listCmsPlannedSlugHolders,
  selectCmsLiveSlugHolder,
  selectCmsRedirectSlugHolder,
} from "@repo/supabase/queries/cms/slugs";
import type { Database } from "@repo/supabase/types/supabase";
import type { ContentType } from "../content-types";
import { slugUse, type SlugUse } from "./slug-use";

/** Server-only: who else has post `id`'s slug, for the editor's hint and the publish check. */
export async function loadSlugUse(
  client: SupabaseClient<Database>,
  id: string,
  type: ContentType,
  slug: string,
): Promise<SlugUse | null> {
  const [live, drafts, planned, moved] = await Promise.all([
    selectCmsLiveSlugHolder(client, type, slug),
    listCmsDraftSlugHolders(client, type, slug),
    listCmsPlannedSlugHolders(client, type, slug),
    selectCmsRedirectSlugHolder(client, type, slug),
  ]);
  if (live.error) throw live.error;
  if (drafts.error) throw drafts.error;
  if (planned.error) throw planned.error;
  if (moved.error) throw moved.error;
  return slugUse(id, live.data, drafts.data, moved.data?.post, planned.data);
}
