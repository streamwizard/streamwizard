export const CLIP_PAGE_SIZE_OPTIONS = [25, 50, 75, 100] as const;

export type ClipPageSize = (typeof CLIP_PAGE_SIZE_OPTIONS)[number];

export const DEFAULT_CLIP_PAGE_SIZE: ClipPageSize = 25;

export function parseClipPageSize(per_page?: string): ClipPageSize {
  const parsed = per_page ? parseInt(per_page, 10) : DEFAULT_CLIP_PAGE_SIZE;
  return (CLIP_PAGE_SIZE_OPTIONS as readonly number[]).includes(parsed)
    ? (parsed as ClipPageSize)
    : DEFAULT_CLIP_PAGE_SIZE;
}

export function getClipPageRange(pageIndex: number, pageSize: number, showingCount: number, totalCount: number) {
  if (totalCount === 0 || showingCount === 0) {
    return { from: 0, to: 0 };
  }

  const from = (pageIndex - 1) * pageSize + 1;
  const to = from + showingCount - 1;

  return { from, to };
}

/** The page number from the URL: a whole number from 1, or 1 for anything else. */
export function parseClipPage(page?: string): number {
  const parsed = page ? parseInt(page, 10) : 1;
  return parsed >= 1 ? parsed : 1;
}

/** PostgREST answers PGRST103 when a page starts after the last row. */
export function isPastLastClipPage(error: { code?: string }): boolean {
  return error.code === "PGRST103";
}

/** The first page of the same results. */
export function firstClipPageHref(path: string, searchParams: Record<string, string | undefined>): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(searchParams)) {
    if (value && key !== "page") params.set(key, value);
  }
  const query = params.toString();
  return query ? `${path}?${query}` : path;
}
