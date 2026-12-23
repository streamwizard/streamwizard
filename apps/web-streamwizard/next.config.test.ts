import { expect, test } from "bun:test";
import config from "./next.config";

test("the image cache on disk has a fixed maximum size", () => {
  expect((config as { images: { maximumDiskCacheSize?: number } }).images.maximumDiskCacheSize).toBe(512 * 1024 * 1024);
});
