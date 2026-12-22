import { afterAll, afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { imageUses } from "@/lib/cms/media/usage";
import { installDom } from "@/lib/test-dom";

// What the library says about where an image is used, and which delete that leads to.

const dom = await installDom();

const realNavigation = await import("next/navigation");
mock.module("next/navigation", () => ({ ...realNavigation, useRouter: () => ({ refresh: () => {} }) }));
const actions = await import("@/actions/cms/media");
let deleted: string[] = [];
spyOn(actions, "deleteCmsAssetAction").mockImplementation(async () => {
  deleted.push("unused");
  return { error: null };
});
spyOn(actions, "deleteCmsAssetFromVersionsAction").mockImplementation(async () => {
  deleted.push("from versions");
  return { error: null };
});
const { MediaLibrary } = await import("./media-library");

const show = (...posts: { title: string; places: string[] }[]) => showLibrary(posts);
const showLibrary = (
  posts: { title: string; places: string[] }[],
  uploadsEnabled = true,
  { alt = "A", ...list }: { alt?: string; needsAlt?: boolean; withoutAlt?: number; search?: string } = {},
) => {
  const rows = posts.map(({ title, places }) => ({
    asset_id: "a",
    used_by: title,
    type: "blog",
    title,
    status: "draft",
    deleted: false,
    places,
    sections: [],
    versions: 2,
  }));
  const item = {
    id: "a",
    url: "https://cdn.example/cms/a.png",
    fileName: "a.png",
    mimeType: "image/png",
    sizeBytes: 1,
    width: 4,
    height: 3,
    alt,
    decorative: false,
    focus: { x: 50, y: 50 },
    createdAt: "2026-12-22T10:00:00Z",
    uses: imageUses(rows).get("a") ?? [],
  };
  return dom.render(
    <MediaLibrary
      items={[item]}
      total={30}
      page={1}
      pageSize={24}
      uploadsEnabled={uploadsEnabled}
      needsAlt={false}
      withoutAlt={0}
      {...list}
    />,
  );
};

beforeEach(() => {
  deleted = [];
});
afterEach(dom.unmount);
afterAll(async () => {
  mock.restore();
  await dom.restore();
});

test("lists the posts with a link and the spot, and offers no delete", async () => {
  await show({ title: "Alerts", places: ["cover", "live"] }, { title: "Old", places: ["version"] });
  expect(() => dom.button("Delete a.png")).toThrow();
  await dom.click("Used in 1 place");
  expect([...document.querySelectorAll('[role="dialog"] a')].map((one) => one.getAttribute("href"))).toEqual([
    "/content/Alerts",
    "/content/Old/revisions",
  ]);
  expect(dom.text()).toContain("Cover, live version");
});

test("an image that only old versions have can go, after saying what that costs", async () => {
  await show({ title: "Old", places: ["version"] });
  await dom.click("Delete a.png");
  expect(dom.text()).toContain("If you delete it, restoring one of them leaves a gap.");
  await dom.click("Delete anyway");
  expect(deleted).toEqual(["from versions"]);
});

test("an unused image takes the plain delete", async () => {
  await show();
  expect(dom.text()).toContain("Unused");
  await dom.click("Delete a.png");
  await dom.click("Delete");
  expect(deleted).toEqual(["unused"]);
});

test("replacing says that it changes every post, and is off with uploads", async () => {
  await show({ title: "Alerts", places: ["cover"] });
  await dom.click("Replace a.png");
  expect(dom.text()).toContain("This changes the image in every post, including old versions. Used in 1 place.");
  expect(dom.text()).toContain("The alt text stays: “A”.");
  await dom.click("Cancel");
  await showLibrary([], false);
  expect(() => dom.button("Replace a.png")).toThrow();
});

const hrefOf = (name: string) =>
  [...document.querySelectorAll("a")].find((one) => one.textContent === name)?.getAttribute("href");

test("marks an image without alt text, and leads to all of them", async () => {
  await showLibrary([], true, { alt: "", withoutAlt: 2, search: "obs" });
  expect(document.querySelector("li")!.textContent).toContain("Needs alt text");
  expect(hrefOf("Needs alt text (2)")).toBe("/content/media?q=obs&alt=missing");
  await dom.click("Replace a.png");
  expect(dom.text()).toContain("It still needs alt text.");
});

test("stays on the images without alt text while searching and paging", async () => {
  await showLibrary([], true, { alt: "", withoutAlt: 2, search: "obs", needsAlt: true });
  expect(hrefOf("Next")).toBe("/content/media?q=obs&alt=missing&page=2");
  expect(hrefOf("Clear")).toBe("/content/media?alt=missing");
  expect(document.querySelector<HTMLInputElement>('form input[name="alt"]')!.value).toBe("missing");
  expect(hrefOf("Show all images")).toBe("/content/media?q=obs");
});

test("says nothing about alt text when every image has it", async () => {
  await showLibrary([]);
  expect(dom.text()).not.toContain("Needs alt text");
  expect(() => dom.button("Write them one by one")).toThrow();
});
