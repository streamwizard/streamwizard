import { describe, expect, test } from "bun:test";
import { isWebp, MAX_PHOTO_BYTES, PhotoPieces } from "./photo-pieces";

const bytes = (...values: number[]) => new Uint8Array(values);
const piece = (from: number, values: number[], { photoId = "a", userId = "me", size = 6 } = {}) => ({ userId, photoId, from, size, bytes: bytes(...values) });

describe("a photo in pieces", () => {
  test("is whole with its last piece, and stays until it is forgotten", () => {
    const pieces = new PhotoPieces();
    expect(pieces.add(piece(0, [1, 2, 3, 4]))).toEqual({ have: 4, photo: null });
    const whole = { have: 6, photo: bytes(1, 2, 3, 4, 5, 6) };
    expect(pieces.add(piece(4, [5, 6]))).toEqual(whole);
    expect(pieces.add(piece(4, [5, 6]))).toEqual(whole);
    pieces.forget("a");
    expect(pieces.add(piece(4, [5, 6]))).toEqual({ have: 0, photo: null });
  });

  test("a piece again changes nothing, and one after a gap isn't kept", () => {
    const pieces = new PhotoPieces();
    pieces.add(piece(0, [1, 2, 3]));
    expect(pieces.add(piece(0, [1, 2]))).toEqual({ have: 3, photo: null });
    expect(pieces.add(piece(4, [5, 6]))).toEqual({ have: 3, photo: null });
    expect(pieces.add(piece(2, [3, 4, 5, 6]))).toMatchObject({ have: 6 });
  });

  test("after ten minutes without a piece it starts over", () => {
    let now = 0;
    const pieces = new PhotoPieces(() => now);
    pieces.add(piece(0, [1, 2, 3]));
    now = 9 * 60_000;
    expect(pieces.add(piece(3, [4]))).toMatchObject({ have: 4 });
    now += 11 * 60_000;
    expect(pieces.add(piece(4, [5]))).toEqual({ have: 0, photo: null });
  });

  test.each([
    ["too large", piece(0, [1], { size: MAX_PHOTO_BYTES + 1 })],
    ["empty", piece(0, [], { size: 0 })],
    ["past its end", piece(5, [1, 2])],
    ["somebody else's", piece(3, [4], { userId: "neighbour" })],
    ["another size than before", piece(3, [4], { size: 7 })],
  ])("%s: refused", (_name, wrong) => {
    const pieces = new PhotoPieces();
    pieces.add(piece(0, [1, 2, 3]));
    expect(pieces.add(wrong)).toBe("invalid");
  });

  test("four at once for one user, and it doesn't stand in somebody else's way", () => {
    const pieces = new PhotoPieces();
    for (const photoId of ["a", "b", "c", "d"]) pieces.add(piece(0, [1], { photoId }));
    expect(pieces.add(piece(0, [1], { photoId: "e" }))).toBe("busy");
    expect(pieces.add(piece(0, [1], { photoId: "f", userId: "neighbour" }))).toMatchObject({ have: 1 });
  });
});

test("knows a whole WebP from anything else", () => {
  const webp = Buffer.from("RIFF\x10\0\0\0WEBPVP8 \0\0\0\0\0\0\0\0", "latin1");
  expect(isWebp(webp)).toBe(true);
  expect(isWebp(webp.subarray(0, 22))).toBe(false);
  expect(isWebp(Buffer.from("<svg onload=alert(1)></svg>"))).toBe(false);
  expect(isWebp(bytes(1, 2))).toBe(false);
});
