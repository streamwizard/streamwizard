import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fsyncPath } from "./fsync";
import { instanceDir } from "./paths";

// ── Sync manifest ───────────────────────────────────────────────────────────
// Records what S3 holds for each synced file, so a push only uploads files
// that changed and deletes keys for files that are gone. It lives in the
// instance dir but outside both bind mounts (obs-studio/ and media/), so the
// container can't tamper with it, and removeLocalConfig takes it with it.
//
// Only a finished pull creates it, everything else just updates it. So it also
// says that the dir holds the user's whole config: without one, the config in
// it is never pushed or booted from (see set-aside.ts).
//
// source "template": the file came from the plan template and the user's
// overlay prefix doesn't hold it -- it's only uploaded once its content
// differs, and never deleted from S3 (it was never there).

export interface ManifestEntry {
  size: number;
  mtimeMs: number;
  // sha256 of the content; "" for media, which only our routes rewrite, so
  // size+mtime is enough and multi-GB files never get hashed.
  hash: string;
  source: "overlay" | "template";
}

export interface SyncManifest {
  version: 1;
  // Set by the pull that made the dir and kept by every save after it.
  pulled?: true;
  config: Record<string, ManifestEntry>;
  media: Record<string, ManifestEntry>;
}

export function emptyManifest(): SyncManifest {
  return { version: 1, config: {}, media: {} };
}

const MANIFEST_FILE = ".sync-manifest.json";

// Whether this instance's dir came from a finished pull.
export async function hasPulledConfig(instanceId: string): Promise<boolean> {
  return (await loadManifest(instanceId)) !== null;
}

// Null when there is none, none that can be read, or none from a pull. Older
// versions didn't record the pull and also saved a manifest without one; that
// one lists no config files, while a pull lists at least the template's.
export async function loadManifest(instanceId: string): Promise<SyncManifest | null> {
  const raw = await readFile(join(instanceDir(instanceId), MANIFEST_FILE), "utf8").catch((e: NodeJS.ErrnoException) => {
    if (e.code === "ENOENT") return null;
    throw e;
  });
  if (raw === null) return null;
  try {
    const m = JSON.parse(raw);
    if (m?.version !== 1 || !m.config || !m.media) return null;
    if (m.pulled !== true && Object.keys(m.config).length === 0) return null;
    return { ...m, pulled: true };
  } catch {
    return null;
  }
}

export async function saveManifest(instanceId: string, manifest: SyncManifest): Promise<void> {
  await writeManifest(instanceDir(instanceId), manifest);
}

export async function writeManifest(dir: string, manifest: SyncManifest): Promise<void> {
  const path = join(dir, MANIFEST_FILE);
  await mkdir(dirname(path), { recursive: true });
  const tmp = `${path}.tmp`;
  await writeFile(tmp, JSON.stringify(manifest));
  await fsyncPath(tmp);
  await rename(tmp, path);
}

export async function hashStream(content: ReadableStream<Uint8Array>): Promise<string> {
  const hasher = new Bun.CryptoHasher("sha256");
  for await (const chunk of content) hasher.update(chunk);
  return hasher.digest("hex");
}
