import { ascii, asksToTurn, concat, slice, viewOf, type ImageFile } from "./bytes";

const SOI = 0xd8;
const EOI = 0xd9;
const SOS = 0xda;
const APP0 = 0xe0;
const APP1 = 0xe1;
const APP2 = 0xe2;
const APP14 = 0xee;
// Huffman, arithmetic and quantization tables, line count, restart interval.
const TABLES = new Set([0xc4, 0xcc, 0xdb, 0xdc, 0xdd]);
// A JFIF header without a thumbnail is always this long.
const PLAIN_JFIF_LENGTH = 18;

const isFrame = (marker: number) =>
  marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;

function isPicturePart(marker: number, segment: Uint8Array): boolean {
  if (marker === APP0) return ascii(segment, 4, 5) === "JFIF\0" && segment.length === PLAIN_JFIF_LENGTH;
  if (marker === APP2) return ascii(segment, 4, 12) === "ICC_PROFILE\0";
  // Says how the colours are stored; without it some files change colour.
  if (marker === APP14) return ascii(segment, 4, 5) === "Adobe";
  return TABLES.has(marker) || isFrame(marker);
}

/** Where the scan data ends: at the next marker that isn't an escape or a restart. */
function scanEnd(bytes: Uint8Array, start: number): number {
  let at = bytes.indexOf(0xff, start);
  while (at !== -1 && at + 1 < bytes.length) {
    const next = bytes[at + 1]!;
    if (next !== 0 && next !== 0xff && !(next >= 0xd0 && next <= 0xd7)) return at;
    at = bytes.indexOf(0xff, next === 0xff ? at + 1 : at + 2);
  }
  throw new RangeError("no end marker");
}

export function readJpeg(bytes: Uint8Array): ImageFile {
  const view = viewOf(bytes);
  const kept = [bytes.subarray(0, 2)];
  let size: { width: number; height: number } | null = null;
  let turned = false;
  let at = 2;
  for (;;) {
    if (view.getUint8(at) !== 0xff) throw new RangeError("not a marker");
    const marker = view.getUint8(at + 1);
    // Any number of 0xff may pad the space before a marker.
    if (marker === 0xff) {
      at += 1;
      continue;
    }
    if (marker === EOI) break;
    if (marker === SOI || marker < 0xc0) throw new RangeError("unexpected marker");
    const end = at + 2 + view.getUint16(at + 2);
    const segment = slice(bytes, at, end);
    if (marker === SOS) {
      const next = scanEnd(bytes, end);
      kept.push(bytes.subarray(at, next));
      at = next;
      continue;
    }
    if (isFrame(marker)) size ??= { height: view.getUint16(at + 5), width: view.getUint16(at + 7) };
    if (marker === APP1 && ascii(segment, 4, 4) === "Exif") turned ||= asksToTurn(segment.subarray(4));
    if (isPicturePart(marker, segment)) kept.push(segment);
    at = end;
  }
  if (!size) throw new RangeError("no frame");
  // Whatever follows the end marker isn't part of this picture.
  kept.push(new Uint8Array([0xff, EOI]));
  return { type: "image/jpeg", ...size, animated: false, turned, lossless: false, bytes: concat(kept) };
}
