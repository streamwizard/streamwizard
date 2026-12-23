import { constants, mkdir, open, type FileHandle } from "node:fs/promises";

// Opens folders in dirs an OBS container writes to, without following links.
// Each folder on the way is opened from the one before it, so none of them is
// looked up by a path that may have changed since. Working through the open
// folder (at) keeps to that same folder, whatever its name points at later.

export interface ContainedDir extends AsyncDisposable {
  /** Path of the open folder, valid until it is closed. */
  path: string;
  /** Path of an entry in it. `name` is one file or folder name. */
  at(name: string): string;
}

// Fails with ENOTDIR for a link.
const DIR_FLAGS = constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW;

function containedDir(handle: FileHandle): ContainedDir {
  const path = `/proc/self/fd/${handle.fd}`;
  return { path, at: (name) => `${path}/${name}`, [Symbol.asyncDispose]: () => handle.close() };
}

/**
 * Opens the folder `rel` ("/"-separated, "" for the base itself) under `base`.
 * Throws ENOTDIR when a part of `rel` is a link or a file, and ENOENT when one
 * is missing, unless `create` is set.
 */
export async function openContainedDir(
  base: string,
  rel: string,
  { create = false }: { create?: boolean } = {},
): Promise<ContainedDir> {
  let dir = containedDir(await open(base, DIR_FLAGS));
  for (const name of rel.split("/").filter(Boolean)) {
    await using parent = dir;
    if (create) {
      await mkdir(parent.at(name)).catch((e: NodeJS.ErrnoException) => {
        if (e.code !== "EEXIST") throw e;
      });
    }
    dir = containedDir(await open(parent.at(name), DIR_FLAGS));
  }
  return dir;
}
