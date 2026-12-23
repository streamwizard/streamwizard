// For tests: a stand-in for the service-role client that filters rows the way
// the queries of the publish checks do (.eq, .is and .in), so they run against real answers.

type Row = Record<string, unknown>;

export interface CmsLinkTables {
  cms_content: Row[];
  cms_content_published: Row[];
  cms_slug_redirects: Row[];
  cms_assets?: Row[];
  /** Looking up where links lead fails with this. Everything else still works. */
  error?: Error;
  /** Every query on this table fails. */
  broken?: TableName;
}

type TableName = "cms_content" | "cms_content_published" | "cms_slug_redirects" | "cms_assets";

export function fakeCmsLinks(tables: () => CmsLinkTables, onQuery: (table: TableName) => void = () => {}) {
  return {
    from: (table: TableName) => {
      onQuery(table);
      const { cms_content: posts, cms_content_published: live, [table]: all = [], error: failure, broken } = tables();
      let rows = all;
      let error = broken === table ? new Error(`${table} is down`) : null;
      const answer = () => ({
        data: error
          ? null
          : rows.map((row) =>
              // The aliases of the queries on old slugs, and of listCmsLinkedPosts.
              table === "cms_slug_redirects"
                ? { ...row, slug: row.old_slug, post: posts.find((post) => post.id === row.content_id) }
                : table === "cms_content"
                  ? { ...row, published: live.find((published) => published.content_id === row.id) ?? null }
                  : row,
            ),
        error,
      });
      const equals = (column: string, value: unknown) => {
        rows = rows.filter((row) => row[column] === value);
        return query;
      };
      const query = {
        select: (columns?: string) => {
          // What listCmsLiveSlugs reads, the first lookup of links without an id.
          if (columns === "content_id, slug") error ??= failure ?? null;
          return query;
        },
        order: () => query,
        limit: () => query,
        eq: equals,
        is: equals,
        in: (column: string, values: unknown[]) => {
          rows = rows.filter((row) => values.includes(row[column]));
          return query;
        },
        maybeSingle: async () => ({ data: answer().data?.[0] ?? null, error }),
        then: (resolve: (value: ReturnType<typeof answer>) => unknown) => Promise.resolve(answer()).then(resolve),
      };
      return query;
    },
  };
}
