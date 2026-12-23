import type { SupabaseClient } from "@supabase/supabase-js";
import { listCmsAssetAlts } from "@repo/supabase/queries/cms/assets";
import type { Database } from "@repo/supabase/types/supabase";
import { CONTENT_TYPE_IDS, type ContentType } from "../content-types";
import type { ContentDraft } from "../draft/content-draft";
import { contentType, draftFromRow, type EditorRow } from "../draft/draft-row";
import { inParts } from "./in-parts";
import { linksToCheck } from "./link-check";
import { loadLinkTargets } from "./load-link-targets";
import { loadSlugUses } from "./load-slug-use";
import { publishReadiness, type ReadinessItem } from "./readiness";

type DBClient = SupabaseClient<Database>;

interface CheckOptions {
  /** The public site's host ("example.com"), to recognise full addresses to our own posts. */
  siteHost: string | null;
  /** Hears about a failed lookup of the links, which then becomes a warning. Without it, that throws too. */
  onLinksFailed?: (error: unknown) => void;
}

/** A post with its draft, as the checks read it. */
export interface PostToCheck {
  id: string;
  type: ContentType;
  draft: ContentDraft;
}

/**
 * Server-only: the publish checks on many posts at once, by post id. The
 * number of lookups doesn't grow with the number of posts, only with every 50
 * slugs, images or links.
 */
export async function checkPosts(
  client: DBClient,
  posts: readonly PostToCheck[],
  { siteHost, onLinksFailed }: CheckOptions,
): Promise<Map<string, ReadinessItem[]>> {
  const covers = [...new Set(posts.flatMap(({ draft }) => draft.coverAssetId ?? []))];
  const hrefs = [...new Set(posts.flatMap(({ type, draft }) => linksToCheck(type, draft)))];
  const [alts, slugUses, links] = await Promise.all([
    inParts(covers, (part) => listCmsAssetAlts(client, part)),
    Promise.all(
      CONTENT_TYPE_IDS.map((type) =>
        loadSlugUses(
          client,
          type,
          posts.filter((post) => post.type === type).map(({ id, draft }) => ({ id, slug: draft.slug })),
        ),
      ),
    ),
    loadLinkTargets(client, siteHost, hrefs).catch((error: unknown) => {
      if (!onLinksFailed) throw error;
      onLinksFailed(error);
      return null;
    }),
  ]);
  const altOf = new Map(alts.map((asset) => [asset.id, { alt: asset.alt ?? "", decorative: asset.is_decorative }]));
  const slugUseOf = new Map(slugUses.flatMap((uses) => [...uses]));
  return new Map(
    posts.map(({ id, type, draft }) => [
      id,
      publishReadiness(type, draft, {
        coverAlt: draft.coverAssetId ? (altOf.get(draft.coverAssetId) ?? null) : undefined,
        slugUse: slugUseOf.get(id),
        links,
      }),
    ]),
  );
}

/**
 * Server-only: the publish checks on a stored post, with everything they have
 * to look up. The publish action and the scheduler both come here, so they
 * can't disagree. Throws when a lookup fails: no answer isn't a problem with
 * the post.
 */
export async function checkRow(client: DBClient, row: EditorRow, options: CheckOptions): Promise<ReadinessItem[]> {
  const post = { id: row.id, type: contentType(row), draft: draftFromRow(row) };
  return (await checkPosts(client, [post], options)).get(row.id)!;
}
