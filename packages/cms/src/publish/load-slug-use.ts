import type { SupabaseClient } from "@supabase/supabase-js";
import {
  listCmsDraftSlugHolders,
  listCmsLiveSlugHolders,
  listCmsPlannedSlugHolders,
  listCmsRedirectSlugHolders,
} from "@repo/supabase/queries/cms/slugs";
import type { Database } from "@repo/supabase/types/supabase";
import type { ContentType } from "../content-types";
import { isValidSlug } from "../slug";
import { inParts } from "./in-parts";
import { slugUse, type SlugUse } from "./slug-use";

type DBClient = SupabaseClient<Database>;

/** Server-only: who else has the slug of each of these posts, by post id. A slug that isn't valid belongs to nobody. */
export async function loadSlugUses(
  client: DBClient,
  type: ContentType,
  posts: readonly { id: string; slug: string }[],
): Promise<Map<string, SlugUse | null>> {
  const slugs = [...new Set(posts.map((post) => post.slug))].filter(isValidSlug);
  const [live, drafts, planned, moved] = await Promise.all([
    inParts(slugs, (part) => listCmsLiveSlugHolders(client, type, part)),
    inParts(slugs, (part) => listCmsDraftSlugHolders(client, type, part)),
    inParts(slugs, (part) => listCmsPlannedSlugHolders(client, type, part)),
    inParts(slugs, (part) => listCmsRedirectSlugHolders(client, type, part)),
  ]);
  return new Map(
    posts.map(({ id, slug }) => [
      id,
      slugUse(
        id,
        live.find((post) => post.slug === slug) ?? null,
        drafts.filter((post) => post.slug === slug),
        moved.find((redirect) => redirect.slug === slug)?.post,
        planned.filter((post) => post.planned.slug === slug),
      ),
    ]),
  );
}

/** Server-only: who else has post `id`'s slug, for the editor's hint. */
export async function loadSlugUse(client: DBClient, id: string, type: ContentType, slug: string): Promise<SlugUse | null> {
  return (await loadSlugUses(client, type, [{ id, slug }])).get(id) ?? null;
}
