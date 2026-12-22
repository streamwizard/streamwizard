import { ascii, asksToTurn, concat, slice, viewOf, type ImageFile } from "./bytes";

// Pixels, colour and pixel density, and the animation chunks of an animated PNG.
const PICTURE_CHUNKS = new Set(
  "IHDR PLTE IDAT IEND tRNS cHRM gAMA iCCP sBIT sRGB cICP mDCV cLLI bKGD hIST pHYs acTL fcTL fdAT".split(" "),
);

export function readPng(bytes: Uint8Array): ImageFile {
  const view = viewOf(bytes);
  if (ascii(bytes, 12, 4) !== "IHDR") throw new RangeError("no header");
  const kept = [bytes.subarray(0, 8)];
  let animated = false;
  let turned = false;
  let name = "";
  for (let at = 8; name !== "IEND"; ) {
    const end = at + 12 + view.getUint32(at);
    const chunk = slice(bytes, at, end);
    name = ascii(chunk, 4, 4);
    if (name === "acTL") animated = true;
    if (name === "eXIf") turned ||= asksToTurn(chunk.subarray(8, -4));
    if (PICTURE_CHUNKS.has(name)) kept.push(chunk);
    at = end;
  }
  const size = { width: view.getUint32(16), height: view.getUint32(20) };
  return { type: "image/png", ...size, animated, turned, lossless: true, bytes: concat(kept) };
}
