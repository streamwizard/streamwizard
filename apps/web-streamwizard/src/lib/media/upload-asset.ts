import { confirmAssetUpload, createAssetUpload } from "@/actions/media/assets";
import { requestOrFail } from "@/lib/actions/guard-request";
import { uploadMimeType } from "@/lib/media/asset-mime";
import type { AssetListing } from "@/types/media";

// Browser PUTs straight to the presigned R2 URL; XHR gives real progress.
function putToPresignedUrl(
  url: string,
  file: File,
  mimeType: string,
  onProgress?: (percent: number) => void,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", url);
    // Has to match the type the URL was signed for.
    xhr.setRequestHeader("Content-Type", mimeType);
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress?.(Math.round((e.loaded / e.total) * 100));
    };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) resolve();
      else reject(new Error(`Upload failed (${xhr.status})`));
    };
    xhr.onerror = () => reject(new Error("Upload failed: network error"));
    xhr.send(file);
  });
}

const failed = (error: string) => ({ data: null, error });

/** Puts a file in the media library, in a folder or at the top level. Gives its address and the new listing, or throws the sentence to show. */
export async function uploadAsset(
  file: File,
  onProgress?: (percent: number) => void,
  folderId: string | null = null,
): Promise<{ url: string; listing: AssetListing }> {
  const mimeType = uploadMimeType(file);
  const started = await requestOrFail(() => createAssetUpload({ fileName: file.name, mimeType, sizeBytes: file.size, folderId }), failed);
  if (started.error || !started.data) throw new Error(started.error ?? "Failed to start the upload.");
  const { assetId, uploadUrl, url } = started.data;

  await putToPresignedUrl(uploadUrl, file, mimeType, onProgress);

  const confirmed = await requestOrFail(() => confirmAssetUpload(assetId), failed);
  if (confirmed.error || !confirmed.data) throw new Error(confirmed.error ?? "Failed to finish the upload.");
  return { url, listing: confirmed.data };
}
