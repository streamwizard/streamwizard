import "server-only";
import { reportError } from "@repo/sentry";
import { supabaseAdmin } from "@repo/supabase/next/admin";
import { listPostsWithReaderComments, readReaderComments } from "@repo/supabase/queries/reader-comments/readers";
import { TtlCache } from "@repo/ttl-cache";
import { commentsPageSchema, type CommentsPage } from "@/schemas/reader-comments";

// What visitors who aren't signed in see of a post's comments. The same for
// all of them, so it is read once per half minute and post, not once per
// visitor. Comments change too often for the article's own cache (an hour,
// refreshed on publish), and approving or hiding one shows here by itself
// within these times.

interface Reads {
  /** Ids of the posts whose comments are open. */
  listOpen: () => Promise<string[]>;
  readPage: (contentId: string, page: number) => Promise<unknown>;
  report: (error: unknown, tag: string) => void;
  now?: () => number;
}

export function createPublicComments({ listOpen, readPage, report, now }: Reads) {
  const open = new TtlCache<ReadonlySet<string>>({ ttlMs: 60_000, negativeTtlMs: 5_000, maxEntries: 1, now });
  const pages = new TtlCache<CommentsPage>({ ttlMs: 30_000, negativeTtlMs: 5_000, maxEntries: 500, now });

  // A failure is remembered for a few seconds, so a struggling database isn't
  // asked again by every visitor.
  const orNull = async <T>(job: () => Promise<T>, tag: string): Promise<T | null> => {
    try {
      return await job();
    } catch (error) {
      report(error, tag);
      return null;
    }
  };

  /** Whether to show comments under this post. No when it can't be read. */
  async function isOpen(contentId: string): Promise<boolean> {
    const ids = await open.fetch("open", () => orNull(async () => new Set(await listOpen()), "reader-comments.list-open"));
    return ids?.has(contentId) ?? false;
  }

  /** Null when it can't be read. Ask isOpen() first: only then is an id worth a query. */
  function read(contentId: string, page: number): Promise<CommentsPage | null> {
    return pages.fetch(`${contentId}:${page}`, () =>
      orNull(async () => commentsPageSchema.parse(await readPage(contentId, page)), "reader-comments.read-public"),
    );
  }

  return { isOpen, read };
}

export const publicComments = createPublicComments({
  listOpen: async () => {
    const { data, error } = await listPostsWithReaderComments(supabaseAdmin);
    if (error) throw error;
    return data.map((row) => row.content_id);
  },
  readPage: async (contentId, page) => {
    const { data, error } = await readReaderComments(supabaseAdmin, contentId, page);
    if (error) throw error;
    return data;
  },
  report: reportError,
});
