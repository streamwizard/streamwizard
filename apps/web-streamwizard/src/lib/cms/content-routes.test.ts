import { expect, it } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { CONTENT_BASE_PATHS } from "@repo/cms";

// The sitemap, "View on site" and every card link to these addresses. A type
// without its routes would send people to a 404.
const APP = join(import.meta.dir, "../../app/(public)");
const FILES = ["page.tsx", "opengraph-image.tsx", "twitter-image.tsx"];

it.each(Object.entries(CONTENT_BASE_PATHS))("the site has the index and post pages of a %s", (_, path) => {
  const missing = [path, `${path}/[slug]`].flatMap((route) => FILES.map((file) => `${route}/${file}`));
  expect(missing.filter((file) => !existsSync(join(APP, file)))).toEqual([]);
});
