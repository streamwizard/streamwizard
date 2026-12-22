import { expect, it } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { toCard, type PublishedCardRow } from "@/lib/cms/published";
import { FeaturedPost } from "./featured-post";

const COVER = "11111111-1111-4111-8111-111111111111";

it("keeps the focus point of its cover in view", () => {
  const row = {
    ...{ content_id: "1", type: "blog", slug: "launch", title: "Launch", author_ids: [], tag_ids: [], category_ids: [] },
    ...{ cover: { asset_id: COVER }, first_published_at: "2026-10-01T10:00:00Z" },
    assets: { [COVER]: { key: "cover.png", width: 1600, height: 900, alt: "OBS", focus_x: 0, focus_y: 30 } },
  } as unknown as PublishedCardRow;
  const card = toCard(row, { authors: {}, categories: {}, tags: {} }, (key) => `/${key}`);
  expect(renderToStaticMarkup(<FeaturedPost card={card} words={{ newest: "Latest post", open: "Read the post" }} />)).toContain("object-position:0% 30%");
});
