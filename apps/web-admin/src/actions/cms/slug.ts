"use server";

import { isValidSlug } from "@repo/cms";
import { z } from "zod";
import { parseCmsInput, requireCmsAdmin, toCmsActionError, type CmsActionResult } from "@/lib/cms/action";
import type { ContentType } from "@/lib/cms/draft";
import { loadSlugUse } from "@/lib/cms/publish/load-slug-use";
import type { SlugUse } from "@/lib/cms/publish/slug-use";
import { cmsIdSchema, contentTypeSchema } from "@/schemas/cms";

const checkSchema = z.object({
  id: cmsIdSchema("That post doesn't exist anymore."),
  type: contentTypeSchema,
  slug: z.string().refine(isValidSlug),
});

interface CheckSlugResult extends CmsActionResult {
  use: SlugUse | null;
}

/** Whether another post has this slug. Only a hint while typing: publishing checks again. */
export async function checkSlugAction(rawId: string, rawType: ContentType, rawSlug: string): Promise<CheckSlugResult> {
  try {
    await requireCmsAdmin();
    const { id, type, slug } = parseCmsInput(checkSchema, { id: rawId, type: rawType, slug: rawSlug });
    return { error: null, use: await loadSlugUse(id, type, slug) };
  } catch (error) {
    return { ...toCmsActionError(error, "check slug", "Couldn't check whether that slug is free."), use: null };
  }
}
