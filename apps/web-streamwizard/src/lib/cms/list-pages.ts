import "server-only";
import { authorPath } from "@repo/cms";
import { findAuthor, type AuthorWithPage } from "./author-page";
import type { RawSearchParams } from "./filters";
import { cmsImageUrl } from "./images";
import { postList, type PostList } from "./post-list";
import { getPublicTaxonomy, listAuthorPosts } from "./public";

// What /authors/<slug> shows, from the cached reads. Names and profiles are in
// the taxonomy entry, the posts in one entry per author, so a change to a post
// only makes the pages of its own authors read the database again.

export interface ListPageProps {
  params: Promise<{ slug: string }>;
  searchParams: Promise<RawSearchParams>;
}

export interface AuthorPageData {
  author: AuthorWithPage;
  list: PostList;
  path: string;
}

/** Null when nobody has this address, or their list has no such page. */
export async function loadAuthorPage({ params, searchParams }: ListPageProps): Promise<AuthorPageData | null> {
  const [{ slug }, search, taxonomy] = await Promise.all([params, searchParams, getPublicTaxonomy()]);
  const author = findAuthor(taxonomy, slug);
  if (!author) return null;
  const list = postList(await listAuthorPosts(author.id), taxonomy, cmsImageUrl, search);
  return list && { author, list, path: authorPath(author.slug) };
}
