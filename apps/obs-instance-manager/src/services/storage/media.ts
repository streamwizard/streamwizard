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
import { lstat, mkdir, readdir, rename, rm, unlink } from "node:fs/promises";
import { posix } from "node:path";
import { deleteObsMediaFile, localMediaDir, moveObsMediaFile, pushObsMediaFile } from "@/services/storage/obs-config";
import { updateInstance } from "@/clients/streamwizard-api/instances";
import { withInstanceLock } from "@/utils/instance-lock";
import { MEDIA_UPLOAD_STALL_MS } from "@/utils/constants";
import { extensionOf, isAllowedExtension } from "@/utils/media-types";
import { log } from "@/utils/logger";
import { openContainedDir } from "@/services/storage/contained-dir";
import { streamContained } from "@/services/storage/contained-file";
import { MediaError } from "@/services/storage/media-error";
import { lexicalClean } from "@/services/storage/media-paths";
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

// The path of `rel` in its folder, opened without following links. The container
// can change the tree at any time, so a check and the change that relies on it
// both go through this one path.
async function withMediaPath<T>(
  instanceId: string,
  rel: string,
  run: (path: string) => Promise<T>,
  options: { create?: boolean } = {},
): Promise<T> {
  const { dir, base } = posix.parse(rel);
  await using parent = await openContainedDir(localMediaDir(instanceId), dir, options).catch((e: NodeJS.ErrnoException) => {
    if (e.code === "ENOENT") throw new MediaError("File not found", 404);
    if (e.code === "ENOTDIR") throw new MediaError("Invalid file path", 400);
    throw e;
  });
  return await run(parent.at(base)); // await: the folder stays open until then
}

// Throws MediaError(404) if it isn't a real file (lstat: nor a link to one).
async function statMediaFile(path: string): Promise<{ size: number }> {
  const st = await lstat(path).catch(() => null);
  if (!st?.isFile()) throw new MediaError("File not found", 404);
  return st;
}

// Every real file in the media dir. Links are left out.
async function listFiles(base: string, rel = ""): Promise<MediaFile[]> {
  // Null: gone, or not a folder any more, since its parent was read.
  await using dir = await openContainedDir(base, rel).catch((e: NodeJS.ErrnoException) => {
    if (e.code === "ENOENT" || e.code === "ENOTDIR") return null;
    throw e;
  });
  if (!dir) return [];

  const files: MediaFile[] = [];
  for (const entry of await readdir(dir.path, { withFileTypes: true })) {
    const path = posix.join(rel, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await listFiles(base, path)));
    } else if (entry.isFile()) {
      const st = await lstat(dir.at(entry.name)).catch(() => null);
      if (st?.isFile()) files.push({ path, size: st.size, modified: st.mtime.toISOString() });
    }
  }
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

  // rename() replaces whatever has the name, a link included, and doesn't follow it.
  await mkdir(localMediaDir(instance.id), { recursive: true });
  await withMediaPath(instance.id, rel, (path) => rename(tmp, path), { create: true });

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

    const from = lexicalClean(fromPath);
    const to = lexicalClean(toPath);
    await withMediaPath(instance.id, from, async (source) => {
      await statMediaFile(source);
      await withMediaPath(
        instance.id,
        to,
        async (target) => {
          // lstat: a link that has the name counts as a file that exists.
          if (await lstat(target).then(() => true, () => false)) {
            throw new MediaError("A file with that name already exists", 409);
          }
          await rename(source, target);
        },
        { create: true },
      );
    });

    // Move the S3 key too, so a restart's pull doesn't resurrect the
    // pre-rename file.
    await moveObsMediaFile(instance.user_id, instance.id, from, to).catch((e) =>
      log("warn", "S3 media move failed after rename", { instanceId: instance.id, error: (e as Error).message }),
    );

    log("info", "media file renamed", { instanceId: instance.id, from, to });
    return { scene_reference_warning: true };
  });
}

export async function deleteFile(
  instance: { id: string; user_id: string; storage_quota_mb: number },
  relPath: string,
): Promise<MediaListing> {
  return withInstanceLock(instance.id, async () => {
    const rel = lexicalClean(relPath);
    await withMediaPath(instance.id, rel, async (path) => {
      await statMediaFile(path);
      await unlink(path); // removes a link that took the name since, not its target
    });

    // Delete the S3 key now rather than waiting for the next full push, so a
    // crash before then can't restore the file on the next start.
    await deleteObsMediaFile(instance.user_id, instance.id, rel).catch((e) =>
      log("warn", "S3 media key delete failed after delete", { instanceId: instance.id, error: (e as Error).message }),
    );

    log("info", "media file deleted", { instanceId: instance.id, path: rel });
    return getListing(instance);
  });
}

// Opens a single media file for download back to the browser. Throws
// MediaError(404) if it isn't a real file.
export async function resolveDownload(
  instanceId: string,
  relPath: string,
): Promise<{ stream: ReadableStream<Uint8Array>; name: string; size: number }> {
  const rel = lexicalClean(relPath);
  const { size } = await withMediaPath(instanceId, rel, statMediaFile);
  return { stream: streamContained(localMediaDir(instanceId), rel), name: posix.basename(rel), size };
}
