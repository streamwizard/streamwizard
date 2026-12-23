// User media file-manager for a running instance's /home/app/media mount.
//
// All operations are scoped to localMediaDir(instanceId) -- the same host dir
// that clients/docker.ts bind-mounts to /home/app/media and that obs-config/ syncs
// to S3. Each mutation syncs just its own key. This service only ever touches files
// while the instance is running (the caller guards on status); on stop the
// existing lifecycle pushes to S3 and removes the local dir.
//
// Every mutation runs under withInstanceLock so an upload/rename/delete can
// never interleave with a stop's final push + removeLocalConfig, which would
// otherwise write into (or read from) a half-deleted tree. An upload takes it
// only once the whole body is here, so a slow one doesn't hold up a stop.
import { lstat, mkdir, readdir, rename, rm } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { deleteObsMediaFile, localMediaDir, moveObsMediaFile, pushObsMediaFile } from "@/services/storage/obs-config";
import { updateInstance } from "@/clients/streamwizard-api/instances";
import { withInstanceLock } from "@/utils/instance-lock";
import { MEDIA_UPLOAD_STALL_MS } from "@/utils/constants";
import { extensionOf, isAllowedExtension } from "@/utils/media-types";
import { log } from "@/utils/logger";
import { streamContained } from "@/services/storage/contained-file";
import { MediaError } from "@/services/storage/media-error";
import { lexicalClean, resolveSafe, toRel } from "@/services/storage/media-paths";
import { assertWithinLimits, receiveUpload } from "@/services/storage/media-receive";

export interface MediaFile {
  path: string; // relative to the media root, forward-slashed
  size: number;
  modified: string; // ISO
}

export interface MediaListing {
  files: MediaFile[];
  used_bytes: number;
  quota_bytes: number;
}


// Recursively walks the media dir, returning real files only (lstat guards
// against a symlink planted by the container pointing at host files).
async function walk(base: string, dir: string, out: MediaFile[]): Promise<void> {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return; // dir doesn't exist yet
  }
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      await walk(base, full, out);
    } else if (entry.isFile()) {
      const st = await lstat(full);
      if (st.isFile()) {
        out.push({ path: toRel(base, full), size: st.size, modified: st.mtime.toISOString() });
      }
    }
  }
}

async function listFiles(base: string): Promise<MediaFile[]> {
  const files: MediaFile[] = [];
  await walk(base, base, files);
  return files;
}

function quotaBytes(instance: { storage_quota_mb: number }): number {
  return instance.storage_quota_mb * 1024 * 1024;
}

// Persists the freshly-computed usage back to the DB (best-effort) so the
// dashboard's storage bar is correct without the panel re-summing anything.
async function syncUsage(instanceId: string, usedBytes: number): Promise<void> {
  await updateInstance(instanceId, { used_storage_bytes: usedBytes }).catch((e) =>
    log("warn", "failed to persist used_storage_bytes", { instanceId, error: (e as Error).message }),
  );
}

export async function getListing(instance: {
  id: string;
  storage_quota_mb: number;
}): Promise<MediaListing> {
  const base = localMediaDir(instance.id);
  const files = await listFiles(base);
  const used = files.reduce((sum, f) => sum + f.size, 0);
  await syncUsage(instance.id, used);
  return { files, used_bytes: used, quota_bytes: quotaBytes(instance) };
}

// What the instance may still store when the file at relPath is replaced.
async function bytesLeft(instance: { id: string; storage_quota_mb: number }, relPath: string): Promise<number> {
  const others = (await listFiles(localMediaDir(instance.id))).filter((f) => f.path !== relPath);
  return quotaBytes(instance) - others.reduce((sum, f) => sum + f.size, 0);
}

// Receives an upload next to the media root, then moves it into place and
// pushes it to S3. The per-file ceiling and the instance quota apply while the
// bytes arrive, and the quota again before the move.
export async function uploadFile(
  instance: { id: string; user_id: string; storage_quota_mb: number },
  relPath: string,
  body: NonNullable<Request["body"]>,
  declaredSize: number | null,
  { stallMs = MEDIA_UPLOAD_STALL_MS }: { stallMs?: number } = {},
): Promise<MediaListing> {
  // Fast reject on name and size before touching the stream. Content is
  // verified against the extension's magic bytes as it arrives.
  const ext = extensionOf(relPath);
  if (!ext || !isAllowedExtension(ext)) {
    throw new MediaError("Unsupported file type", 400);
  }
  const rel = lexicalClean(relPath);

  // One upload at a time per instance, in a queue of its own: several at once
  // could each fit the quota and fill the disk together.
  return withInstanceLock(`${instance.id}:upload`, async () => {
    const maxBytes = await bytesLeft(instance, rel);
    if (declaredSize !== null) assertWithinLimits(declaredSize, maxBytes);
    const tmp = await receiveUpload(instance.id, ext, body, { maxBytes, stallMs });
    try {
      return await withInstanceLock(instance.id, () => placeUpload(instance, rel, tmp));
    } finally {
      await rm(tmp, { force: true });
    }
  });
}

async function placeUpload(
  instance: { id: string; user_id: string; storage_quota_mb: number },
  rel: string,
  tmp: string,
): Promise<MediaListing> {
  const received = await lstat(tmp).catch(() => null);
  if (!received) throw new MediaError("Start the instance to manage files", 409); // stopped meanwhile
  assertWithinLimits(received.size, await bytesLeft(instance, rel));

  // rename() replaces whatever is at `abs` (including a symlink the container
  // may have raced onto it) rather than following it. resolveSafe verified that
  // the parent chain is symlink-free.
  const abs = await resolveSafe(localMediaDir(instance.id), rel);
  await mkdir(dirname(abs), { recursive: true });
  await rename(tmp, abs);

  await pushObsMediaFile(instance.user_id, instance.id, rel).catch((e) =>
    log("warn", "media push to S3 failed after upload", { instanceId: instance.id, error: (e as Error).message }),
  );

  log("info", "media file uploaded", { instanceId: instance.id, path: rel, bytes: received.size });
  return getListing(instance);
}

// Renames a file within the media root. Returns scene_reference_warning: true
// because OBS scene collections store absolute /home/app/media/... paths -- a
// rename silently breaks any source pointing at the old name. We warn rather
// than rewrite scene JSON (fragile, and OBS may be holding the file open).
export async function renameFile(
  instance: { id: string; user_id: string },
  fromPath: string,
  toPath: string,
): Promise<{ scene_reference_warning: boolean }> {
  return withInstanceLock(instance.id, async () => {
    // Keep the media dir to allowlisted extensions -- a rename must not turn a
    // stored asset into e.g. a .exe/.html sitting in our S3.
    if (!isAllowedExtension(extensionOf(toPath))) {
      throw new MediaError("Unsupported file type", 400);
    }

    const base = localMediaDir(instance.id);
    const fromAbs = await resolveSafe(base, fromPath);
    const toAbs = await resolveSafe(base, toPath);

    const src = await lstat(fromAbs).catch(() => null);
    if (!src || !src.isFile()) throw new MediaError("File not found", 404);
    // lstat (not stat) so a symlink squatting on the target name is treated as
    // "exists" and rejected rather than followed.
    if (await lstat(toAbs).then(() => true).catch(() => false)) {
      throw new MediaError("A file with that name already exists", 409);
    }

    await mkdir(dirname(toAbs), { recursive: true });
    await rename(fromAbs, toAbs);

    // Move the S3 key too, so a restart's pull doesn't resurrect the
    // pre-rename file.
    await moveObsMediaFile(instance.user_id, instance.id, toRel(base, fromAbs), toRel(base, toAbs)).catch((e) =>
      log("warn", "S3 media move failed after rename", { instanceId: instance.id, error: (e as Error).message }),
    );

    log("info", "media file renamed", { instanceId: instance.id, from: fromPath, to: toPath });
    return { scene_reference_warning: true };
  });
}

export async function deleteFile(
  instance: { id: string; user_id: string; storage_quota_mb: number },
  relPath: string,
): Promise<MediaListing> {
  return withInstanceLock(instance.id, async () => {
    const base = localMediaDir(instance.id);
    const abs = await resolveSafe(base, relPath);

    const st = await lstat(abs).catch(() => null);
    if (!st || !st.isFile()) throw new MediaError("File not found", 404);

    const rel = toRel(base, abs);
    // resolveSafe guaranteed no symlink component, and lstat above confirmed the
    // target is a real file, so this rm cannot traverse a symlink out of base.
    await rm(abs, { force: true });

    // Delete the S3 key now rather than waiting for the next full push, so a
    // crash before then can't restore the file on the next start.
    await deleteObsMediaFile(instance.user_id, instance.id, rel).catch((e) =>
      log("warn", "S3 media key delete failed after delete", { instanceId: instance.id, error: (e as Error).message }),
    );

    log("info", "media file deleted", { instanceId: instance.id, path: relPath });
    return getListing(instance);
  });
}

// Opens a single media file for download back to the browser. Throws
// MediaError(404) if it isn't a real file.
export async function resolveDownload(
  instanceId: string,
  relPath: string,
): Promise<{ stream: ReadableStream<Uint8Array>; name: string; size: number }> {
  const base = localMediaDir(instanceId);
  const abs = await resolveSafe(base, relPath);
  const st = await lstat(abs).catch(() => null);
  if (!st || !st.isFile()) throw new MediaError("File not found", 404);
  return { stream: streamContained(base, toRel(base, abs)), name: basename(abs), size: st.size };
}
