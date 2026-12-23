import { open, rm } from "node:fs/promises";
import { join } from "node:path";
import { MediaError } from "@/services/storage/media-error";
import { instanceDir } from "@/services/storage/obs-config/paths";
import { OBS_MEDIA_MAX_FILE_BYTES } from "@/utils/constants";
import { debug } from "@/utils/logger";
import { contentMatchesExtension, MEDIA_SNIFF_BYTES } from "@/utils/media-types";

// OBS runs as uid/gid 1000 inside the container (obs-cloud-container Dockerfile).
// The manager process runs as root, so files it writes land root-owned; chown
// them so OBS can read them in the file picker. Best-effort: if the manager
// isn't root, world-readable default perms still let OBS read.
const OBS_UID = 1000;
const OBS_GID = 1000;

export interface ReceiveLimits {
  // Bytes the instance may still store.
  maxBytes: number;
  // Longest wait for the next piece of the body.
  stallMs: number;
}

export function assertWithinLimits(size: number, maxBytes: number): void {
  if (size > OBS_MEDIA_MAX_FILE_BYTES) throw new MediaError("File exceeds the maximum allowed size", 413);
  if (size > maxBytes) throw new MediaError("Upload would exceed the storage quota", 413);
}

async function* chunksOf(body: NonNullable<Request["body"]>, stallMs: number): AsyncGenerator<Uint8Array> {
  const reader = body.getReader();
  try {
    while (true) {
      const stalled = Promise.withResolvers<never>();
      const timer = setTimeout(() => stalled.reject(new MediaError("The upload stopped arriving. Try again.", 408)), stallMs);
      const { done, value } = await Promise.race([reader.read(), stalled.promise]).finally(() => clearTimeout(timer));
      if (done) return;
      yield value;
    }
  } finally {
    // Ends a body nobody reads any further; a no-op at its end.
    await reader.cancel().catch((e) => debug("media", `cancelling an upload body failed: ${(e as Error).message}`));
  }
}

// Writes an upload to a temp file, enforcing the limits as bytes arrive (so an
// oversized or quota-busting upload is aborted mid-stream, not after buffering
// it all), and returns its path. The caller moves or removes the file.
//
// The temp file sits in the instance dir but outside both bind mounts: the
// container can't touch it, and a stop takes it away with the dir.
export async function receiveUpload(
  instanceId: string,
  ext: string,
  body: NonNullable<Request["body"]>,
  limits: ReceiveLimits,
): Promise<string> {
  const tmp = join(instanceDir(instanceId), `.upload-${crypto.randomUUID()}.tmp`);
  const file = await open(tmp, "wx").catch((e: NodeJS.ErrnoException) => {
    if (e.code === "ENOENT") throw new MediaError("Start the instance to manage files", 409);
    throw e;
  });

  try {
    let written = 0;
    // The leading bytes, until there are enough to compare with the claimed
    // extension: a disguised non-media blob never gets into the media dir or S3.
    let head: Uint8Array | null = new Uint8Array(0);
    const verifyHead = (bytes: Uint8Array) => {
      if (!contentMatchesExtension(ext, bytes.subarray(0, MEDIA_SNIFF_BYTES))) {
        throw new MediaError("File contents do not match its extension", 400);
      }
      head = null;
    };

    for await (const chunk of chunksOf(body, limits.stallMs)) {
      written += chunk.byteLength;
      assertWithinLimits(written, limits.maxBytes);
      if (head) {
        head = Buffer.concat([head, chunk]);
        if (head.byteLength >= MEDIA_SNIFF_BYTES) verifyHead(head);
      }
      await file.appendFile(chunk);
    }
    // Ended before MEDIA_SNIFF_BYTES (a tiny file): verify what we got.
    if (head) verifyHead(head);

    await file.chown(OBS_UID, OBS_GID).catch((e) => debug("media", `chown failed for ${tmp}: ${(e as Error).message}`));
    return tmp;
  } catch (err) {
    await rm(tmp, { force: true });
    throw err;
  } finally {
    await file.close();
  }
}
