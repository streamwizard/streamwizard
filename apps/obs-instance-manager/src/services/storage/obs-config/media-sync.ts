import { debug } from "@/utils/logger";
import { openContained, type ContainedFile } from "@/services/storage/contained-file";
import { isSyncedMediaPath } from "@/services/storage/obs-sync-policy";
import { copyObject, deleteKeys, uploadFile } from "@/services/storage/s3-objects";
import { loadManifest, saveManifest, type SyncManifest } from "./manifest";
import { localMediaDir, s3MediaPrefix } from "./paths";

// ── Single media files (file-manager routes) ────────────────────────────────
// The media routes change one file at a time under the instance lock, so they
// sync just that key instead of the whole dir.

function trackMediaFile(manifest: SyncManifest, relPath: string, file: ContainedFile): void {
  manifest.media[relPath] = { size: file.size, mtimeMs: file.mtimeMs, hash: "", source: "overlay" };
}

// Never creates a manifest: only a pull does (see manifest.ts).
async function updateManifest(instanceId: string, change: (manifest: SyncManifest) => void): Promise<void> {
  const manifest = await loadManifest(instanceId);
  if (!manifest) return;
  change(manifest);
  await saveManifest(instanceId, manifest);
}

export async function pushObsMediaFile(userId: string, instanceId: string, relPath: string): Promise<void> {
  if (!isSyncedMediaPath(relPath)) return;
  const file = await openContained(localMediaDir(instanceId), relPath);
  try {
    await uploadFile(`${s3MediaPrefix(userId, instanceId)}${relPath}`, file);
    await updateManifest(instanceId, (manifest) => trackMediaFile(manifest, relPath, file));
  } finally {
    await file.close();
  }
  debug("s3", `pushed media object ${relPath} for instance ${instanceId}`);
}

// Server-side copy to the new key (falling back to an upload if the old key
// isn't in S3 yet), then drop the old key so a restart doesn't resurrect the
// pre-rename file. If this fails midway the manifest still tracks the old
// name, so the next full push uploads the new one and deletes the old one.
export async function moveObsMediaFile(userId: string, instanceId: string, fromRel: string, toRel: string): Promise<void> {
  const prefix = s3MediaPrefix(userId, instanceId);
  const file = await openContained(localMediaDir(instanceId), toRel);
  try {
    try {
      await copyObject(`${prefix}${fromRel}`, `${prefix}${toRel}`);
    } catch (e) {
      debug("s3", `copy failed for ${prefix}${fromRel}, uploading instead: ${(e as Error).message}`);
      await uploadFile(`${prefix}${toRel}`, file);
    }
    await deleteKeys([`${prefix}${fromRel}`]);

    await updateManifest(instanceId, (manifest) => {
      delete manifest.media[fromRel];
      trackMediaFile(manifest, toRel, file);
    });
  } finally {
    await file.close();
  }
  debug("s3", `moved media object ${fromRel} -> ${toRel} for instance ${instanceId}`);
}

// Deletes a single media object from S3 by its path relative to the media root.
// The manifest entry is only dropped once S3 confirms, so a failed delete is
// retried by the next full push.
export async function deleteObsMediaFile(userId: string, instanceId: string, relPath: string): Promise<void> {
  const key = `${s3MediaPrefix(userId, instanceId)}${relPath}`;
  const deleted = await deleteKeys([key]);
  if (deleted.length === 0) throw new Error(`S3 refused to delete ${key}`);

  await updateManifest(instanceId, (manifest) => {
    delete manifest.media[relPath];
  });
  debug("s3", `deleted media object ${key}`);
}
