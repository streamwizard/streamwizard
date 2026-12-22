import type { SupabaseClient } from "@supabase/supabase-js";
import { selectCmsAsset } from "@repo/supabase/queries/cms/assets";
import type { Database } from "@repo/supabase/types/supabase";
import { contentType, draftFromRow, type EditorRow } from "../draft/draft-row";
import { linksToCheck } from "./link-check";
import { loadLinkTargets } from "./load-link-targets";
import { loadSlugUse } from "./load-slug-use";
import { publishReadiness, type ReadinessItem } from "./readiness";

interface CheckRowOptions {
  /** The public site's host ("example.com"), to recognise full addresses to our own posts. */
  siteHost: string | null;
  /** Hears about a failed lookup of the links, which then becomes a warning. Without it, that throws too. */
  onLinksFailed?: (error: unknown) => void;
}

async function loadCover(client: SupabaseClient<Database>, id: string) {
  const { data, error } = await selectCmsAsset(client, id);
  if (error) throw error;
  return data;
}

/**
 * Server-only: the publish checks on a stored post, with everything they have
 * to look up. The publish action and the scheduler both come here, so they
 * can't disagree. Throws when a lookup fails: no answer isn't a problem with
 * the post.
 */
export async function checkRow(
  client: SupabaseClient<Database>,
  row: EditorRow,
  { siteHost, onLinksFailed }: CheckRowOptions,
): Promise<ReadinessItem[]> {
  const type = contentType(row);
  const draft = draftFromRow(row);
  const [cover, slugUse, links] = await Promise.all([
    row.cover_asset_id ? loadCover(client, row.cover_asset_id) : null,
    loadSlugUse(client, row.id, type, row.slug),
    loadLinkTargets(client, siteHost, linksToCheck(type, draft)).catch((error: unknown) => {
      if (!onLinksFailed) throw error;
      onLinksFailed(error);
      return null;
    }),
  ]);
  return publishReadiness(type, draft, {
    coverAlt: row.cover_asset_id
      ? cover
        ? { alt: cover.alt ?? "", decorative: cover.is_decorative }
        : null
      : undefined,
    slugUse,
    links,
  });
}
