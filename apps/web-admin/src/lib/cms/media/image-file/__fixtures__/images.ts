import { crc32, deflateSync } from "node:zlib";

// Tiny image files, built here part by part so a test can add or leave out
// any of them. The PNGs hold real pixels; the others are only well formed.

type Bytes = Uint8Array<ArrayBuffer>;
type Part = string | number[] | Uint8Array;

/** Joins strings (one byte per letter), byte lists and byte arrays. */
export const bytes = (...parts: Part[]): Bytes =>
  new Uint8Array(Buffer.concat(parts.map((part) => (typeof part === "string" ? Buffer.from(part, "latin1") : Buffer.from(part)))));

const u16 = (value: number) => [value >> 8, value & 0xff];
const u32 = (value: number) => [...u16(value >>> 16), ...u16(value & 0xffff)];
const le = (value: number, length: number) => Array.from({ length }, (_, i) => (value >>> (8 * i)) & 0xff);

/** A block with one setting: how to turn the picture (1 is upright). */
export const orientation = (value: number, byteOrder: "II" | "MM" = "MM"): Bytes =>
  byteOrder === "MM"
    ? bytes("MM", u16(42), u32(8), u16(1), u16(0x0112), u16(3), u32(1), u16(value), u16(0), u32(0))
    : bytes("II", le(42, 2), le(8, 4), le(1, 2), le(0x0112, 2), le(3, 2), le(1, 4), le(value, 4), le(0, 4));

export const jpegSegment = (marker: number, ...data: Part[]) => {
  const body = bytes(...data);
  return bytes([0xff, marker], u16(body.length + 2), body);
};

export function jpeg({ width = 40, height = 30, extra = [] as Part[], scan = [1, 0xff, 0, 2, 0xff, 0xd0, 3] } = {}): Bytes {
  return bytes(
    [0xff, 0xd8],
    jpegSegment(0xe0, "JFIF\0", [1, 1, 0, 0, 1, 0, 1, 0, 0]),
    ...extra,
    jpegSegment(0xdb, new Uint8Array(65)),
    jpegSegment(0xc0, [8], u16(height), u16(width), [1, 1, 0x11, 0]),
    jpegSegment(0xda, [1, 1, 0, 0, 63, 0]),
    scan,
    [0xff, 0xd9],
  );
}

export const pngChunk = (name: string, ...data: Part[]) => {
  const body = bytes(name, ...data);
  return bytes(u32(body.length - 4), body, u32(crc32(body)));
};

export function png({ width = 4, height = 3, extra = [] as Part[] } = {}): Bytes {
  const rows = Buffer.alloc(height * (1 + width * 4), 0x80);
  for (let y = 0; y < height; y++) rows[y * (1 + width * 4)] = 0;
  return bytes(
    "\x89PNG\r\n\x1a\n",
    pngChunk("IHDR", u32(width), u32(height), [8, 6, 0, 0, 0]),
    ...extra,
    pngChunk("IDAT", deflateSync(rows)),
    pngChunk("IEND"),
  );
}

export const webpChunk = (name: string, ...data: Part[]) => {
  const body = bytes(...data);
  return bytes(name, le(body.length, 4), body, body.length % 2 ? [0] : []);
};

export const vp8 = (width: number, height: number) =>
  webpChunk("VP8 ", [0, 0, 0, 0x9d, 1, 0x2a], le(width, 2), le(height, 2), [7]);
export const vp8l = (width: number, height: number) =>
  webpChunk("VP8L", [0x2f], le((width - 1) | ((height - 1) << 14), 4), [7, 7]);
export const vp8x = (flags: number, width: number, height: number) =>
  webpChunk("VP8X", [flags, 0, 0, 0], le(width - 1, 3), le(height - 1, 3));

export const webp = (...chunks: Uint8Array[]): Bytes => {
  const body = bytes("WEBP", ...chunks);
  return bytes("RIFF", le(body.length, 4), body);
};

export const gifExtension = (label: number, ...blocks: string[]) =>
  bytes([0x21, label], ...blocks.map((block) => bytes([block.length], block)), [0]);
export const gifFrame = bytes([0x2c, 0, 0, 0, 0], le(6, 2), le(5, 2), [0, 2, 2, 0x4c, 1, 0]);
/** 6 x 5, two colours. */
export const gif = (...parts: Uint8Array[]): Bytes =>
  bytes("GIF89a", le(6, 2), le(5, 2), [0x80, 0, 0], new Uint8Array(6), ...parts, [0x3b]);

export const box = (name: string, ...data: Part[]) => {
  const body = bytes(...data);
  return bytes(u32(body.length + 8), name, body);
};

/** 64 x 48 pixels, then turned by `quarterTurns`. The first item is the picture. */
export function avif({ items = ["av01"], quarterTurns = 0, properties = [] as Part[], after = [] as Part[], brand = "avif" } = {}): Bytes {
  const full = [0, 0, 0, 0];
  const infe = items.map((type, i) => box("infe", [2, 0, 0, 0], u16(i + 1), u16(0), type, [0]));
  return bytes(
    box("ftyp", brand, u32(0), "mif1"),
    box(
      "meta",
      full,
      box("pitm", full, u16(1)),
      box("iinf", full, u16(items.length), ...infe),
      box(
        "iprp",
        box("ipco", box("ispe", full, u32(64), u32(48)), box("irot", [quarterTurns]), ...properties),
        box("ipma", full, u32(1), u16(1), [2, 1, 2]),
      ),
    ),
    ...after,
    box("mdat", [1, 2, 3]),
  );
}
