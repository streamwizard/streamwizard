import { WRONG_TYPE } from "@/lib/cms/media/media";
import { isAvif, readAvif } from "./avif";
import { ImageFileError, UNREADABLE, ascii, type ImageFile } from "./bytes";
import { readGif } from "./gif";
import { readJpeg } from "./jpeg";
import { readPng } from "./png";
import { readWebp } from "./webp";

function readerFor(bytes: Uint8Array): ((bytes: Uint8Array<ArrayBuffer>) => ImageFile) | null {
  if (ascii(bytes, 0, 3) === "\xff\xd8\xff") return readJpeg;
  if (ascii(bytes, 0, 8) === "\x89PNG\r\n\x1a\n") return readPng;
  if (/^GIF8[79]a/.test(ascii(bytes, 0, 6))) return readGif;
  if (ascii(bytes, 0, 4) === "RIFF" && ascii(bytes, 8, 4) === "WEBP") return readWebp;
  return isAvif(bytes) ? readAvif : null;
}

/**
 * Reads an image from its bytes: what it really is, whatever its name says,
 * its size, and the file with only the picture in it. Throws an
 * ImageFileError for anything we can't take.
 */
export function readImageFile(bytes: Uint8Array<ArrayBuffer>): ImageFile {
  try {
    const read = readerFor(bytes);
    if (!read) throw new ImageFileError(WRONG_TYPE);
    return read(bytes);
  } catch (error) {
    // The readers run off the end of a file that is cut short or damaged.
    if (error instanceof RangeError) throw new ImageFileError(UNREADABLE);
    throw error;
  }
}
