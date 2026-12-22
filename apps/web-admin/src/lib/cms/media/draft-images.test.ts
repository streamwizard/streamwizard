import { afterAll, beforeAll, beforeEach, expect, mock, spyOn, test } from "bun:test";
import type { Doc } from "@repo/cms";
import { emptyDraft } from "@/lib/cms/draft";

// Opening a post shows every image with the file it has now.

const assets = await import("@repo/supabase/queries/cms/assets");
const storage = await import("@/lib/cms/media/storage");
const { loadDraftImages } = await import("./draft-images");

let works = true;
const reads: number[] = [];
beforeAll(() => {
  spyOn(storage, "cmsAssetUrl").mockImplementation((key) => `https://cdn.example/${key}`);
  spyOn(assets, "selectCmsAssetsByIds").mockImplementation((async (_: unknown, ids: string[]) => {
    reads.push(ids.length);
    if (!works) return { data: null, error: { message: "down" } };
    const row = (id: string) => ({ id, key: `${id}/new.png`, mime_type: "image/png", width: 8, height: 2, alt: "Now", is_decorative: false, focus_x: 20, focus_y: 80 });
    return { data: ids.map(row), error: null };
  }) as never);
});
afterAll(() => {
  mock.restore();
});

const node = (id: string) => ({ type: "image", attrs: { assetId: id, alt: "Then", src: "https://cdn.example/old.png", width: 4, height: 3 } });
const draft = {
  ...emptyDraft(),
  coverAssetId: "cover",
  body: { type: "doc", content: Array.from({ length: 120 }, (_, index) => node(`image-${index}`)) } as Doc,
};

beforeEach(() => {
  works = true;
  reads.length = 0;
});

test("reads them in parts, and keeps the alt text of the post", async () => {
  const loaded = await loadDraftImages(draft);
  expect(reads).toEqual([100, 21]);
  expect(loaded.images.cover).toEqual({ url: "https://cdn.example/cover/new.png", alt: "Now", decorative: false, mimeType: "image/png", focus: { x: 20, y: 80 } });
  expect(loaded.draft.body.content.at(-1)!.attrs).toEqual({
    assetId: "image-119",
    alt: "Then",
    src: "https://cdn.example/image-119/new.png",
    width: 8,
    height: 2,
  });
});

test("the post still opens when they can't be read", async () => {
  works = false;
  expect(await loadDraftImages(draft)).toEqual({ draft, images: {} });
});
