import { open, readdir } from "node:fs/promises";
import { join } from "node:path";
import { mapLimit } from "@/utils/concurrency";
import { S3_SYNC_CONCURRENCY } from "@/utils/constants";

// Waits until a file's content, or the names in a dir, are on disk.
export async function fsyncPath(path: string): Promise<void> {
  const handle = await open(path, "r");
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

// The same for a dir with everything in it, so a rename of it that survives a
// host crash can't end up with empty or missing files.
export async function fsyncTree(dir: string): Promise<void> {
  const names = await readdir(dir, { recursive: true });
  await mapLimit(["", ...names], S3_SYNC_CONCURRENCY, (name) => fsyncPath(join(dir, name)));
}
