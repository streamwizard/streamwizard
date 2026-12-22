import { describe, expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import { CONTENT_BASE_PATHS, contentPath } from "./paths";
import { PINNED_GUIDES, pinnedPlaces } from "./pinned-guides";

const DOCS = fileURLToPath(new URL("../../../apps/docs", import.meta.url));

/** Every blog post, guide or challenge the docs link to, as "/guides/slug". */
async function docsLinks(): Promise<string[]> {
  const bases = Object.values(CONTENT_BASE_PATHS).join("|");
  const link = new RegExp(`https?://streamwizard\\.org((?:${bases})/[a-z0-9-]+)`, "g");
  const found = new Set<string>();
  for await (const path of new Bun.Glob("**/*.{mdx,md,json}").scan(DOCS)) {
    if (path.includes("node_modules")) continue;
    for (const match of (await Bun.file(`${DOCS}/${path}`).text()).matchAll(link)) found.add(match[1]!);
  }
  return [...found].sort();
}

describe("pinned guides", () => {
  test("the list has exactly the posts the docs link to", async () => {
    const pinned = PINNED_GUIDES.filter((guide) => guide.linkedFrom.includes("docs"));
    expect(await docsLinks()).toEqual(pinned.map((guide) => contentPath("guide", guide.slug)).sort());
  });

  test("a renamed guide is found by its old slug, and other posts aren't", () => {
    expect(pinnedPlaces("guide", ["srt-or-srtla", "srt-vs-srtla-vs-rtmp"])).toEqual(["the Cloud OBS page", "the docs"]);
    expect(pinnedPlaces("guide", ["set-up-obs"])).toEqual([]);
    expect(pinnedPlaces("blog", ["srt-vs-srtla-vs-rtmp"])).toEqual([]);
  });
});
