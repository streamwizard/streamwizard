import { confirmCmsUploadAction, createCmsUploadAction } from "@/actions/cms/media";
import { replaceCmsImageAction } from "@/actions/cms/replace-image";
import { animatedSizeProblem, validateCmsUpload, type CmsUploadPurpose } from "@/lib/cms/media/media";
import type { CmsMediaItem } from "@/lib/cms/media/media-items";
import { ImageFileError, UNREADABLE, type ImageFile } from "@/lib/cms/media/image-file/bytes";
import { fingerprintOf } from "./fingerprint";
import { prepareImage } from "./prepare-image";

// Browser side of a CMS image upload, for every place that has one: prepare
// the image, ask for a presigned URL, PUT it straight to R2 (XHR for real
// progress), confirm.

function putToPresignedUrl(
  url: string,
  file: File,
  onProgress: (percent: number) => void,
  signal?: AbortSignal,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", url);
    xhr.setRequestHeader("Content-Type", file.type);
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) onProgress(Math.round((event.loaded / event.total) * 100));
    };
    xhr.onload = () =>
      xhr.status >= 200 && xhr.status < 300 ? resolve() : reject(new Error(`R2 answered ${xhr.status}`));
    xhr.onerror = () => reject(new Error("network"));
    xhr.onabort = () => reject(new Error("stopped"));
    // An aborted signal doesn't fire again.
    if (signal?.aborted) return reject(new Error("stopped"));
    signal?.addEventListener("abort", () => xhr.abort(), { once: true });
    xhr.send(file);
  });
}

export interface UploadOptions {
  alt: string;
  decorative: boolean;
  purpose: CmsUploadPurpose;
  onProgress?: (percent: number) => void;
  /** The image that gets this file, instead of a new image. Its own alt text stays. */
  replaces?: string;
  /** Without alt text for now: the library lists it as missing. */
  altLater?: boolean;
  /** Stops the upload, wherever it is. What it left behind is cleaned up later. */
  signal?: AbortSignal;
}

export async function uploadCmsImage(
  picked: File,
  options: UploadOptions,
): Promise<{ error: string | null; asset: CmsMediaItem | null }> {
  let image: ImageFile;
  try {
    image = await prepareImage(picked);
  } catch (error) {
    return { error: error instanceof ImageFileError ? error.message : UNREADABLE, asset: null };
  }
  const file = new File([image.bytes], picked.name, { type: image.type });
  const request = {
    fileName: file.name,
    mimeType: file.type,
    size: file.size,
    width: image.width,
    height: image.height,
    alt: options.alt,
    decorative: options.decorative,
    purpose: options.purpose,
    fingerprint: await fingerprintOf(picked),
    altLater: options.altLater,
  };
  const problem = animatedSizeProblem(image) ?? validateCmsUpload(request);
  if (problem) return { error: problem, asset: null };

  options.signal?.throwIfAborted();
  const created = await createCmsUploadAction(request);
  if (created.error || !created.upload) return { error: created.error ?? "Couldn't start the upload.", asset: null };
  options.signal?.throwIfAborted();
  try {
    await putToPresignedUrl(created.upload.url, file, options.onProgress ?? (() => {}), options.signal);
  } catch {
    return { error: "The upload didn't go through. Check your connection and try again.", asset: null };
  }
  options.signal?.throwIfAborted();
  const uploadId = created.upload.id;
  if (!options.replaces) return confirmCmsUploadAction(uploadId);
  const replacement = { id: options.replaces, uploadId };
  // Asked once more when no answer came: the same replacement twice is the same as once.
  return replaceCmsImageAction(replacement).catch(() => replaceCmsImageAction(replacement));
}
