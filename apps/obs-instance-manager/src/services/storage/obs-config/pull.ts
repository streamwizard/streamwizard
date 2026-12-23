import { mkdir, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { debug, log } from "@/utils/logger";
import { isPluginPath, isSyncedConfigPath, isSyncedMediaPath } from "@/services/storage/obs-sync-policy";
import { resolveSafe } from "@/services/storage/media-paths";
import { listObjects } from "@/services/storage/s3-objects";
import { emptyManifest, writeManifest, type SyncManifest } from "./manifest";
import { fsyncPath, fsyncTree } from "./fsync";
import {
  CONFIG_BASE,
  CONFIG_SUBDIR,
  DEFAULT_TEMPLATE,
  instanceDir,
  localConfigDir,
  MEDIA_SUBDIR,
  pathExists,
  planVideoFile,
  pullDir,
  s3MediaPrefix,
  s3Prefix,
  templatePrefix,
} from "./paths";
import { downloadPrefix, pruneKeys, splitByPolicy } from "./sync";
import { pushObsConfig } from "./push";
import { removeLocalConfig } from "./cleanup";
import { setAsideUnpulledConfig } from "./set-aside";

// Replaces the local basic/profiles/ with the template's. Wipes first, so if
// S3 is down the instance boots without a profile (OBS creates a default)
// rather than with a user-edited one.
// `profiles` is that folder, already checked for links.
async function applyTemplateProfile(instanceId: string, template: string, profiles: string): Promise<void> {
  const localBase = localConfigDir(instanceId);
  await rm(profiles, { recursive: true, force: true });
  const tPrefix = templatePrefix(template);
  const keys = (await listObjects(`${tPrefix}basic/profiles/`)).map((o) => o.key);
  await downloadPrefix(keys, tPrefix, localBase, {
    entries: {},
    source: "template",
    hashContent: false,
    filter: () => false,
  });
}

// Downloads the user's OBS config from S3 into the instance's local bind-mount
// directory. Always applies the named template as a base layer first so shared
// assets (default scenes, the plan's profile, etc.) reach every instance
// automatically. The instance's own config is then overlaid on top, so user
// changes always win.
//
// All or nothing: if any file can't be fetched this throws and leaves no
// instance dir, and the caller must not start the container. OBS would boot on
// template files, and the next push would save those as the user's config.
export async function pullObsConfig(userId: string, instanceId: string, template = DEFAULT_TEMPLATE): Promise<void> {
  await setAsideUnpulledConfig(instanceId);

  // A dir left behind by a crash or a failed final push holds changes S3 may
  // not have. Push it first so pulling doesn't clobber it with older state; if
  // S3 can't take it, start from it as-is rather than lose it.
  if (await pathExists(instanceDir(instanceId))) {
    // Media alone (an upload that landed after a stop) is no config to boot from.
    const bootable = await pathExists(localConfigDir(instanceId));
    try {
      await pushObsConfig(userId, instanceId);
    } catch (e) {
      if (!bootable) throw e;
      log("warn", "leftover local config could not be pushed, starting from it as-is", {
        instanceId,
        error: (e as Error).message,
      });
      await rm(planVideoFile(instanceId), { force: true });
      // The profile is still plan-owned: never start from one the user may
      // have edited in the last run. A link in its path fails the start.
      const profiles = await resolveSafe(localConfigDir(instanceId), "basic/profiles");
      await applyTemplateProfile(instanceId, template, profiles).catch((err) =>
        log("warn", "could not re-apply template profile to leftover config", {
          instanceId,
          error: (err as Error).message,
        })
      );
      return;
    }
    await removeLocalConfig(instanceId);
    log("info", "pushed leftover local config before pull", { instanceId });
  }

  const dir = pullDir(instanceId);
  await rm(dir, { recursive: true, force: true }); // from a pull that was cut off
  try {
    await downloadConfig(userId, instanceId, template, dir);
    await fsyncTree(dir);
    await rename(dir, instanceDir(instanceId));
    await fsyncPath(CONFIG_BASE);
  } catch (e) {
    await rm(dir, { recursive: true, force: true }).catch((err) =>
      log("warn", "failed to remove a half-done config pull", { instanceId, error: (err as Error).message })
    );
    throw e;
  }
}

// Fills `dir` with the instance's config, media and manifest.
async function downloadConfig(userId: string, instanceId: string, template: string, dir: string): Promise<void> {
  const localBase = join(dir, CONFIG_SUBDIR);
  await mkdir(localBase, { recursive: true });
  const manifest = emptyManifest();

  // Template base layer (default config, scenes, the plan's profile). Plugin
  // binaries are excluded — they're shared across all instances via
  // syncPlugins()/PLUGINS_LOCAL_DIR and bind-mounted directly into the
  // container. This filter is defensive: it holds even if a template still has
  // (or regains) its own plugins/ subtree in S3.
  const tPrefix = templatePrefix(template);
  const allTemplateKeys = (await listObjects(tPrefix)).map((o) => o.key);
  const templateKeys = allTemplateKeys.filter((key) => !isPluginPath(key.slice(tPrefix.length)));
  await downloadPrefix(templateKeys, tPrefix, localBase, {
    entries: manifest.config,
    source: "template",
    hashContent: true,
    filter: isSyncedConfigPath,
  });
  if (templateKeys.length > 0) {
    debug("s3", `applied template "${template}" (${templateKeys.length} files) for instance ${instanceId}`);
  }

  // Overlay the instance's own config on top. Only policy-synced paths are
  // restored -- notably never basic/profiles/ (plan-owned, from the template
  // above) or plugins/ -- and the rest is pruned from S3.
  const prefix = s3Prefix(userId, instanceId);
  const { keep, junk } = splitByPolicy(
    (await listObjects(prefix)).map((o) => o.key),
    prefix,
    isSyncedConfigPath,
  );
  await downloadPrefix(keep, prefix, localBase, {
    entries: manifest.config,
    source: "overlay",
    hashContent: true,
    filter: isSyncedConfigPath,
  });
  await pruneKeys(junk, instanceId, "config");
  if (keep.length > 0) {
    log("info", "obs config pulled from S3", { userId, instanceId, template, templateFiles: templateKeys.length, instanceFiles: keep.length });
  } else {
    log("info", "no instance config in S3, started from template", { userId, instanceId, template, templateFiles: templateKeys.length });
  }

  await downloadMedia(userId, instanceId, manifest, join(dir, MEDIA_SUBDIR));
  await writeManifest(dir, { ...manifest, pulled: true });
}

// Restores whatever the user previously placed in OBS's media folder (see
// clients/docker.ts's /home/app/media bind mount). No template layer here — media
// is purely user-owned, unlike config which has a shared default base.
async function downloadMedia(userId: string, instanceId: string, manifest: SyncManifest, localBase: string): Promise<void> {
  await mkdir(localBase, { recursive: true });

  const prefix = s3MediaPrefix(userId, instanceId);
  const { keep, junk } = splitByPolicy(
    (await listObjects(prefix)).map((o) => o.key),
    prefix,
    isSyncedMediaPath,
  );
  await downloadPrefix(keep, prefix, localBase, {
    entries: manifest.media,
    source: "overlay",
    hashContent: false,
    filter: isSyncedMediaPath,
  });
  await pruneKeys(junk, instanceId, "media");
  if (keep.length > 0) {
    log("info", "obs media pulled from S3", { userId, instanceId, files: keep.length });
  } else {
    debug("s3", `no media in S3 for instance ${instanceId}`);
  }
}
