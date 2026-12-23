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
  type CmsAssetListFilters,
  markCmsAssetReady,
  selectCmsAsset,
  selectCmsAssetByFingerprint,
  updateCmsAssetAlt,
  updateCmsAssetFocus,
} from "@repo/supabase/queries/cms/assets";
import { logged } from "@/lib/admin-log/logged";
import {
  CmsError,
  parseCmsInput,
  requireCmsAdmin,
  throwContentError,
  toCmsActionError,
  type CmsActionResult,
} from "@/lib/cms/action";
import { acceptUpload, cmsStorage, keepForAYear } from "@/lib/cms/media/accept-upload";
import {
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
import { mergeSchema, refreshChange, refreshMerge } from "@/lib/cms/publish/refresh-change";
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
  altLater: z.boolean().optional(),
}) satisfies z.ZodType<CmsUploadRequest>;

const altSchema = z.object({
  id: idSchema,
  alt: z.string().max(MAX_ALT_LENGTH, `Keep alt text under ${MAX_ALT_LENGTH} characters.`),
  decorative: z.boolean(),
});

const percentage = z.number().int().min(0).max(100);
const focusSchema = z.object({ id: idSchema, x: percentage, y: percentage });

const listSchema = z.object({
  page: z.number().int().min(1).max(100_000),
  search: z.string().trim().max(200, "Keep the search under 200 characters.").optional(),
});

async function usageOf(id: string) {
  return usageState(imageUses(await listCmsAssetUsage(supabaseAdmin, [id])).get(id) ?? []);
}

/** The file of an image whose row is gone. A file that stays behind isn't the admin's problem. */
async function removeFile(key: string) {
  try {
    await cmsStorage().deleteObject(key);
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
    const r2 = cmsStorage();

    const id = randomUUID();
    const key = cmsAssetKey(id, request.fileName, request.mimeType);
    const { error } = await logged(actor, "cms.start-upload", { target: id }, () =>
      insertPendingCmsAsset(supabaseAdmin, {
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
      }),
    );
    if (error) throw error;

    const url = await r2.presignPut(key, request.mimeType, request.size, PRESIGN_EXPIRY_SECONDS);
    return { error: null, upload: { id, url } };
  } catch (error) {
    return { ...toCmsActionError(error, "create upload", "Couldn't start the upload. Try again?"), upload: null };
  }
}

export async function confirmCmsUploadAction(rawId: string): Promise<AssetResult> {
  try {
    const actor = await requireCmsAdmin();
    const id = parseCmsInput(idSchema, rawId);
    const { data: row, error } = await selectCmsAsset(supabaseAdmin, id);
    if (error) throw error;
    if (!row) throw new CmsError(GONE);
    if (row.status === "ready") return { error: null, asset: toMediaItem(row) };

    const r2 = cmsStorage();
    const bytes = await acceptUpload(r2, row);
    const ready = await logged(actor, "cms.finish-upload", { target: row.id }, async () => {
      const { data, error: readyError } = await markCmsAssetReady(supabaseAdmin, row.id, bytes.length);
      if (readyError) throw readyError;
      if (!data) throw new CmsError(GONE);
      return data;
    });
    await keepForAYear(r2, ready, bytes);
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
    const actor = await requireCmsAdmin();
    const { id, ...parsed } = parseCmsInput(altSchema, { ...input, id: rawId }, "Check the alt text.");
    const alt = parsed.decorative ? "" : parsed.alt.trim();
    if (!parsed.decorative && !alt) throw new CmsError("Add alt text, or mark the image as decorative.");

    const cacheTags = [cmsTags.taxonomy];
    const { data: refreshId, error } = await logged(actor, "cms.save-image", { target: id }, () =>
      updateCmsAssetAlt(supabaseAdmin, id, alt, parsed.decorative, cacheTags),
    );
    if (error) throwContentError(error, { conflict: GONE, notFound: GONE });
    // Avatars are read live. A live post's cover changes on its next Update. An
    // image inside a post has its own alt text, set in the editor.
    await refreshChange(refreshId, cacheTags);
    revalidatePath(MEDIA_PATH);
    return { error: null };
  } catch (error) {
    return toCmsActionError(error, "update asset", "Couldn't save the alt text. Try again?");
  }
}

/** Sets what stays in view where the image is cropped: x and y in percent from the top left. */
export async function updateCmsAssetFocusAction(input: { id: string; x: number; y: number }): Promise<CmsActionResult> {
  try {
    const actor = await requireCmsAdmin();
    const { id, ...focus } = parseCmsInput(focusSchema, input, "Pick a point on the image.");
    const { data, error } = await logged(actor, "cms.save-image-focus", { target: id }, () =>
      updateCmsAssetFocus(supabaseAdmin, id, focus, [cmsTags.taxonomy]),
    );
    if (error) throwContentError(error, { conflict: GONE, notFound: GONE });
    const refreshes = mergeSchema.parse(data);
    // The one without a post: it is someone's avatar, and those are read with the authors.
    const isAvatar = refreshes.some(({ after }) => after === null);
    await refreshMerge(isAvatar ? [cmsTags.taxonomy] : [], refreshes);
    revalidatePath(MEDIA_PATH);
    return { error: null };
  } catch (error) {
    return toCmsActionError(error, "update asset focus", "Couldn't save the focus point. Try again?");
  }
}

export async function deleteCmsAssetAction(rawId: string): Promise<CmsActionResult> {
  try {
    const actor = await requireCmsAdmin();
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
    const { error: deleteError } = await logged(actor, "cms.delete-image", { target: row.id }, () => deleteCmsAssetRow(supabaseAdmin, row.id));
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
    const actor = await requireCmsAdmin();
    const { id } = parseCmsInput(z.object({ id: idSchema }), input);
    if ((await usageOf(id)) === "used") throw new CmsError(STILL_USED);
    const { data: key, error } = await logged(actor, "cms.delete-image", { target: id }, () => deleteCmsAssetFromVersions(supabaseAdmin, id));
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

async function readMedia(filters: CmsAssetListFilters, page: number): Promise<MediaPageResult> {
  const read = await readListPage(page, PAGE_SIZE, (target) =>
    listCmsAssets(supabaseAdmin, filters, target, PAGE_SIZE),
  );
  if (read.error) throw read.error;
  const total = read.count ?? 0;
  return {
    error: null,
    items: (read.data ?? []).map(toMediaItem),
    total,
    nextPage: read.page * PAGE_SIZE < total ? read.page + 1 : null,
  };
}

function mediaFailure(error: unknown): MediaPageResult {
  const failure = toCmsActionError(error, "list media", "Couldn't load the images. Try again?");
  return { ...failure, items: [], total: 0, nextPage: null };
}

/** One page of the library, for the image picker. */
export async function listCmsMediaAction(rawPage: number, rawSearch?: string): Promise<MediaPageResult> {
  try {
    await requireCmsAdmin();
    const { page, search } = parseCmsInput(listSchema, { page: rawPage, search: rawSearch });
    return await readMedia({ search }, page);
  } catch (error) {
    return mediaFailure(error);
  }
}

/**
 * The images that need alt text, newest first, from the page the `skip`th one
 * is on. An image leaves the list once it has its text, so someone who fills
 * them in one by one only counts the ones they passed over.
 */
export async function listImagesWithoutAltAction(input: { skip: number }): Promise<MediaPageResult> {
  try {
    await requireCmsAdmin();
    const { skip } = parseCmsInput(z.object({ skip: z.number().int().min(0).max(1_000_000) }), input);
    return await readMedia({ needsAlt: true }, Math.floor(skip / PAGE_SIZE) + 1);
  } catch (error) {
    return mediaFailure(error);
  }
}
