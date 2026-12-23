import { createAnonClient } from "@repo/supabase/anon";
import { profileLinks } from "@repo/cms";
import { focusPointOf, objectPosition } from "@repo/cms/focus-point";
import { supabaseAdmin } from "@repo/supabase/next/admin";
import {
  listDeletedCmsBylines,
  listPublicCmsAuthors,
  listPublicCmsCategories,
  listPublicCmsTags,
} from "@repo/supabase/queries/cms/published";
import type { PublicTaxonomy } from "./published";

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
  const live = (authors.data ?? []).map((author) => ({
    ...author,
    oldSlugs: author.old.map((redirect) => redirect.old_slug),
    profile: { bio: author.bio, links: profileLinks(author.social_links) },
  }));
  const deleted = (bylines.data ?? []).map((author) => ({ ...author, oldSlugs: undefined, profile: undefined }));
  for (const author of [...live, ...deleted]) {
    const avatar = Array.isArray(author.avatar) ? author.avatar[0] : author.avatar;
    taxonomy.authors[author.id] = {
      id: author.id,
      slug: author.slug,
      oldSlugs: author.oldSlugs,
      name: author.name,
      roleTitle: author.role_title,
      avatarKey: avatar?.key ?? null,
      avatarPosition: avatar ? objectPosition(focusPointOf(avatar)) : undefined,
      profile: author.profile,
    };
  }
  for (const category of categories.data ?? [])
    taxonomy.categories[category.id] = {
      slug: category.slug,
      name: category.name,
      description: category.description,
      oldSlugs: category.old.map((redirect) => redirect.old_slug),
    };
  for (const tag of tags.data ?? []) taxonomy.tags[tag.id] = { slug: tag.slug, name: tag.name };
  return taxonomy;
}
