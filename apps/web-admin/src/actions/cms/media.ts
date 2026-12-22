"use server";

import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { cmsTags } from "@repo/cms";
import { reportError } from "@repo/sentry";
import { supabaseAdmin } from "@repo/supabase/next/admin";
import {
  deleteCmsAssetFromVersions,
  deleteCmsAssetRow,
  insertPendingCmsAsset,
  listCmsAssets,
  listCmsAssetUsage,
  markCmsAssetReady,
  selectCmsAsset,
  selectCmsAssetByFingerprint,
  updateCmsAssetAlt,
} from "@repo/supabase/queries/cms/assets";
import {
  CmsError,
  parseCmsInput,
  requireCmsAdmin,
  throwContentError,
  toCmsActionError,
  type CmsActionResult,
} from "@/lib/cms/action";
import {
  CMS_IMAGE_CACHE_CONTROL,
  MAX_ALT_LENGTH,
  MAX_CONTENT_IMAGE_BYTES,
  MAX_DIMENSION,
  cmsAssetKey,
  isCmsImageType,
  validateCmsUpload,
  type CmsUploadRequest,
} from "@/lib/cms/media/media";
import { imageUses, usageState } from "@/lib/cms/media/usage";
import { readListPage } from "@/lib/cms/list-page";
import { toMediaItem, type CmsMediaItem } from "@/lib/cms/media/media-items";
import { revalidateCms } from "@/lib/cms/publish/revalidate";
import { requireCmsStorage } from "@/lib/cms/media/storage";
import { UPLOAD_MISMATCH, checkStoredUpload } from "@/lib/cms/media/stored-upload";
import { cmsIdSchema } from "@/schemas/cms";

// Content section: images for posts, guides and author avatars. Upload is
// presign -> browser PUT to R2 -> confirm. The pending row is inserted before
// the URL is handed out, so the rest-api reconciler can clean up an upload
// that never got confirmed.

const PRESIGN_EXPIRY_SECONDS = 300;
const MEDIA_PATH = "/content/media";
const GONE = "That image doesn't exist anymore.";

const STILL_USED = "This image is still used by a post or an author.";
const PAGE_SIZE = 24;
const UNREADABLE = "Couldn't read that image. Try another file.";

const idSchema = cmsIdSchema(GONE);

const fingerprintSchema = z.string().regex(/^[0-9a-f]{64}$/);

// The shape and outer bounds; validateCmsUpload then gives the per-purpose
// size limit and the alt text rule in the admin's words.
const uploadSchema = z.object({
  fileName: z.string().min(1).max(255),
  mimeType: z.string().max(100),
  size: z
    .number()
    .int()
    .min(1, "That file is empty.")
    .max(MAX_CONTENT_IMAGE_BYTES, `That image is too big. The limit is ${MAX_CONTENT_IMAGE_BYTES / (1024 * 1024)} MB.`),
  width: z.number().int().min(1).max(MAX_DIMENSION),
  height: z.number().int().min(1).max(MAX_DIMENSION),
  alt: z.string().max(MAX_ALT_LENGTH * 2, `Keep alt text under ${MAX_ALT_LENGTH} characters.`),
  decorative: z.boolean(),
  purpose: z.enum(["content", "avatar"]),
  fingerprint: fingerprintSchema.nullish(),
}) satisfies z.ZodType<CmsUploadRequest>;

const altSchema = z.object({
  id: idSchema,
  alt: z.string().max(MAX_ALT_LENGTH, `Keep alt text under ${MAX_ALT_LENGTH} characters.`),
  decorative: z.boolean(),
});

const listSchema = z.object({
  page: z.number().int().min(1).max(100_000),
  search: z.string().trim().max(200, "Keep the search under 200 characters.").optional(),
});

function storage() {
  try {
    return requireCmsStorage();
  } catch {
    throw new CmsError("Image uploads aren't set up here.");
  }
}

async function usageOf(id: string) {
  return usageState(imageUses(await listCmsAssetUsage(supabaseAdmin, [id])).get(id) ?? []);
}

/** The file of an image whose row is gone. A file that stays behind isn't the admin's problem. */
async function removeFile(key: string) {
  try {
    await storage().deleteObject(key);
  } catch (cleanup) {
    reportError(cleanup, "cms.delete-object");
  }
  revalidatePath(MEDIA_PATH);
}

interface AssetResult extends CmsActionResult {
  asset: CmsMediaItem | null;
}

/** The image that was made from this file earlier, if it is in the library. */
export async function findCmsImageAction(input: { fingerprint: string }): Promise<AssetResult> {
  try {
    await requireCmsAdmin();
    const { fingerprint } = parseCmsInput(z.object({ fingerprint: fingerprintSchema }), input, UNREADABLE);
    const { data, error } = await selectCmsAssetByFingerprint(supabaseAdmin, fingerprint);
    if (error) throw error;
    return { error: null, asset: data && toMediaItem(data) };
  } catch (error) {
    return { ...toCmsActionError(error, "find image", "Couldn't check the library."), asset: null };
  }
}

interface CreateUploadResult extends CmsActionResult {
  upload: { id: string; url: string } | null;
}

export async function createCmsUploadAction(rawRequest: CmsUploadRequest): Promise<CreateUploadResult> {
  try {
    const actor = await requireCmsAdmin();
    const request = parseCmsInput(uploadSchema, rawRequest, UNREADABLE);
    const problem = validateCmsUpload(request);
    if (problem || !isCmsImageType(request.mimeType)) throw new CmsError(problem ?? "Unsupported image type.");
    const r2 = storage();

    const id = randomUUID();
    const key = cmsAssetKey(id, request.fileName, request.mimeType);
    const { error } = await insertPendingCmsAsset(supabaseAdmin, {
      id,
      key,
      originalName: request.fileName.normalize("NFC"),
      mimeType: request.mimeType,
      sizeBytes: request.size,
      width: request.width,
      height: request.height,
      alt: request.decorative ? "" : request.alt.trim(),
      isDecorative: request.decorative,
      fingerprint: request.fingerprint ?? null,
      createdBy: actor,
    });
    if (error) throw error;

    const url = await r2.presignPut(key, request.mimeType, request.size, PRESIGN_EXPIRY_SECONDS);
    return { error: null, upload: { id, url } };
  } catch (error) {
    return { ...toCmsActionError(error, "create upload", "Couldn't start the upload. Try again?"), upload: null };
  }
}

export async function confirmCmsUploadAction(rawId: string): Promise<AssetResult> {
  try {
    await requireCmsAdmin();
    const id = parseCmsInput(idSchema, rawId);
    const { data: row, error } = await selectCmsAsset(supabaseAdmin, id);
    if (error) throw error;
    if (!row) throw new CmsError(GONE);
    if (row.status === "ready") return { error: null, asset: toMediaItem(row) };

    const r2 = storage();
    const head = await r2.headObject(row.key);
    if (!head) throw new CmsError("The upload didn't arrive. Try again.");
    // The browser prepares the image, so check what actually arrived. The size
    // comes first: it bounds what is read. Throw a bad object away rather than
    // keep a surprise.
    const announced = head.size === row.size_bytes && head.contentType === row.mime_type;
    const bytes = announced ? await r2.getObject(row.key) : null;
    const problem = bytes ? checkStoredUpload(bytes, row) : UPLOAD_MISMATCH;
    if (!bytes || problem) {
      await r2.deleteObject(row.key).catch((cleanup: unknown) => reportError(cleanup, "cms.discard-upload"));
      await deleteCmsAssetRow(supabaseAdmin, row.id);
      throw new CmsError(problem ?? UPLOAD_MISMATCH);
    }

    const { data: ready, error: readyError } = await markCmsAssetReady(supabaseAdmin, row.id, head.size);
    if (readyError) throw readyError;
    if (!ready) throw new CmsError(GONE);
    // Stored once more, with its cache lifetime. The browser can't send that
    // with its upload: the bucket's CORS rules would have to allow the header.
    // Without it the image still works, it is only fetched more often.
    await r2
      .putObject(ready.key, bytes, ready.mime_type, CMS_IMAGE_CACHE_CONTROL)
      .catch((failed: unknown) => reportError(failed, "cms.cache-upload"));
    revalidatePath(MEDIA_PATH);
    return { error: null, asset: toMediaItem(ready) };
  } catch (error) {
    return { ...toCmsActionError(error, "confirm upload", "Couldn't finish the upload. Try again?"), asset: null };
  }
}

export async function updateCmsAssetAction(
  rawId: string,
  input: { alt: string; decorative: boolean },
): Promise<CmsActionResult> {
  try {
    await requireCmsAdmin();
    const { id, ...parsed } = parseCmsInput(altSchema, { ...input, id: rawId }, "Check the alt text.");
    const alt = parsed.decorative ? "" : parsed.alt.trim();
    if (!parsed.decorative && !alt) throw new CmsError("Add alt text, or mark the image as decorative.");

    const { data, error } = await updateCmsAssetAlt(supabaseAdmin, id, alt, parsed.decorative);
    if (error) throw error;
    if (!data) throw new CmsError(GONE);
    // Avatars are read live. A live post's cover changes on its next Update. An
    // image inside a post has its own alt text, set in the editor.
    await revalidateCms([cmsTags.taxonomy]);
    revalidatePath(MEDIA_PATH);
    return { error: null };
  } catch (error) {
    return toCmsActionError(error, "update asset", "Couldn't save the alt text. Try again?");
  }
}

export async function deleteCmsAssetAction(rawId: string): Promise<CmsActionResult> {
  try {
    await requireCmsAdmin();
    const id = parseCmsInput(idSchema, rawId);
    const { data: row, error } = await selectCmsAsset(supabaseAdmin, id);
    if (error) throw error;
    if (!row) return { error: null };
    const used = row.status === "ready" ? await usageOf(row.id) : "unused";
    if (used === "used") throw new CmsError(STILL_USED);
    if (used === "versions") {
      throw new CmsError("Old versions of a post still have this image. Reload the page, then delete it anyway.");
    }

    // Row first, then the object: a failed object delete leaves a file nobody
    // points at, never a row pointing at nothing.
    const { error: deleteError } = await deleteCmsAssetRow(supabaseAdmin, row.id);
    if (deleteError) throw deleteError;
    await removeFile(row.key);
    return { error: null };
  } catch (error) {
    return toCmsActionError(error, "delete asset", "Couldn't delete the image. Try again?");
  }
}

/**
 * Deletes an image that only old versions use. Restoring one of them leaves it
 * out. The database refuses when a post started using it meanwhile.
 */
export async function deleteCmsAssetFromVersionsAction(input: { id: string }): Promise<CmsActionResult> {
  try {
    await requireCmsAdmin();
    const { id } = parseCmsInput(z.object({ id: idSchema }), input);
    if ((await usageOf(id)) === "used") throw new CmsError(STILL_USED);
    const { data: key, error } = await deleteCmsAssetFromVersions(supabaseAdmin, id);
    if (error) throwContentError(error, { conflict: STILL_USED, notFound: GONE });
    if (key) await removeFile(key);
    return { error: null };
  } catch (error) {
    return toCmsActionError(error, "delete asset", "Couldn't delete the image. Try again?");
  }
}

interface MediaPageResult extends CmsActionResult {
  items: CmsMediaItem[];
  /** How many images match, on every page together. */
  total: number;
  /** The page to ask for next, or null when this was the last one. */
  nextPage: number | null;
}

/** One page of the library, for the image picker. */
export async function listCmsMediaAction(rawPage: number, rawSearch?: string): Promise<MediaPageResult> {
  try {
    await requireCmsAdmin();
    const { page, search } = parseCmsInput(listSchema, { page: rawPage, search: rawSearch });
    const read = await readListPage(page, PAGE_SIZE, (target) =>
      listCmsAssets(supabaseAdmin, { search }, target, PAGE_SIZE),
    );
    if (read.error) throw read.error;
    const total = read.count ?? 0;
    return {
      error: null,
      items: (read.data ?? []).map(toMediaItem),
      total,
      nextPage: read.page * PAGE_SIZE < total ? read.page + 1 : null,
    };
  } catch (error) {
    const failure = toCmsActionError(error, "list media", "Couldn't load the images. Try again?");
    return { ...failure, items: [], total: 0, nextPage: null };
  }
}
