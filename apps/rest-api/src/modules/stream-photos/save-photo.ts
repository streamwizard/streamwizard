import type { ConfirmUserAssetInput, ReserveUserAssetInput } from "@repo/supabase/queries/assets/assets";
import { type AssetEnvironment, assetKey } from "@repo/storage/asset-key";
import type { NeutralEvent } from "@repo/workflows/events/types";
import { photoEvent } from "@repo/workflows/events/photo";

/**
 * Keeps a photo of a stream, for the workflow step "Take a photo of my stream",
 * in the streamer's media library. The workflow then goes on with its link.
 *
 * The photo's id is the id of the wait the workflow made for it, and the file's
 * id in the library, so one that is sent again is not stored twice. On a bad
 * connection it may come when the workflow has stopped waiting: it is kept all
 * the same.
 */

/** Without a plan that says otherwise. The same number as in the website's lib/media/asset-listing.ts. */
const DEFAULT_QUOTA_MB = 100;
const MB = 1024 * 1024;
/** How long a file that is being uploaded holds its room. The same as for an upload on the website. */
const RESERVED_MS = 60 * 60_000;
const MIME_TYPE = "image/webp";

/** The workflow that asked for a photo: whose it is, and whether it still waits. */
export type PhotoWait = { userId: string; open: boolean };

export type PhotoDeps = {
  environment: AssetEnvironment;
  /** Null where this environment has no media storage. */
  storage: { putObject(key: string, body: Uint8Array, contentType: string, cacheControl?: string): Promise<void> } | null;
  quotaMb(userId: string): Promise<number | null>;
  /** The key of this photo when it is in the library already. */
  readyKey(photoId: string, userId: string): Promise<string | null>;
  /** False when it doesn't fit. A photo that is being stored already is fine. */
  reserve(input: ReserveUserAssetInput): Promise<boolean>;
  confirm(input: ConfirmUserAssetInput): Promise<string>;
  /** Hands the photo to the workflow engine. False when it can't be reached. */
  handIn(userId: string, event: NeutralEvent): Promise<boolean>;
  now?: () => Date;
};

export type SavePhotoResult = "ok" | "no_room" | "no_storage" | "unavailable";

export function createPhotoSaver(deps: PhotoDeps) {
  const now = deps.now ?? (() => new Date());

  /** Its key in the library, or why it isn't there. */
  async function store(userId: string, photoId: string, picture: Uint8Array): Promise<{ key: string } | { problem: "no_room" | "no_storage" }> {
    const ready = await deps.readyKey(photoId, userId);
    if (ready) return { key: ready };
    if (!deps.storage) return { problem: "no_storage" };

    const at = now();
    const fileName = `stream-photo-${at.toISOString().slice(0, 19).replaceAll(":", "-")}.webp`;
    const key = assetKey({ userId, environment: deps.environment, assetId: photoId, fileName });
    const room = {
      id: photoId,
      userId,
      quotaBytes: ((await deps.quotaMb(userId)) ?? DEFAULT_QUOTA_MB) * MB,
      reservationCutoff: new Date(at.getTime() - RESERVED_MS).toISOString(),
    };
    if (!(await deps.reserve({ ...room, key, fileName, mimeType: MIME_TYPE, sizeBytes: picture.byteLength, kind: "image" }))) return { problem: "no_room" };
    await deps.storage.putObject(key, picture, MIME_TYPE, "public, max-age=31536000, immutable");
    return (await deps.confirm(room)) === "ready" ? { key } : { problem: "no_room" };
  }

  return async function savePhoto(photo: { photoId: string; wait: PhotoWait; picture: Uint8Array }): Promise<SavePhotoResult> {
    const { photoId, wait, picture } = photo;
    const stored = await store(wait.userId, photoId, picture);
    if (wait.open) {
      const at = now();
      const event = "key" in stored ? photoEvent({ photoId, key: stored.key, at }) : photoEvent({ photoId, problem: stored.problem === "no_room" ? "no_room" : "failed", at });
      if (!(await deps.handIn(wait.userId, event))) return "unavailable";
    }
    return "key" in stored ? "ok" : stored.problem;
  };
}
