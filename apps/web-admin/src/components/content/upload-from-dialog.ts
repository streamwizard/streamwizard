import { guardRequest } from "@/lib/actions/guard-request";
import { StalledError, untilStalled } from "@/lib/stall-guard";
import { uploadCmsImage, type UploadOptions } from "./upload-image";

/** Without any progress for this long, the upload is given up. */
const STALL_MS = 45_000;

/**
 * uploadCmsImage for a dialog that can be closed halfway. Null when `signal`
 * stopped it, or when the request never got through (guardRequest told them).
 */
export function uploadFromDialog(
  file: File,
  { signal, onProgress, ...options }: UploadOptions & { signal: AbortSignal },
): Promise<Awaited<ReturnType<typeof uploadCmsImage>> | null> {
  return guardRequest(() =>
    untilStalled(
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
    }),
  );
}
