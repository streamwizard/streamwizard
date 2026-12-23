"use server";

import { z } from "zod";
import { asContentType, CONTENT_BASE_PATHS, pinnedPlaces, readLinkKey, type ContentStatus } from "@repo/cms";
import type { LinkCheck } from "@repo/cms/publish/link-check";
import { loadLinkTargets } from "@repo/cms/publish/load-link-targets";
import { supabaseAdmin } from "@repo/supabase/next/admin";
import { getCmsAddresses, listCmsLinkedFrom } from "@repo/supabase/queries/cms/links";
import { CmsError, parseCmsInput, requireCmsAdmin, toCmsActionError, type CmsActionResult } from "@/lib/cms/action";
import { linkingPosts, type LinkedFrom } from "@/lib/cms/publish/linked-from";
import { siteHost } from "@/lib/cms/publish/site-host";
import { cmsIdSchema } from "@/schemas/cms";

const GONE = "That post doesn't exist anymore.";
const idSchema = cmsIdSchema(GONE);
/** linkKeys, each address as long as sanitizeHref lets a link be, and more links than a post has. */
const linksSchema = z.array(z.string().refine((key) => readLinkKey(key).href.length <= 2048)).max(500);

/** The browser runs one action at a time, so a slow lookup would hold up the take-down itself. */
const LOOKUP_TIMEOUT_MS = 4_000;

interface LinkedFromResult extends CmsActionResult {
  /** Null when the lookup failed, which isn't the same as "nothing links here". */
  linked: LinkedFrom | null;
}

/** Which posts link to this one: for the take-down dialogs and the Details tab. */
export async function linkedFromAction(rawId: string): Promise<LinkedFromResult> {
  try {
    await requireCmsAdmin();
    const id = parseCmsInput(idSchema, rawId);
    const signal = AbortSignal.timeout(LOOKUP_TIMEOUT_MS);
    const [post, rows] = await Promise.all([
      getCmsAddresses(supabaseAdmin, id, signal),
      listCmsLinkedFrom(supabaseAdmin, id, CONTENT_BASE_PATHS, siteHost(), signal),
    ]);
    if (post.error) throw post.error;
    if (rows.error) throw rows.error;
    if (!post.data) throw new CmsError(GONE);

    const { type, slug, published, old } = post.data;
    const slugs = [published?.slug ?? slug, ...old.map((redirect) => redirect.old_slug)];
    return {
      error: null,
      linked: {
        live: published !== null,
        posts: linkingPosts(
          rows.data.map((row) => ({ ...row, type: asContentType(row.type), status: row.status as ContentStatus })),
        ),
        pinned: pinnedPlaces(asContentType(type), slugs),
      },
    };
  } catch (error) {
    return { ...toCmsActionError(error, "linked from", "Couldn't check which posts link here."), linked: null };
  }
}

interface LinkCheckResult extends CmsActionResult {
  /** Null when the lookup failed. */
  targets: LinkCheck;
}

/** Where these links lead, by linkKey, for the ones that go to a post on our site: the editor's Checks tab. */
export async function checkLinksAction(rawLinks: string[]): Promise<LinkCheckResult> {
  try {
    await requireCmsAdmin();
    return { error: null, targets: await loadLinkTargets(supabaseAdmin, siteHost(), parseCmsInput(linksSchema, rawLinks)) };
  } catch (error) {
    return { ...toCmsActionError(error, "check links", "Couldn't check the links to other posts."), targets: null };
  }
}
