import { ImageFileError, ascii, slice, viewOf, type ImageFile } from "./bytes";

// AVIF keeps everything in nested boxes that point at each other by byte
// offset, so nothing can be cut out without rewriting the file. A file with
// more than the picture in it is refused instead.

const PICTURE_ONLY = "This AVIF holds more than the picture itself. Save it as a JPG, PNG or WebP and upload that.";
const NOT_ANIMATED = "Animated AVIF images don't work here. Use a GIF or an animated WebP.";

const FILE_BOXES = new Set(["ftyp", "meta", "mdat"]);
const META_BOXES = new Set(["hdlr", "pitm", "iloc", "iinf", "iprp", "iref", "idat", "grpl", "dinf"]);
// The picture, the tiles it is built from, and its transparency or HDR layers.
const PICTURE_ITEMS = new Set(["av01", "grid", "iovl", "iden", "tmap"]);
const PICTURE_PROPERTIES = new Set(
  "av1C ispe pixi colr pasp irot imir clap auxC clli mdcv cclv amve a1op a1lx lsel".split(" "),
);

interface Box {
  name: string;
  data: Uint8Array;
}

function boxesOf(bytes: Uint8Array): Box[] {
  const view = viewOf(bytes);
  const boxes: Box[] = [];
  for (let at = 0; at < bytes.length; ) {
    let size = view.getUint32(at);
    let header = 8;
    if (size === 1) {
      size = Number(view.getBigUint64(at + 8));
      header = 16;
    } else if (size === 0) size = bytes.length - at;
    boxes.push({ name: ascii(bytes, at + 4, 4), data: slice(bytes, at + header, at + size) });
    at += size;
  }
  return boxes;
}

function find(boxes: Box[], name: string): Uint8Array {
  const box = boxes.find((candidate) => candidate.name === name);
  if (!box) throw new RangeError(`no ${name}`);
  return box.data;
}

function requireOnly(names: string[], allowed: Set<string>) {
  if (names.some((name) => !allowed.has(name))) throw new ImageFileError(PICTURE_ONLY);
}

/** The type of every item in the file: its pictures and anything stored next to them. */
function itemTypes(iinf: Uint8Array): string[] {
  const entries = boxesOf(iinf.subarray(iinf[0] === 0 ? 6 : 8));
  // Version 2 has a 16-bit item id, version 3 a 32-bit one.
  return entries.map(({ data }) => ascii(data, data[0] === 2 ? 8 : 10, 4));
}

/** Property numbers (from 1) that apply to one item. */
function propertiesOf(ipma: Uint8Array, item: number): number[] {
  const view = viewOf(ipma);
  const wideIds = ipma[0]! > 0;
  const wideIndexes = (ipma[3]! & 1) === 1;
  let at = 8;
  for (let left = view.getUint32(4); left > 0; left--) {
    const id = wideIds ? view.getUint32(at) : view.getUint16(at);
    at += wideIds ? 4 : 2;
    const indexes = Array.from({ length: view.getUint8(at) }, (_, i) =>
      wideIndexes ? view.getUint16(at + 1 + i * 2) & 0x7fff : view.getUint8(at + 1 + i) & 0x7f,
    );
    if (id === item) return indexes;
    at += 1 + indexes.length * (wideIndexes ? 2 : 1);
  }
  throw new RangeError("item without properties");
}

export const isAvif = (bytes: Uint8Array) =>
  ascii(bytes, 4, 4) === "ftyp" && /avi[fs]/.test(ascii(bytes, 8, Math.min(viewOf(bytes).getUint32(0), 256) - 8));

export function readAvif(bytes: Uint8Array<ArrayBuffer>): ImageFile {
  const file = boxesOf(bytes);
  if (file.some(({ name }) => name === "moov")) throw new ImageFileError(NOT_ANIMATED);
  requireOnly(file.map(({ name }) => name), FILE_BOXES);

  const meta = boxesOf(find(file, "meta").subarray(4));
  requireOnly(meta.map(({ name }) => name), META_BOXES);
  // The pixels themselves; a very small picture may sit inside the meta box.
  if (!file.some(({ name }) => name === "mdat")) find(meta, "idat");
  requireOnly(itemTypes(find(meta, "iinf")), PICTURE_ITEMS);

  const properties = boxesOf(find(meta, "iprp"));
  const shared = boxesOf(find(properties, "ipco"));
  requireOnly(shared.map(({ name }) => name), PICTURE_PROPERTIES);

  const pitm = viewOf(find(meta, "pitm"));
  const picture = pitm.getUint8(0) === 0 ? pitm.getUint16(4) : pitm.getUint32(4);
  const own = propertiesOf(find(properties, "ipma"), picture).flatMap((index) => shared[index - 1] ?? []);
  const ispe = viewOf(find(own, "ispe"));
  const stored = { width: ispe.getUint32(4), height: ispe.getUint32(8) };
  const rotation = own.find(({ name }) => name === "irot")?.data[0] ?? 0;
  // Quarter turns: an odd number swaps the sides. The turn is part of the picture, so it stays.
  const size = rotation % 2 === 1 ? { width: stored.height, height: stored.width } : stored;
  return { type: "image/avif", ...size, animated: false, turned: false, lossless: false, bytes };
}
