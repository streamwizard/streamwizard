import { lstat } from "node:fs/promises";
import { join } from "node:path";

// Local disk layout and S3 key layout for an instance's OBS config/media.

export const PROFILE_NAME = "StreamWizard";

export const CONFIG_BASE = process.env.OBS_CONFIG_BASE ?? "/data/obs-configs";
const TEMPLATES_BASE = process.env.OBS_TEMPLATES_PREFIX ?? "obs-templates/";
export const DEFAULT_TEMPLATE = process.env.OBS_DEFAULT_TEMPLATE ?? "default";

export function templatePrefix(template: string): string {
  return `${TEMPLATES_BASE}${template}/`;
}

export function instanceDir(instanceId: string): string {
  return join(CONFIG_BASE, instanceId);
}

// Where a pull downloads to. It is renamed to instanceDir once every file is
// there, so an instance dir always holds a complete config: nothing that pushes
// or adopts ever sees the template without the user's files on top.
export function pullDir(instanceId: string): string {
  return join(CONFIG_BASE, `.pull-${instanceId}`);
}

// Where an instance dir goes before its files are deleted, for the same reason:
// a removal that stops halfway must not leave a dir that looks like the user
// deleted half their scenes.
export function removedDir(instanceId: string): string {
  return join(CONFIG_BASE, `.removed-${instanceId}`);
}

// Where a config dir that no pull finished is kept (see set-aside.ts).
export function setAsideDir(instanceId: string): string {
  return join(CONFIG_BASE, `.set-aside-${instanceId}`);
}

/** The instance one of the four dirs above belongs to, or null for any other name in CONFIG_BASE. */
export function instanceIdFromConfigDir(name: string): string | null {
  return /^(?:\.(?:pull|removed|set-aside)-)?([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/.exec(name)?.[1] ?? null;
}

// Dirs inside an instance dir (or a pull dir).
export const CONFIG_SUBDIR = "obs-studio";
export const MEDIA_SUBDIR = "media";

/** The video settings OBS started this run with (services/obs/plan-video.ts). */
export function planVideoFile(instanceId: string): string {
  return join(instanceDir(instanceId), ".plan-video.json");
}

export function localConfigDir(instanceId: string): string {
  return join(instanceDir(instanceId), CONFIG_SUBDIR);
}

// Exported so the media file-manager service (services/storage/media.ts) writes user
// uploads into the exact same dir that gets bind-mounted to /home/app/media
// and synced to S3 -- keeping one source of truth for the path.
export function localMediaDir(instanceId: string): string {
  return join(instanceDir(instanceId), MEDIA_SUBDIR);
}

export function s3Prefix(userId: string, instanceId: string): string {
  return `obs-configs/${userId}/${instanceId}/`;
}

export function s3MediaPrefix(userId: string, instanceId: string): string {
  return `obs-media/${userId}/${instanceId}/`;
}

export async function pathExists(path: string): Promise<boolean> {
  return lstat(path).then(
    () => true,
    () => false,
  );
}
