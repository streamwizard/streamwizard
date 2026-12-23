import { cache } from "react";
import { unstable_cache } from "next/cache";
import { slimCardRow } from "./index-pages";
import { cmsTags, contentPath, withKnownType, type ContentType } from "@repo/cms";
import { reportError } from "@repo/sentry";
import { createAnonClient } from "@repo/supabase/anon";
import {
  getCmsSlugRedirect,
  getPublishedCmsContent,
  listPublishedCmsAddresses,
  listPublishedCmsContent,
  listPublishedCmsContentByIds,
  listPublishedCmsContentWith,
  listPublishedCmsSitemap,
} from "@repo/supabase/queries/cms/published";
import { isListable, type ListedRow, type PublishedCardRow, type PublishedRow } from "./published";
import { loadPublicTaxonomy } from "./taxonomy";

// Server-only. Every read the public blog, guides and challenges make, cached per
// container (option A in docs/cms-plan.md): the pages stay dynamic for the
// CSP nonce, the data doesn't hit the database again until a tag it carries
// is refreshed by POST /api/revalidate, or an hour passes.
//
// The tags are fixed when an entry is made, so each read is tagged with what
// it can know up front: a lookup by slug can't know the post's id yet, so it
// carries the list tag of its type (every publish, update or unpublish of
// that type refreshes it). Related cards are looked up by id and carry each
// id's tag.

const HOUR = 3600;

/** For reads of any type: a post this version can't show yet is left out and reported. */
const known = <Row extends { type: unknown }>(rows: Row[]) =>
  withKnownType(rows, (error) => reportError(error, "cms: unknown type"));

async function readPost(type: ContentType, slug: string): Promise<PublishedRow | null> {
  const { data, error } = await getPublishedCmsContent(createAnonClient(), type, slug);
  if (error) throw error;
  return data as PublishedRow | null;
}

/**
 * The live post at `slug`, or null. Only an address on the list of live posts
 * gets a cache entry, which is a file on disk. Every other address is looked up
 * each time: that finds a post newer than the list, and stores nothing for an
 * address that doesn't exist.
 */
export const getPublishedPost = cache(async (type: ContentType, slug: string): Promise<PublishedRow | null> => {
  const listed = (await listPublishedPosts(type)).some((post) => post.slug === slug);
  if (!listed) return readPost(type, slug);
  return unstable_cache(() => readPost(type, slug), ["cms-post", type, slug], {
    tags: [cmsTags.all, cmsTags.list(type)],
    revalidate: HOUR,
  })();
});

/** The current slug of a post that used to live at `slug`, or null. Not cached: any address that isn't live ends up here. */
export async function getCurrentSlug(type: ContentType, slug: string): Promise<string | null> {
  const { data, error } = await getCmsSlugRedirect(createAnonClient(), type, slug);
  if (error) throw error;
  return data && data.type === type ? data.slug : null;
}

/** Every published post of a type, in index order. The index pages, search and filters all work on this one entry. */
export const listPublishedPosts = (type: ContentType) =>
  unstable_cache(
    async (): Promise<PublishedCardRow[]> => {
      const rows = await listPublishedCmsContent(createAnonClient(), type);
      return (rows as PublishedCardRow[]).map(slimCardRow);
    },
    ["cms-list", type],
    { tags: [cmsTags.all, cmsTags.list(type)], revalidate: HOUR },
  )();

/**
 * The published posts of every type by one author or in one category, newest
 * first. Look the id up first: a made-up one would get an entry too.
 */
export const listPostsOf = (kind: "author" | "category", id: string) =>
  unstable_cache(
    async (): Promise<ListedRow[]> => {
      const rows = await listPublishedCmsContentWith(createAnonClient(), `${kind}_ids`, id);
      return known(rows as ListedRow[]).map(slimCardRow);
    },
    [`cms-${kind}`, id],
    { tags: [cmsTags.all, cmsTags[kind](id)], revalidate: HOUR },
  )();

export const listPostsById = (ids: string[]) => {
  const unique = [...new Set(ids)].sort();
  if (unique.length === 0) return Promise.resolve([] as PublishedCardRow[]);
  return unstable_cache(
    async (): Promise<PublishedCardRow[]> => {
      const { data, error } = await listPublishedCmsContentByIds(createAnonClient(), unique);
      if (error) throw error;
      return known((data ?? []) as PublishedCardRow[]);
    },
    ["cms-by-id", ...unique],
    { tags: [cmsTags.all, ...unique.map((id) => cmsTags.content(id))], revalidate: HOUR },
  )();
};

/** Next refuses an entry with more than 128 tags. */
const IDS_PER_ENTRY = 100;

/**
 * Where the posts a page links to live now, by id. One that isn't live is left
 * out. Tagged with each of them, so a rename refreshes this and nothing else
 * has to know who links to it.
 */
export async function listPostPaths(ids: string[]): Promise<Map<string, string>> {
  const unique = [...new Set(ids)].sort();
  const parts = Array.from({ length: Math.ceil(unique.length / IDS_PER_ENTRY) }, (_, index) =>
    unique.slice(index * IDS_PER_ENTRY, (index + 1) * IDS_PER_ENTRY),
  );
  const paths = await Promise.all(
    parts.map((part) =>
      unstable_cache(
        async (): Promise<[id: string, path: string][]> => {
          const { data, error } = await listPublishedCmsAddresses(createAnonClient(), part);
          if (error) throw error;
          return known(data ?? []).map((post) => [post.content_id, contentPath(post.type, post.slug)]);
        },
        ["cms-paths", ...part],
        { tags: [cmsTags.all, ...part.map((id) => cmsTags.content(id))], revalidate: HOUR },
      )(),
    ),
  );
  return new Map(paths.flat());
}

/** Authors, categories and tags by id. Small, read by every CMS page. */
export const getPublicTaxonomy = unstable_cache(loadPublicTaxonomy, ["cms-taxonomy"], {
  tags: [cmsTags.all, cmsTags.taxonomy],
  revalidate: HOUR,
});

export interface SitemapEntry {
  type: ContentType;
  slug: string;
  authorIds: string[];
  categoryIds: string[];
  lastModified: string;
}

/** Indexable published posts. */
export const listSitemapEntries = unstable_cache(
  async (): Promise<SitemapEntry[]> => {
    const { data, error } = await listPublishedCmsSitemap(createAnonClient());
    if (error) throw error;
    return known(data ?? [])
      .filter(isListable)
      .map((row) => ({
        type: row.type,
        slug: row.slug,
        authorIds: row.author_ids,
        categoryIds: row.category_ids,
        lastModified: row.content_updated_at,
      }));
  },
  ["cms-sitemap"],
  { tags: [cmsTags.all, cmsTags.sitemap], revalidate: HOUR },
);
