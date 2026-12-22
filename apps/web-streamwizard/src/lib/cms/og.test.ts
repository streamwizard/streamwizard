import { afterAll, expect, it, spyOn } from "bun:test";
import { deflateSync } from "node:zlib";
import * as images from "./images";
import { drawShareCard } from "./og";
import type { PublishedRow } from "./published";

// Draws real cards: whether the renderer follows a focus point is up to it.

const IMAGE = "11111111-1111-4111-8111-111111111111";

function chunk(type: string, data: Uint8Array) {
  const body = Buffer.concat([Buffer.from(type), data]);
  const out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE(Bun.hash.crc32(body), body.length + 4);
  return out;
}

/** 40 by 10 pixels: `left` up to the middle, `right` after it. */
function png(left: number, right: number): string {
  const header = Buffer.from([0, 0, 0, 40, 0, 0, 0, 10, 8, 0, 0, 0, 0]);
  const rows = Buffer.concat(Array(10).fill(Buffer.from([0, ...Array(20).fill(left), ...Array(20).fill(right)])));
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const file = [signature, chunk("IHDR", header), chunk("IDAT", deflateSync(rows)), chunk("IEND", Buffer.alloc(0))];
  return `data:image/png;base64,${Buffer.concat(file).toString("base64")}`;
}

const url = spyOn(images, "cmsImageUrl");
afterAll(() => url.mockRestore());

async function draw(image: string, focus: { focus_x?: number; focus_y?: number } = {}) {
  url.mockReturnValue(image);
  const asset = { key: "social.png", width: 40, height: 10, mime_type: "image/png", alt: "", ...focus };
  const row = { type: "blog", og_image: { asset_id: IMAGE }, assets: { [IMAGE]: asset } } as unknown as PublishedRow;
  return Buffer.from(await (await drawShareCard(row)).arrayBuffer()).toString("base64");
}

it("a share image keeps its focus point in view", async () => {
  const [black, white] = [await draw(png(0, 0)), await draw(png(255, 255))];
  const half = png(0, 255);
  expect(await draw(half, { focus_x: 0, focus_y: 50 })).toBe(black);
  expect(await draw(half, { focus_x: 100, focus_y: 50 })).toBe(white);
  const middle = await draw(half);
  expect([black, white]).not.toContain(middle);
  expect(await draw(half, { focus_x: 50, focus_y: 50 })).toBe(middle);
});
