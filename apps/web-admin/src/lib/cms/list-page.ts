// Pure: the page number a paged CMS list can really show.

/** What a paged query with `count: "exact"` answers. */
interface ListResult {
  data: unknown[] | null;
  count: number | null;
  status: number;
}

/** PostgREST's answer when the page starts more than one row past the end. It has no count. */
const RANGE_NOT_SATISFIABLE = 416;

/**
 * Reads one page of a list. When that page no longer has any rows (the last
 * post on it was just trashed, or the link is old), reads the last page that
 * does. `page` is the page that was read; a query error comes back as is.
 */
export async function readListPage<R extends ListResult>(
  page: number,
  pageSize: number,
  read: (page: number) => Promise<R>,
): Promise<R & { page: number }> {
  const result = await read(page);
  const pastTheEnd = result.status === RANGE_NOT_SATISFIABLE || result.data?.length === 0;
  if (page <= 1 || !pastTheEnd) return { ...result, page };

  const total = result.count ?? (await read(1)).count ?? 0;
  const lastPage = Math.max(1, Math.ceil(total / pageSize));
  // Always an earlier page, so this ends even if rows keep disappearing meanwhile.
  return readListPage(Math.min(lastPage, page - 1), pageSize, read);
}
