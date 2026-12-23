import "server-only";
import { authorPath, categoryPath } from "@repo/cms";
import { findAuthor, type AuthorWithPage } from "./author-page";
import { findCategory, type CategoryWithId } from "./category-page";
import type { RawSearchParams } from "./filters";
import { cmsImageUrl } from "./images";
import { postList, type PostList } from "./post-list";
import { getPublicTaxonomy, listPostsOf } from "./public";

// What /authors/<slug> and /categories/<slug> show, from the cached reads. Names and profiles are in
// the taxonomy entry, the posts in one entry per author and per
// category, so a change to a post only makes the pages it is on read the
// database again.

export interface ListPageProps {
  params: Promise<{ slug: string }>;
  searchParams: Promise<RawSearchParams>;
}

/** `moved`: asked for by an old address, so redirect to `path`. */
type Found<Page> = Page & { moved: boolean };

export interface AuthorPageData {
  author: AuthorWithPage;
  list: PostList;
  path: string;
}

/** Null when nobody has or had this address, or their list has no such page. */
export async function loadAuthorPage({ params, searchParams }: ListPageProps): Promise<Found<AuthorPageData> | null> {
  const [{ slug }, search, taxonomy] = await Promise.all([params, searchParams, getPublicTaxonomy()]);
  const author = findAuthor(taxonomy, slug);
  if (!author) return null;
  const list = postList(await listPostsOf("author", author.id), taxonomy, cmsImageUrl, search);
  return list && { author, list, path: authorPath(author.slug), moved: author.slug !== slug };
}

export interface CategoryPageData {
  category: CategoryWithId;
  list: PostList;
  path: string;
}

/** Null when no category has or had this address, or its list has no such page. */
export async function loadCategoryPage({ params, searchParams }: ListPageProps): Promise<Found<CategoryPageData> | null> {
  const [{ slug }, search, taxonomy] = await Promise.all([params, searchParams, getPublicTaxonomy()]);
  const category = findCategory(taxonomy, slug);
  if (!category) return null;
  const list = postList(await listPostsOf("category", category.id), taxonomy, cmsImageUrl, search);
  return list && { category, list, path: categoryPath(category.slug), moved: category.slug !== slug };
}
