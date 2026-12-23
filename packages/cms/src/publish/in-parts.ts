/** Slugs and ids travel in the request's URL, so a long list goes in parts. */
const VALUES_PER_QUERY = 50;

/** Every row of a query that takes a list, asked in parts at the same time. Throws when one fails. */
export async function inParts<T>(
  values: string[],
  query: (part: string[]) => PromiseLike<{ data: T[] | null; error: unknown }>,
): Promise<T[]> {
  const parts = Array.from({ length: Math.ceil(values.length / VALUES_PER_QUERY) }, (_, index) =>
    values.slice(index * VALUES_PER_QUERY, (index + 1) * VALUES_PER_QUERY),
  );
  const answers = await Promise.all(
    parts.map(async (part) => {
      const { data, error } = await query(part);
      if (error) throw error;
      return data ?? [];
    }),
  );
  return answers.flat();
}
