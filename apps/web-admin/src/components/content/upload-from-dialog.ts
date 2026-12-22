import { guardRequest } from "@/lib/actions/guard-request";
import { StalledError, untilStalled } from "@/lib/stall-guard";
import { uploadCmsImage, type UploadOptions } from "./upload-image";

/** Without any progress for this long, the upload is given up. */
const STALL_MS = 45_000;

type StoppableUpload = UploadOptions & { signal: AbortSignal };
type UploadResult = Awaited<ReturnType<typeof uploadCmsImage>>;

/**
 * uploadCmsImage that gives up when nothing moves, and can be stopped. Null
 * when `signal` stopped it. Rejects when a request never got through.
 */
export function uploadUntilStalled(
  file: File,
  { signal, onProgress, ...options }: StoppableUpload,
): Promise<UploadResult | null> {
  return untilStalled(
    (alive, stop) =>
      uploadCmsImage(file, {
        ...options,
        signal: stop,
        onProgress: (percent) => {
          alive();
          onProgress?.(percent);
        },
      }),
    { ms: STALL_MS, signal },
  ).catch((error: unknown) => {
    if (error instanceof StalledError)
      return { error: "The upload stalled. Check your connection and try again.", asset: null };
    if (signal.aborted) return null;
    throw error;
  });
}

/**
 * The same for a dialog that uploads one image at a time. Null too when the
 * request never got through (guardRequest told them).
 */
export function uploadFromDialog(file: File, options: StoppableUpload): Promise<UploadResult | null> {
  return guardRequest(() => uploadUntilStalled(file, options));
}
