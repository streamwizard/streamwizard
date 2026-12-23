import { constants, open, readlink, realpath } from "node:fs/promises";
import { join } from "node:path";

// Opens files in dirs an OBS container writes to, without following links. The
// name is resolved once, by open(); what was opened is then checked and read
// through the descriptor, so it stays the same file whatever happens to the
// path meanwhile.

const CHUNK_BYTES = 256 * 1024;

export interface ContainedFile {
  size: number;
  mtimeMs: number;
  // The bytes from `position` on, at most one chunk; empty at the end.
  read(position: number): Promise<Uint8Array>;
  // Reads from the start each time, up to the size at open.
  stream(): ReadableStream<Uint8Array>;
  close(): Promise<void>;
}

// Nothing is read before the consumer asks. `finish` runs once, at the end, on
// an error or when the consumer stops early.
function streamOf(read: ContainedFile["read"], finish: () => Promise<void> = async () => {}): ReadableStream<Uint8Array> {
  let position = 0;
  return new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        let chunk: Uint8Array;
        try {
          chunk = await read(position);
        } catch (err) {
          await finish();
          throw err;
        }
        if (chunk.byteLength > 0) {
          position += chunk.byteLength;
          controller.enqueue(chunk);
          return;
        }
        await finish();
        controller.close();
      },
      cancel: finish,
    },
    { highWaterMark: 0 },
  );
}

/** Opens the regular file `rel` under `base`. Throws when any part of `rel` is a link. */
export async function openContained(base: string, rel: string): Promise<ContainedFile> {
  // NOFOLLOW covers the last part. NONBLOCK: opening a pipe must not hang.
  const handle = await open(join(base, rel), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const st = await handle.stat();
    // Where the descriptor really is covers the folders in between.
    const actual = await readlink(`/proc/self/fd/${handle.fd}`);
    if (!st.isFile() || actual !== `${await realpath(base)}/${rel}`) {
      throw new Error(`${rel} is not a file inside its instance folder`);
    }
    const { size, mtimeMs } = st;
    const read = async (position: number) => {
      const buffer = new Uint8Array(Math.min(CHUNK_BYTES, size - position));
      if (buffer.byteLength === 0) return buffer;
      const { bytesRead } = await handle.read(buffer, 0, buffer.byteLength, position);
      return buffer.subarray(0, bytesRead);
    };
    return { size, mtimeMs, read, stream: () => streamOf(read), close: () => handle.close() };
  } catch (err) {
    await handle.close();
    throw err;
  }
}

/** The content of openContained(base, rel), opened on the first read and closed at the end. */
export function streamContained(base: string, rel: string): ReadableStream<Uint8Array> {
  let file: ContainedFile | null = null;
  return streamOf(
    async (position) => {
      file ??= await openContained(base, rel);
      return file.read(position);
    },
    async () => file?.close(),
  );
}
