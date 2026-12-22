import type { CmsImageType } from "@/lib/cms/media/media";

// Shared by the format readers in this folder. Pure: they run in the browser
// before an upload and on the server when it is confirmed.

/** An image we can't take. The message is written for the admin. */
export class ImageFileError extends Error {}

export const UNREADABLE = "Couldn't read that image. Try another file.";

export interface ImageFile {
  type: CmsImageType;
  /** Stored pixels: for a `turned` image, before the browser rotates it. */
  width: number;
  height: number;
  animated: boolean;
  /** Shown rotated or mirrored, by an instruction that isn't part of `bytes`. */
  turned: boolean;
  /** WebP only: stored without loss, so it has to be redrawn without loss too. */
  lossless: boolean;
  /** The file with only the parts needed to show the picture. */
  bytes: Uint8Array<ArrayBuffer>;
}

/** Big-endian unless said otherwise. Reading past the end throws a RangeError. */
export function viewOf(bytes: Uint8Array): DataView {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

/** Like subarray, but a range that runs past the end is an error. */
export function slice(bytes: Uint8Array, start: number, end: number): Uint8Array {
  if (start > end || end > bytes.length) throw new RangeError("past the end");
  return bytes.subarray(start, end);
}

export function ascii(bytes: Uint8Array, start: number, length: number): string {
  return String.fromCharCode(...bytes.subarray(start, start + length));
}

export function concat(parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const joined = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
  let at = 0;
  for (const part of parts) {
    joined.set(part, at);
    at += part.length;
  }
  return joined;
}

const EXIF_PREFIX = "Exif\0\0";
const ORIENTATION_TAG = 0x0112;

/** Whether an Exif block asks for the picture to be rotated or mirrored. */
export function asksToTurn(exif: Uint8Array): boolean {
  const tiff = ascii(exif, 0, EXIF_PREFIX.length) === EXIF_PREFIX ? exif.subarray(EXIF_PREFIX.length) : exif;
  try {
    const view = viewOf(tiff);
    const little = ascii(tiff, 0, 2) === "II";
    const directory = view.getUint32(4, little);
    const entries = view.getUint16(directory, little);
    for (let i = 0; i < entries; i++) {
      const entry = directory + 2 + i * 12;
      if (view.getUint16(entry, little) === ORIENTATION_TAG) return view.getUint16(entry + 8, little) !== 1;
    }
    return false;
  } catch {
    // Unreadable: let the browser decide by redrawing the image.
    return true;
  }
}
