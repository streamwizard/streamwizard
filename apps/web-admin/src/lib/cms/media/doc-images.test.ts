import { describe, expect, test } from "bun:test";
import type { Doc } from "@repo/cms";
import { emptyDraft, type ContentDraft } from "@/lib/cms/draft";
import { isSameDraft } from "@/lib/cms/editor/same-draft";
import { compareContent } from "@/lib/cms/revisions/compare-content";
import { draftImageIds, withCurrentFiles } from "./doc-images";

const id = (n: number) => `aaaaaaaa-0000-4000-8000-00000000000${n}`;
const image = (n: number, file: string, size = 50) => ({
  type: "image",
  attrs: { assetId: id(n), alt: "OBS", decorative: false, caption: null, src: `https://cdn.example/${file}`, width: 40, height: 30, size },
});
const inQuote = (...content: object[]) => ({ type: "doc", content: [{ type: "blockquote", content }] }) as Doc;
const draft = (file: string, size?: number): ContentDraft => ({
  ...emptyDraft(),
  coverAssetId: id(3),
  body: inQuote(image(1, file, size)),
  sections: [{ id: id(9), title: "Sound", anchor: "sound", body: inQuote(image(1, file), image(2, "other.png")) }],
});

const NEW = { src: "https://cdn.example/new.png", width: 80, height: 20 };

describe("withCurrentFiles", () => {
  test("gives every image its file of now, and leaves the rest alone", () => {
    const now = withCurrentFiles(draft("old.png"), new Map([[id(1), NEW]]));
    const attrs = { ...image(1, "old.png").attrs, ...NEW };
    expect(now.body.content[0]!.content).toEqual([{ type: "image", attrs }]);
    expect(now.sections[0]!.body.content[0]!.content).toEqual([{ type: "image", attrs }, image(2, "other.png")]);
  });

  test("finds the images of a draft once", () => {
    expect(draftImageIds(draft("old.png"))).toEqual([id(3), id(1), id(2)]);
    expect(draftImageIds(emptyDraft())).toEqual([]);
  });
});

describe("a replaced file is no edit", () => {
  const now = withCurrentFiles(draft("old.png"), new Map([[id(1), NEW]]));

  test("for a copy in the browser", () => {
    expect(isSameDraft("guide", draft("old.png"), now)).toBe(true);
    expect(isSameDraft("guide", draft("old.png", 75), now)).toBe(false);
  });

  test("in the comparison of two versions", () => {
    expect(compareContent(draft("old.png"), now).changed).toBe(false);
    expect(compareContent(draft("old.png", 75), now).changed).toBe(true);
  });
});
