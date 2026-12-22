import type { Metadata } from "next";
import { NO_FILTERS, type RawSearchParams } from "./filters";
import { indexPage, indexPageHref, parsePageNumber } from "./index-pages";
import { isListable, toCard, type ContentCard, type ListedRow, type PublicTaxonomy } from "./published";

// Pure: a page that lists posts of every type because they share something,
// like their author. Same page size and ?page= as the indexes.

export interface PostList {
  page: number;
  pageCount: number;
  /** The posts on this page. */
  cards: ContentCard[];
  /** False without a post search engines may list: the page has nothing of its own for them. */
  listable: boolean;
}

/** One page of the list, or null when there is no such page. */
export function postList(
  rows: ListedRow[],
  taxonomy: PublicTaxonomy,
  imageUrl: (key: string) => string,
  params: RawSearchParams,
): PostList | null {
  const view = indexPage(
    rows.map((row) => toCard(row, taxonomy, imageUrl)),
    null,
    parsePageNumber(params),
  );
  return view && { page: view.page, pageCount: view.pageCount, cards: view.grid, listable: rows.some(isListable) };
}

export function postListHref(path: string, page: number): string {
  return indexPageHref(path, NO_FILTERS, page);
}

/** Every page is its own canonical, like page 2 of an index. */
export function postListMetadata(
  { title, description, path }: { title: string; description: string; path: string },
  list: PostList,
  absoluteUrl: (path: string) => string,
): Metadata {
  return {
    title: list.page > 1 ? `${title}, page ${list.page}` : title,
    description: shortDescription(description),
    alternates: { canonical: absoluteUrl(postListHref(path, list.page)) },
    ...(list.listable ? {} : { robots: { index: false, follow: true } }),
  };
}

const MAX_DESCRIPTION = 155;

/** One line, cut after a word when it's longer than a search result shows. */
export function shortDescription(text: string): string {
  const line = text.replace(/\s+/g, " ").trim();
  if (line.length <= MAX_DESCRIPTION) return line;
  const cut = line.slice(0, MAX_DESCRIPTION);
  const space = cut.lastIndexOf(" ");
  return `${(space > 0 ? cut.slice(0, space) : cut).replace(/[\s,;:.]+$/, "")}…`;
}
