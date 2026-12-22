import { describe, expect, it } from "bun:test";
import { WRONG_TYPE } from "@/lib/cms/media/media";
import {
  avif,
  box,
  bytes,
  gif,
  gifExtension,
  gifFrame,
  jpeg,
  jpegSegment,
  orientation,
  png,
  pngChunk,
  vp8,
  vp8l,
  vp8x,
  webp,
  webpChunk,
} from "./__fixtures__/images";
import { UNREADABLE } from "./bytes";
import { readImageFile } from "./read";

const NOTE = "a note";
const exif = (value: number) => jpegSegment(0xe1, "Exif\0\0", orientation(value));
const profile = jpegSegment(0xe2, "ICC_PROFILE\0", [1, 1, 9]);
const adobe = jpegSegment(0xee, "Adobe", new Uint8Array(7));
const loop = gifExtension(0xff, "NETSCAPE2.0", "\x01\0\0");
const control = gifExtension(0xf9, "\0\0\0\0");
const frame = (...chunks: Uint8Array[]) => webpChunk("ANMF", new Uint8Array(16), ...chunks);
const anim = webpChunk("ANIM", new Uint8Array(6));
const actl = pngChunk("acTL", new Uint8Array(8));

describe("readImageFile", () => {
  it.each([
    ["JPEG", jpeg({ width: 40, height: 30 }), { type: "image/jpeg", width: 40, height: 30, animated: false }],
    ["PNG", png({ width: 4, height: 3 }), { type: "image/png", width: 4, height: 3, animated: false }],
    ["animated PNG", png({ extra: [actl] }), { type: "image/png", width: 4, height: 3, animated: true }],
    ["lossy WebP", webp(vp8(300, 200)), { type: "image/webp", width: 300, height: 200, lossless: false }],
    ["lossless WebP", webp(vp8l(300, 200)), { type: "image/webp", width: 300, height: 200, lossless: true }],
    ["WebP with a profile", webp(vp8x(0x20, 70_000, 9), webpChunk("ICCP", [1]), vp8(1, 1)), { width: 70_000, height: 9 }],
    ["animated WebP", webp(vp8x(2, 8, 9), anim, frame(vp8(8, 9))), { width: 8, height: 9, animated: true }],
    ["GIF", gif(gifFrame), { type: "image/gif", width: 6, height: 5, animated: false }],
    ["animated GIF", gif(loop, control, gifFrame, control, gifFrame), { type: "image/gif", animated: true }],
    ["AVIF", avif(), { type: "image/avif", width: 64, height: 48 }],
    ["AVIF on its side", avif({ quarterTurns: 1 }), { type: "image/avif", width: 48, height: 64 }],
    ["tiled AVIF", avif({ items: ["grid", "av01", "av01"] }), { type: "image/avif", width: 64, height: 48 }],
  ] as const)("reads the type and size of a %s and keeps its bytes", (_, file, expected) => {
    const image = readImageFile(file);
    expect(image).toMatchObject({ ...expected, turned: false });
    expect(image.bytes).toEqual(file);
  });

  it.each([
    ["JPEG", jpeg({ extra: [exif(1), jpegSegment(0xe1, NOTE), jpegSegment(0xed, NOTE), jpegSegment(0xfe, NOTE)] }), jpeg()],
    ["JPEG with another image after it", bytes(jpeg(), jpeg()), jpeg()],
    ["JPEG with a preview in it", jpeg({ extra: [jpegSegment(0xe0, "JFXX\0", NOTE), jpegSegment(0xe2, "MPF\0", NOTE)] }), jpeg()],
    ["JPEG with colour details", jpeg({ extra: [exif(1), profile, adobe] }), jpeg({ extra: [profile, adobe] })],
    ["PNG", png({ extra: [pngChunk("tEXt", NOTE), pngChunk("eXIf", orientation(1)), pngChunk("tIME", NOTE)] }), png()],
    ["PNG with something after it", bytes(png(), NOTE), png()],
    ["animated PNG", png({ extra: [actl, pngChunk("iTXt", NOTE)] }), png({ extra: [actl] })],
    [
      "WebP",
      webp(vp8x(0x2c, 8, 9), webpChunk("ICCP", [1]), vp8(8, 9), webpChunk("EXIF", orientation(1)), webpChunk("XMP ", NOTE)),
      webp(vp8x(0x20, 8, 9), webpChunk("ICCP", [1]), vp8(8, 9)),
    ],
    [
      "animated WebP",
      webp(vp8x(0x0a, 8, 9), anim, frame(vp8(8, 9), webpChunk("NOTE", NOTE)), webpChunk("EXIF", orientation(1))),
      webp(vp8x(0x02, 8, 9), anim, frame(vp8(8, 9))),
    ],
    ["GIF", gif(loop, gifExtension(0xfe, NOTE), gifExtension(0xff, "XMP DataXMP", NOTE), control, gifFrame), gif(loop, control, gifFrame)],
  ] as const)("keeps only the picture of a %s", (_, file, picture) => {
    const image = readImageFile(file);
    expect(image.bytes).toEqual(picture);
    expect(readImageFile(image.bytes).bytes).toEqual(picture);
  });

  it("accepts a GIF without its closing byte", () => {
    expect(readImageFile(gif(gifFrame).slice(0, -1)).bytes).toEqual(gif(gifFrame));
  });

  it("says when the picture is shown turned", () => {
    for (const value of [2, 3, 6, 8]) {
      expect(readImageFile(jpeg({ extra: [exif(value)] })).turned).toBe(true);
      expect(readImageFile(png({ extra: [pngChunk("eXIf", orientation(value, "II"))] })).turned).toBe(true);
      expect(readImageFile(webp(vp8x(8, 8, 9), vp8(8, 9), webpChunk("EXIF", orientation(value)))).turned).toBe(true);
    }
    expect(readImageFile(jpeg({ extra: [exif(1)] })).turned).toBe(false);
    // Can't tell: treated as turned, so the browser draws it again.
    expect(readImageFile(jpeg({ extra: [jpegSegment(0xe1, "Exif\0\0", NOTE)] })).turned).toBe(true);
  });

  it.each([
    ["an extra item", avif({ items: ["av01", "Exif"] })],
    ["another extra item", avif({ items: ["av01", "mime"] })],
    ["an extra property", avif({ properties: [box("udes", NOTE)] })],
    ["an extra box", avif({ after: [box("uuid", NOTE)] })],
  ])("refuses an AVIF with %s", (_, file) => {
    expect(() => readImageFile(file)).toThrow("holds more than the picture itself");
  });

  it("refuses an animated AVIF", () => {
    expect(() => readImageFile(avif({ brand: "avis", after: [box("moov", NOTE)] }))).toThrow("Animated AVIF");
  });

  it("refuses anything that isn't one of the image types", () => {
    for (const file of [bytes(""), bytes("<svg/>"), bytes("%PDF-1.7"), box("ftyp", "heic", [0, 0, 0, 0], "mif1")]) {
      expect(() => readImageFile(file)).toThrow(WRONG_TYPE);
    }
  });

  it("refuses a file that is cut short, wherever it is cut", () => {
    for (const file of [jpeg(), png(), webp(vp8(8, 9)), avif()]) {
      for (let length = 12; length < file.length; length++) {
        expect(() => readImageFile(file.slice(0, length))).toThrow(UNREADABLE);
      }
    }
    expect(() => readImageFile(gif())).toThrow(UNREADABLE);
  });
});
