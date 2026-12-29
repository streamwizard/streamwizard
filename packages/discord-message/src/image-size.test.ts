import { expect, test } from "bun:test";
import { readImageSize } from "./image-size";
import { THEMES } from "./themes";

test("reads every theme's own picture: twice the size of a banner, a gif once", async () => {
  for (const { file, animated } of THEMES) {
    const bytes = new Uint8Array(await Bun.file(`${import.meta.dir}/../assets/themes/${file}`).arrayBuffer());
    expect([file, readImageSize(bytes)]).toEqual([file, animated ? { width: 545, height: 127 } : { width: 1090, height: 254 }]);
  }
});

test("reads a png, and nothing of a file that is cut short, empty or something else", () => {
  const png = new Uint8Array(24);
  png.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  expect(readImageSize(png)).toBeNull();
  png.set([0, 0, 0x4e, 0x20, 0, 0, 0, 5], 16);
  expect(readImageSize(png)).toEqual({ width: 20_000, height: 5 });
  expect(readImageSize(png.slice(0, 20))).toBeNull();
  expect(readImageSize(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 4]))).toBeNull();
  // A part of zero length, which must not go on forever.
  expect(readImageSize(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0, 0]))).toBeNull();
  expect(readImageSize(new TextEncoder().encode("<svg></svg>"))).toBeNull();
});
