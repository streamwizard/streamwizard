"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { cmsTags, parseFootprint, tagsForChange } from "@repo/cms";
import { reportError } from "@repo/sentry";
import { supabaseAdmin } from "@repo/supabase/next/admin";
import { replaceCmsAsset, selectCmsAsset } from "@repo/supabase/queries/cms/assets";
import { logged } from "@/lib/admin-log/logged";
import {
  CmsError,
  parseCmsInput,
  readDone,
  requireCmsAdmin,
  throwContentError,
  toCmsActionError,
  type CmsActionResult,
} from "@/lib/cms/action";
import { acceptUpload, cmsStorage, keepForAYear } from "@/lib/cms/media/accept-upload";
import { toMediaItem, type CmsMediaItem } from "@/lib/cms/media/media-items";
import { revalidateCms } from "@/lib/cms/publish/revalidate";
import { cmsIdSchema } from "@/schemas/cms";

// Content section: give an image another file, everywhere at once. The new file
// is uploaded like any image (createCmsUploadAction); this takes the place of
// the confirm.

const GONE = "That image or the new file doesn't exist anymore. Reload the page and try again.";

const replaceSchema = z.object({ id: cmsIdSchema(GONE), uploadId: cmsIdSchema(GONE) });

/** What cms_replace_asset returns: each live post with the image, and the refresh it queued. */
const replacedSchema = z.array(z.object({ footprint: z.unknown(), refresh_id: z.number() }));

/** Posts refreshed while the admin waits. The database queued them all; the rest follow within a minute. */
const REFRESH_NOW = 20;

async function refreshPosts(live: z.infer<typeof replacedSchema>) {
  await Promise.all([
    // Avatars are read live, under the names of authors.
    revalidateCms([cmsTags.taxonomy], "immediate"),
    ...live.slice(0, REFRESH_NOW).map(({ footprint, refresh_id }) => {
      let post: ReturnType<typeof parseFootprint>;
      try {
        post = parseFootprint(footprint);
      } catch (error) {
        // The image is replaced. A post this version can't read stays queued as well.
        return reportError(error, "cms.replace-image");
      }
      return revalidateCms(tagsForChange(post, post), "immediate", { queuedId: refresh_id });
    }),
  ]);
}

interface ReplaceImageResult extends CmsActionResult {
  asset: CmsMediaItem | null;
}

export async function replaceCmsImageAction(input: { id: string; uploadId: string }): Promise<ReplaceImageResult> {
  try {
    const actor = await requireCmsAdmin();
    const { id, uploadId } = parseCmsInput(replaceSchema, input);

    const { data: upload, error: uploadError } = await selectCmsAsset(supabaseAdmin, uploadId);
    if (uploadError) throw uploadError;
    // Without a row this replacement is done already, or the upload is gone. The database knows which.
    if (upload) {
      if (upload.status !== "pending") throw new CmsError(GONE);
      const r2 = cmsStorage();
      const bytes = await acceptUpload(r2, upload);
      // Before the swap: after it, visitors get this file.
      await keepForAYear(r2, upload, bytes);
    }

    const { data, error } = await logged(actor, "cms.replace-image", { target: id }, () => replaceCmsAsset(supabaseAdmin, id, uploadId));
    if (error) throwContentError(error, { conflict: GONE, notFound: GONE });
    await refreshPosts(readDone(replacedSchema, data));

    const { data: image, error: imageError } = await selectCmsAsset(supabaseAdmin, id);
    if (imageError) throw imageError;
    if (!image) throw new CmsError(GONE);
    revalidatePath("/content/media");
    return { error: null, asset: toMediaItem(image) };
  } catch (error) {
    return { ...toCmsActionError(error, "replace image", "Couldn't replace the image. Try again?"), asset: null };
  }
}
