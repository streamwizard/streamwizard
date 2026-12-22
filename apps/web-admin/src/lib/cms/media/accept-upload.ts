import { reportError } from "@repo/sentry";
import type { R2Storage } from "@repo/storage";
import { supabaseAdmin } from "@repo/supabase/next/admin";
import { claimCmsUpload, deleteClaimedCmsUpload, type CmsAsset } from "@repo/supabase/queries/cms/assets";
import { CmsError } from "@/lib/cms/action";
import { CMS_IMAGE_CACHE_CONTROL } from "@/lib/cms/media/media";
import { requireCmsStorage } from "@/lib/cms/media/storage";
import { UPLOAD_MISMATCH, checkStoredUpload } from "@/lib/cms/media/stored-upload";

// Server-only. The check every uploaded file goes through, for a new image and
// for one that replaces another.

type Upload = Pick<CmsAsset, "id" | "key" | "size_bytes" | "mime_type" | "width" | "height">;

/** The image storage, or a message for the admin when it isn't set up. */
export function cmsStorage(): R2Storage {
  try {
    return requireCmsStorage();
  } catch {
    throw new CmsError("Image uploads aren't set up here.");
  }
}

/**
 * Throws a bad upload away. It is claimed first, so a file that was taken into
 * use at the same moment stays. A file that can't be deleted now keeps its
 * claimed row, and rest-api's clean-up deletes both.
 */
async function discard(r2: R2Storage, upload: Upload) {
  const { data: claimed, error } = await claimCmsUpload(supabaseAdmin, upload.id);
  if (error) throw error;
  if (!claimed) return;
  try {
    await r2.deleteObject(upload.key);
    const { error: rowError } = await deleteClaimedCmsUpload(supabaseAdmin, upload.id);
    if (rowError) throw rowError;
  } catch (cleanup) {
    reportError(cleanup, "cms.discard-upload");
  }
}

/**
 * The bytes of an upload that arrived and is what was announced. The browser
 * prepares the image, so this looks at what is actually stored; anything else
 * is thrown away, with a CmsError for the admin.
 */
export async function acceptUpload(r2: R2Storage, upload: Upload): Promise<Uint8Array<ArrayBuffer>> {
  const head = await r2.headObject(upload.key);
  if (!head) throw new CmsError("The upload didn't arrive. Try again.");
  // The size comes first: it bounds what is read.
  const announced = head.size === upload.size_bytes && head.contentType === upload.mime_type;
  const bytes = announced ? await r2.getObject(upload.key) : null;
  const problem = bytes ? checkStoredUpload(bytes, upload) : UPLOAD_MISMATCH;
  if (bytes && !problem) return bytes;
  await discard(r2, upload);
  throw new CmsError(problem ?? UPLOAD_MISMATCH);
}

/**
 * Stores an accepted upload once more, with its cache lifetime. The browser
 * can't send that with its upload: the bucket's CORS rules would have to allow
 * the header. Without it the image still works, it is only fetched more often.
 */
export async function keepForAYear(r2: R2Storage, upload: Upload, bytes: Uint8Array<ArrayBuffer>) {
  try {
    await r2.putObject(upload.key, bytes, upload.mime_type, CMS_IMAGE_CACHE_CONTROL);
  } catch (failed) {
    reportError(failed, "cms.cache-upload");
  }
}
