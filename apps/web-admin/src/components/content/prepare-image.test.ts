import { describe, expect, it, mock } from "bun:test";
import { avif, gif, gifFrame, jpeg, jpegSegment, orientation, png, pngChunk } from "@/lib/cms/media/image-file/__fixtures__/images";
import { MAX_IMAGE_WIDTH, prepareImage } from "./prepare-image";

// The canvas itself needs a browser; here a function stands in for it.

const NOTE = pngChunk("tEXt", "x".repeat(200));
const fileOf = (bytes: Uint8Array<ArrayBuffer>, type: string) => new Blob([bytes], { type });
const drawing = (result: Uint8Array<ArrayBuffer>) => mock(async () => result);
const jpegOf = (scanLength: number, extra: Uint8Array[] = [], width = 40) =>
  jpeg({ width, extra, scan: Array.from({ length: scanLength }, () => 1) });

describe("prepareImage", () => {
  it("uses the redrawn image when it is smaller", async () => {
    const image = await prepareImage(fileOf(jpegOf(500), "image/jpeg"), drawing(jpegOf(100)));
    expect(image.bytes).toEqual(jpegOf(100));
  });

  it("doesn't make a small screenshot bigger", async () => {
    const image = await prepareImage(
      fileOf(png({ extra: [NOTE] }), "image/png"),
      drawing(png({ extra: [pngChunk("gAMA", new Uint8Array(100))] })),
    );
    expect(image.bytes).toEqual(png());
  });

  it("always uses the redrawn image when the original is turned or too wide", async () => {
    const turned = jpegOf(10, [jpegSegment(0xe1, "Exif\0\0", orientation(6))]);
    const wide = jpegOf(10, [], MAX_IMAGE_WIDTH + 1);
    for (const original of [turned, wide]) {
      const image = await prepareImage(fileOf(original, "image/jpeg"), drawing(jpegOf(500)));
      expect(image.bytes).toEqual(jpegOf(500));
    }
  });

  it("keeps only the picture of what the browser encodes", async () => {
    const encoded = jpegOf(10, [jpegSegment(0xe1, "Exif\0\0", orientation(1))]);
    const image = await prepareImage(fileOf(jpegOf(500), "image/jpeg"), drawing(encoded));
    expect(image.bytes).toEqual(jpegOf(10));
  });

  it("reports the type of what the browser encoded", async () => {
    const image = await prepareImage(fileOf(jpegOf(5000), "image/jpeg"), drawing(png()));
    expect(image).toMatchObject({ type: "image/png", width: 4, height: 3 });
  });

  it("doesn't draw animated images and AVIF", async () => {
    const redraw = drawing(png());
    const animatedPng = png({ extra: [pngChunk("acTL", new Uint8Array(8))] });
    for (const [bytes, type] of [
      [gif(gifFrame, gifFrame), "image/gif"],
      [animatedPng, "image/png"],
      [avif(), "image/avif"],
    ] as const) {
      expect((await prepareImage(fileOf(bytes, type), redraw)).bytes).toEqual(bytes);
    }
    expect(redraw).not.toHaveBeenCalled();
  });

  it("fails when the image can't be drawn, instead of using the original", async () => {
    const failing = async () => {
      throw new Error("no canvas");
    };
    expect(prepareImage(fileOf(png(), "image/png"), failing)).rejects.toThrow("Couldn't read that image");
  });

  it("refuses other types and very large images", async () => {
    expect(prepareImage(fileOf(png(), "image/svg+xml"), drawing(png()))).rejects.toThrow("SVG isn't allowed");
    expect(prepareImage(fileOf(jpegOf(5, [], 12_001), "image/jpeg"), drawing(png()))).rejects.toThrow("12000 pixels");
  });
});
