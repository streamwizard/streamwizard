import type { BannerImageType } from "./limits";
import { sniffBannerImageType } from "./limits";

export interface ImageSize {
  width: number;
  height: number;
}

/** Marks a jpeg's frame header, which has its size. C4, C8 and CC are other things in the same range. */
const isFrameHeader = (marker: number) => marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker);

function readJpegSize(view: DataView): ImageSize | null {
  let at = 2;
  while (at + 9 <= view.byteLength) {
    if (view.getUint8(at) !== 0xff) return null;
    const marker = view.getUint8(at + 1);
    // Any number of 0xFF may stand in front of a marker.
    if (marker === 0xff) {
      at += 1;
      continue;
    }
    if (isFrameHeader(marker)) return { height: view.getUint16(at + 5), width: view.getUint16(at + 7) };
    at += 2 + view.getUint16(at + 2);
  }
  return null;
}

const readers: Record<BannerImageType, (view: DataView) => ImageSize | null> = {
  "image/png": (view) => (view.byteLength < 24 ? null : { width: view.getUint32(16), height: view.getUint32(20) }),
  "image/gif": (view) => (view.byteLength < 10 ? null : { width: view.getUint16(6, true), height: view.getUint16(8, true) }),
  "image/jpeg": readJpegSize,
};

/**
 * How large a picture is, from the start of the file. Asked before anything
 * unpacks it: a small file can hold a picture that fills the memory. Null when
 * the file isn't a picture we take, or is damaged.
 */
export function readImageSize(bytes: Uint8Array): ImageSize | null {
  const type = sniffBannerImageType(bytes);
  const size = type && readers[type](new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength));
  return size && size.width > 0 && size.height > 0 ? size : null;
}
