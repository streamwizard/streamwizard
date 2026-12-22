import { expect, it } from "bun:test";
import { categoryDescription, findCategory } from "./category-page";
import { collectionPageSchema } from "./collection-schema";
import type { ContentCard } from "./published";

it("finds a category by its address", () => {
  const categories = { a: { slug: "obs", name: "OBS" }, b: { slug: "overlays", name: "Overlays", description: "Text." } };
  const taxonomy = { authors: {}, tags: {}, categories };
  expect(findCategory(taxonomy, "overlays")).toEqual({ id: "b", ...categories.b });
  expect(findCategory(taxonomy, "gone")).toBeNull();
});

it("describes a category by its own text, or by its name without one", () => {
  expect(categoryDescription({ slug: "obs", name: "OBS", description: " Scenes. " })).toBe("Scenes.");
  expect(categoryDescription({ slug: "obs", name: "OBS", description: null })).toBe(
    "Posts and guides about OBS from StreamWizard.",
  );
});

it("lists the posts on the page in the structured data", () => {
  const cards = [
    { path: "/blog/a", title: "A" },
    { path: "/guides/b", title: "B" },
  ] as ContentCard[];
  const page = { name: "OBS", path: "/categories/obs?page=2", description: "Scenes.", cards };
  const url = (path: string) => `https://streamwizard.org${path}`;
  expect(collectionPageSchema(page, url)).toMatchObject({
    "@type": "CollectionPage",
    url: "https://streamwizard.org/categories/obs?page=2",
    description: "Scenes.",
    mainEntity: {
      itemListElement: [
        { position: 1, url: "https://streamwizard.org/blog/a", name: "A" },
        { position: 2, url: "https://streamwizard.org/guides/b", name: "B" },
      ],
    },
  });
});
