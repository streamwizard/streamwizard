import { ascii, asksToTurn, concat, slice, viewOf, type ImageFile } from "./bytes";

const RIFF_HEADER = 12;
const FRAME_HEADER = 16;
const FRAME_CHUNKS = new Set(["VP8 ", "VP8L", "ALPH"]);
const PICTURE_CHUNKS = new Set([...FRAME_CHUNKS, "VP8X", "ICCP", "ANIM", "ANMF"]);
// Bits of the VP8X header that announce the Exif and XMP chunks.
const ANNOUNCED_EXTRAS = 0x08 | 0x04;

interface Chunk {
  name: string;
  data: Uint8Array;
}

function chunksOf(bytes: Uint8Array): Chunk[] {
  const view = viewOf(bytes);
  const chunks: Chunk[] = [];
  for (let at = 0; at < bytes.length; ) {
    const size = view.getUint32(at + 4, true);
    chunks.push({ name: ascii(bytes, at, 4), data: slice(bytes, at + 8, at + 8 + size) });
    at += 8 + size + (size % 2);
  }
  return chunks;
}

function writeChunk({ name, data }: Chunk): Uint8Array {
  const chunk = new Uint8Array(8 + data.length + (data.length % 2));
  chunk.set([...name].map((letter) => letter.charCodeAt(0)));
  viewOf(chunk).setUint32(4, data.length, true);
  chunk.set(data, 8);
  return chunk;
}

function pictureOnly(chunk: Chunk): Chunk {
  if (chunk.name === "VP8X") {
    const data = chunk.data.slice();
    data[0]! &= ~ANNOUNCED_EXTRAS;
    return { name: chunk.name, data };
  }
  if (chunk.name === "ANMF") {
    const frame = chunksOf(chunk.data.subarray(FRAME_HEADER)).filter(({ name }) => FRAME_CHUNKS.has(name));
    return { name: chunk.name, data: concat([slice(chunk.data, 0, FRAME_HEADER), ...frame.map(writeChunk)]) };
  }
  return chunk;
}

function sizeOf({ name, data }: Chunk): { width: number; height: number } {
  const view = viewOf(data);
  if (name === "VP8X") {
    const uint24 = (at: number) => view.getUint16(at, true) | (view.getUint8(at + 2) << 16);
    return { width: uint24(4) + 1, height: uint24(7) + 1 };
  }
  if (name === "VP8L") {
    const bits = view.getUint32(1, true);
    return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
  }
  if (name === "VP8 ") {
    return { width: view.getUint16(6, true) & 0x3fff, height: view.getUint16(8, true) & 0x3fff };
  }
  throw new RangeError("no header");
}

export function readWebp(bytes: Uint8Array): ImageFile {
  const chunks = chunksOf(slice(bytes, RIFF_HEADER, 8 + viewOf(bytes).getUint32(4, true)));
  const first = chunks[0];
  if (!first) throw new RangeError("empty");
  const names = new Set(chunks.map(({ name }) => name));
  if (!["VP8 ", "VP8L", "ANMF"].some((name) => names.has(name))) throw new RangeError("no picture");

  const body = concat(chunks.filter(({ name }) => PICTURE_CHUNKS.has(name)).map((chunk) => writeChunk(pictureOnly(chunk))));
  const header = bytes.slice(0, RIFF_HEADER);
  viewOf(header).setUint32(4, body.length + 4, true);
  return {
    type: "image/webp",
    ...sizeOf(first),
    animated: names.has("ANMF"),
    turned: chunks.some(({ name, data }) => name === "EXIF" && asksToTurn(data)),
    lossless: names.has("VP8L"),
    bytes: concat([header, body]),
  };
}
