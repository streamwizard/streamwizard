import { filtersHref, type ContentFilters, type RawSearchParams } from "./filters";
import type { ContentCard, PublishedCardRow } from "./published";

// Pure: how /blog, /guides and /minecraft-challenges split into pages. The
// page lives in the URL (?page=2) next to the filters, and like them it is
// worked out over the whole cached list, so a page never costs a query.

export const INDEX_PAGE_SIZE = 60;

/** The ?page= in a URL: 1 when there is none, null when it isn't a page number. */
export function parsePageNumber(params: RawSearchParams): number | null {
  const raw = Array.isArray(params.page) ? params.page[0] : params.page;
  if (raw === undefined) return 1;
  return /^[1-9]\d{0,5}$/.test(raw) ? Number(raw) : null;
}

/** Page 1 is the index itself, so it has one address. */
export function indexPageHref(path: string, filters: ContentFilters, page: number): string {
  const href = filtersHref(path, filters);
  if (page <= 1) return href;
  return `${href}${href.includes("?") ? "&" : "?"}page=${page}`;
}

export interface IndexPage {
  page: number;
  pageCount: number;
  /** On top of page 1 only, and in no page's grid. */
  featured: ContentCard | null;
  grid: ContentCard[];
}

/**
 * One page of an index, or null when there is no such page. The featured post
 * comes out before the list is cut, so it shows once wherever it would have
 * been, and every page's grid is full but the last.
 */
export function indexPage(cards: ContentCard[], featured: ContentCard | null, page: number | null): IndexPage | null {
  const rest = featured ? cards.filter((card) => card.id !== featured.id) : cards;
  const pageCount = Math.max(1, Math.ceil(rest.length / INDEX_PAGE_SIZE));
  if (page === null || page > pageCount) return null;
  const start = (page - 1) * INDEX_PAGE_SIZE;
  return {
    page,
    pageCount,
    featured: page === 1 ? featured : null,
    grid: rest.slice(start, start + INDEX_PAGE_SIZE),
  };
}

/** The numbers to link: first, last and the ones around the current page, with "gap" where some are left out. */
export function pageLinks(page: number, pageCount: number): (number | "gap")[] {
  const links: (number | "gap")[] = [];
  let previous = 0;
  for (let number = 1; number <= pageCount; number += 1) {
    if (number !== 1 && number !== pageCount && Math.abs(number - page) > 1) continue;
    // A gap of one number takes as much room as the number.
    if (number - previous === 2) links.push(number - 1);
    else if (number - previous > 2) links.push("gap");
    links.push(number);
    previous = number;
  }
  return links;
}

/**
 * A row as the cached list keeps it. `assets` holds every image in the post
 * and a card only shows the cover, so the rest is dropped: Next doesn't cache
 * an entry over 2 MB, and this list has every post of its type.
 */
export function slimCardRow(row: PublishedCardRow): PublishedCardRow {
  const { cover, assets } = row as { cover: { asset_id?: string } | null; assets: Record<string, unknown> | null };
  const id = cover?.asset_id;
  return { ...row, assets: id && assets?.[id] ? { [id]: assets[id] } : {} };
}
