import { createAnonClient } from "@repo/supabase/anon";
import { supabaseAdmin } from "@repo/supabase/next/admin";
import {
  listDeletedCmsBylines,
  listPublicCmsAuthors,
  listPublicCmsCategories,
  listPublicCmsTags,
} from "@repo/supabase/queries/cms/published";
import { authorSameAs, type PublicTaxonomy } from "./published";

/**
 * Server-only, uncached: call getPublicTaxonomy in public.ts instead. Authors,
 * categories and tags by id. Deleted authors are in here too, without their
 * profile links, because live posts keep their credit: look authors up by a
 * post's author_ids, never list them.
 */
export async function loadPublicTaxonomy(): Promise<PublicTaxonomy> {
  const client = createAnonClient();
  const [authors, bylines, categories, tags] = await Promise.all([
    listPublicCmsAuthors(client),
    listDeletedCmsBylines(supabaseAdmin),
    listPublicCmsCategories(client),
    listPublicCmsTags(client),
  ]);
  if (authors.error) throw authors.error;
  if (bylines.error) throw bylines.error;
  if (categories.error) throw categories.error;
  if (tags.error) throw tags.error;
  const taxonomy: PublicTaxonomy = { authors: {}, categories: {}, tags: {} };
  const deleted = (bylines.data ?? []).map((author) => ({ ...author, social_links: null }));
  for (const author of [...(authors.data ?? []), ...deleted]) {
    const avatar = Array.isArray(author.avatar) ? author.avatar[0] : author.avatar;
    taxonomy.authors[author.id] = {
      id: author.id,
      slug: author.slug,
      name: author.name,
      roleTitle: author.role_title,
      avatarKey: avatar?.key ?? null,
      sameAs: authorSameAs(author.social_links),
    };
  }
  for (const category of categories.data ?? [])
    taxonomy.categories[category.id] = { slug: category.slug, name: category.name };
  for (const tag of tags.data ?? []) taxonomy.tags[tag.id] = { slug: tag.slug, name: tag.name };
  return taxonomy;
}
