import { fillPostIds } from "@repo/cms/publish/fill-post-ids";
import { loadLinkTargets } from "@repo/cms/publish/load-link-targets";
import { loadSlugUse } from "@repo/cms/publish/load-slug-use";
import { linksToCheck } from "@repo/cms/publish/link-check";
import { reportError } from "@repo/sentry";
import { supabase } from "@repo/supabase";
import { createCmsAgentDraft, proposeCmsChange } from "@repo/supabase/queries/cms/agent-drafts";
import { findCmsAgentKey, markCmsAgentKeyUsed } from "@repo/supabase/queries/cms/agent-keys";
import { selectCmsAssetsByIds } from "@repo/supabase/queries/cms/assets";
import { getCmsContentForEditor, listCmsContent } from "@repo/supabase/queries/cms/content";
import { env } from "@/env";
import type { StoredAgentKey } from "@/middleware/agent-key-auth";
import { createRefusal, type DraftStore } from "@/modules/cms-drafts/drafts";
import { proposalRefusal } from "@/modules/cms-drafts/proposals";

// The database side of the agent API. A lookup that fails throws, and the
// error handler answers with a plain 500.

const PAGE_SIZE = 50;
/** "Last used" is for a person to look at. Once every five minutes is precise enough. */
const USED_EVERY_MS = 5 * 60 * 1000;
/** For a text that isn't a post yet, so no post is "itself". */
const NO_POST = "00000000-0000-0000-0000-000000000000";
const SITE_HOST = env.NEXT_PUBLIC_BASE_URL ? new URL(env.NEXT_PUBLIC_BASE_URL).host : null;

export async function findAgentKey(publicId: string): Promise<StoredAgentKey | null> {
  const { data, error } = await findCmsAgentKey(supabase, publicId);
  if (error) throw error;
  return data && { id: data.id, userId: data.user_id, name: data.name, hash: data.key_hash, works: data.works };
}

export function noteAgentKeyUsed(keyId: string): void {
  const now = Date.now();
  markCmsAgentKeyUsed(supabase, keyId, new Date(now), new Date(now - USED_EVERY_MS))
    .then(({ error }) => {
      if (error) throw error;
    })
    .catch((error: unknown) => reportError(error, "cms-drafts.key-used"));
}

export const draftStore: DraftStore = {
  async list({ page, ...filters }) {
    const { data, count, error } = await listCmsContent(supabase, filters, page, PAGE_SIZE);
    // A page past the last one.
    if (error?.code === "PGRST103") return { rows: [], total: count ?? 0 };
    if (error) throw error;
    return { rows: data, total: count ?? 0 };
  },
  async load(id) {
    const { data, error } = await getCmsContentForEditor(supabase, id);
    if (error) throw error;
    return data;
  },
  async missingImages(ids) {
    const { data, error } = await selectCmsAssetsByIds(supabase, ids);
    if (error) throw error;
    const there = new Set(data.map((asset) => asset.id));
    return ids.filter((id) => !there.has(id));
  },
  slugUse: (type, slug) => loadSlugUse(supabase, NO_POST, type, slug),
  links: (type, draft) => loadLinkTargets(supabase, SITE_HOST, linksToCheck(type, draft)),
  withPostIds: (type, draft) =>
    fillPostIds(supabase, SITE_HOST, type, draft, (error) => reportError(error, "cms-drafts.fill-post-ids")),
  async create(keyId, type, { fields, sections }) {
    const { data, error } = await createCmsAgentDraft(supabase, { keyId, type, fields, sections });
    if (!error) return { kind: "created", id: data };
    const refused = createRefusal(error);
    if (!refused) throw error;
    return refused;
  },
  async propose(keyId, proposal) {
    const { data, error } = await proposeCmsChange(supabase, { keyId, ...proposal });
    if (!error) return { kind: "created", id: data };
    const refused = proposalRefusal(error);
    if (!refused) throw error;
    return refused;
  },
};
