/** Ids travel in the request URL, which the API gateway caps at about 8 kB. */
const IDS_PER_REQUEST = 100;

/**
 * Runs a query for any number of ids, `idsPerRequest` at a time, and answers
 * the rows of all of them. Throws when one of the requests fails.
 */
export async function readByIds<T>(
  ids: Iterable<string>,
  read: (ids: string[]) => PromiseLike<{ data: T[] | null; error: unknown }>,
  idsPerRequest: number = IDS_PER_REQUEST,
): Promise<T[]> {
  const unique = [...new Set(ids)];
  const rows: T[] = [];
  for (let i = 0; i < unique.length; i += idsPerRequest) {
    const { data, error } = await read(unique.slice(i, i + idsPerRequest));
    if (error) throw error;
    rows.push(...(data ?? []));
  }
  return rows;
}
