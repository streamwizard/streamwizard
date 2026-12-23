import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@repo/supabase/types/supabase";
import type { ContentType } from "../content-types";
import type { ContentDraft } from "../draft/content-draft";
import { withPostIds } from "../post-links";
import { linksToCheck } from "./link-check";
import { loadLinkTargets } from "./load-link-targets";

/**
 * Server-only: the draft as it is stored, with the id of the post in every link
 * to one of ours. An id that came along is looked up like an address, so one
 * that isn't a post, or sits in a link to another site, goes. A lookup that
 * fails is no reason to lose a save: the links stay as they were sent, and the
 * next save tries again.
 */
export async function fillPostIds(
  client: SupabaseClient<Database>,
  siteHost: string | null,
  type: ContentType,
  draft: ContentDraft,
  onFailed: (error: unknown) => void,
): Promise<ContentDraft> {
  try {
    return withPostIds(draft, await loadLinkTargets(client, siteHost, linksToCheck(type, draft)));
  } catch (error) {
    onFailed(error);
    return draft;
  }
}
