import type { SupabaseClient } from "@supabase/supabase-js";
import { withKnownType, type ContentType } from "@repo/cms";
import { contentType, draftFromRow, rowHasFutureBody } from "@repo/cms/draft/draft-row";
import { checkPosts, type PostToCheck } from "@repo/cms/publish/check-row";
import { inParts } from "@repo/cms/publish/in-parts";
import { canPublish, publishReadiness } from "@repo/cms/publish/readiness";
import { reportError } from "@repo/sentry";
import { listCmsDraftCandidates, listCmsDraftsToCheck } from "@repo/supabase/queries/cms/draft-checks";
import type { Database } from "@repo/supabase/types/supabase";
import { TtlCache } from "@repo/ttl-cache";
import { reviewOf, type Review } from "@/lib/cms/review";

export interface ReadyDraft {
  id: string;
  type: ContentType;
  title: string;
  editedAt: string;
  review: Review;
  /** What the checks found that doesn't block publishing. */
  warnings: number;
}

/** What a draft's own text says, whatever else is in the database. */
interface OwnCheck {
  /** Of the row that was read: any change to the post moves it. */
  updatedAt: string;
  /** Null when the draft itself has something to fix first. */
  post: PostToCheck | null;
}

export type OwnChecks = TtlCache<OwnCheck>;

const MAX_DRAFTS = 200;

export const newOwnChecks = (): OwnChecks => new TtlCache({ ttlMs: 10 * 60_000, maxEntries: MAX_DRAFTS });

/** So the texts aren't read again for every look at the calendar, only the ones that changed. */
const checkedBefore = newOwnChecks();

/**
 * Server-only: the drafts the publish dialog has nothing to say no to. The
 * checks are the ones it uses (`checkPosts`). What a draft says about itself
 * is kept until the draft changes. Its slug, its cover and where its links
 * lead can change without that, so those are looked up every time.
 *
 * `unchecked`: how many older drafts are left out, past the ones edited last.
 * Throws when a lookup fails: then nobody knows what is ready.
 */
export async function loadReadyDrafts(
  client: SupabaseClient<Database>,
  siteHost: string | null,
  own: OwnChecks = checkedBefore,
): Promise<{ drafts: ReadyDraft[]; checked: number; unchecked: number }> {
  const { data, count, error } = await listCmsDraftCandidates(client, MAX_DRAFTS);
  if (error) throw error;
  const candidates = withKnownType(data, (unknown) => reportError(unknown, "cms.calendar"));

  const results = new Map<string, OwnCheck>();
  for (const { id, updated_at } of candidates) {
    const before = own.get(id);
    if (before?.updatedAt === updated_at) results.set(id, before);
  }
  const changed = candidates.filter(({ id }) => !results.has(id)).map(({ id }) => id);
  for (const row of await inParts(changed, (part) => listCmsDraftsToCheck(client, part))) {
    const post = { id: row.id, type: contentType(row), draft: draftFromRow(row) };
    // Without the lookups it finds fewer problems, never more.
    const blocked = rowHasFutureBody(row) || !canPublish(publishReadiness(post.type, post.draft));
    const result = { updatedAt: row.updated_at, post: blocked ? null : post };
    results.set(row.id, result);
    own.set(row.id, result);
  }

  const items = await checkPosts(client, [...results.values()].flatMap(({ post }) => post ?? []), { siteHost });
  const drafts = candidates.flatMap((row): ReadyDraft[] => {
    const found = items.get(row.id);
    if (!found || !canPublish(found)) return [];
    return [
      {
        id: row.id,
        type: row.type,
        title: row.title,
        editedAt: row.draft_saved_at ?? row.updated_at,
        review: reviewOf(row),
        warnings: found.length,
      },
    ];
  });
  return { drafts, checked: data.length, unchecked: Math.max(0, (count ?? 0) - data.length) };
}
