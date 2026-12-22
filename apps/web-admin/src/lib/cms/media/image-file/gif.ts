import { ascii, concat, slice, viewOf, type ImageFile } from "./bytes";

const EXTENSION = 0x21;
const IMAGE = 0x2c;
const TRAILER = 0x3b;
const FRAME_CONTROL = 0xf9;
const APPLICATION = 0xff;
// The application blocks that say how often an animation repeats.
const LOOP_BLOCKS = new Set(["NETSCAPE2.0", "ANIMEXTS1.0"]);

const colorTableSize = (flags: number) => (flags & 0x80 ? 3 * 2 ** ((flags & 7) + 1) : 0);

export function readGif(bytes: Uint8Array): ImageFile {
  const view = viewOf(bytes);
  /** End of a run of length-prefixed blocks, closed by an empty one. */
  const blocksEnd = (start: number) => {
    let at = start;
    for (let length = view.getUint8(at); length > 0; length = view.getUint8(at)) at += 1 + length;
    return at + 1;
  };

  let at = 13 + colorTableSize(view.getUint8(10));
  const kept = [slice(bytes, 0, at)];
  let frames = 0;
  // Plenty of GIFs stop without the trailer, and every browser shows them.
  while (at < bytes.length && bytes[at] !== TRAILER) {
    const kind = view.getUint8(at);
    if (kind === EXTENSION) {
      const label = view.getUint8(at + 1);
      const block = slice(bytes, at, blocksEnd(at + 2));
      if (label === FRAME_CONTROL || (label === APPLICATION && LOOP_BLOCKS.has(ascii(block, 3, 11)))) kept.push(block);
      at += block.length;
    } else if (kind === IMAGE) {
      const data = at + 10 + colorTableSize(view.getUint8(at + 9)) + 1;
      const frame = slice(bytes, at, blocksEnd(data));
      kept.push(frame);
      at += frame.length;
      frames += 1;
    } else throw new RangeError("unknown block");
  }
  if (frames === 0) throw new RangeError("no picture");
  kept.push(new Uint8Array([TRAILER]));
  const size = { width: view.getUint16(6, true), height: view.getUint16(8, true) };
  return { type: "image/gif", ...size, animated: frames > 1, turned: false, lossless: true, bytes: concat(kept) };
}
