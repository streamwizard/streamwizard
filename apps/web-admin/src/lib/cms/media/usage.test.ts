import { describe, expect, test } from "bun:test";
import { imageUses, usageLabel, usageState } from "./usage";

const row = (over: Partial<Parameters<typeof imageUses>[0][number]>) => ({
  asset_id: "image",
  used_by: "post",
  type: "guide",
  title: "Set up OBS",
  status: "published",
  deleted: false,
  places: ["text"],
  sections: [],
  versions: 0,
  ...over,
});
const uses = (...rows: Partial<Parameters<typeof imageUses>[0][number]>[]) => imageUses(rows.map(row)).get("image") ?? [];

describe("imageUses", () => {
  test("names every place, in one order", () => {
    const [use] = uses({
      places: ["version", "live", "section", "text", "share_image", "cover"],
      sections: ["Sound", " "],
      versions: 3,
    });
    expect(use).toEqual({
      id: "post",
      title: "Set up OBS",
      href: "/content/post",
      what: "Guide, published",
      where: "Cover, share image, text, section “Sound”, “Untitled section”, live version, 3 old versions",
      onlyVersions: false,
      shared: true,
    });
  });

  test("an image that is only in a planned update is in use", () => {
    expect(uses({ places: ["planned"] })).toMatchObject([{ href: "/content/post", where: "Planned update", onlyVersions: false }]);
    expect(usageState(uses({ places: ["planned", "version"], versions: 1 }))).toBe("used");
  });

  test("links to where the image can be changed", () => {
    expect(uses({ type: "author", title: "Alex", status: "", places: ["avatar"] })).toMatchObject([
      { href: "/content/authors/post", what: "Author", where: "Avatar" },
    ]);
    expect(uses({ type: "author", deleted: true, places: ["avatar"] })[0]!.what).toBe("Author, deleted");
    expect(uses({ status: "draft", deleted: true, title: "" })).toMatchObject([
      { href: "/content?trash=1&q=post", what: "Guide, in the trash", title: "Untitled guide" },
    ]);
    expect(uses({ places: ["version"], versions: 1 })).toMatchObject([
      { href: "/content/post/revisions", where: "1 old version", onlyVersions: true },
    ]);
  });

  test("keeps images apart, and puts old versions last", () => {
    const map = imageUses([
      row({ used_by: "a", title: "A", places: ["version"], versions: 2 }),
      row({ used_by: "z", title: "Z" }),
      row({ asset_id: "other", used_by: "a" }),
    ]);
    expect(map.get("image")!.map((use) => use.id)).toEqual(["z", "a"]);
    expect(map.get("other")).toHaveLength(1);
    expect(map.get("nobody")).toBeUndefined();
  });
});

describe("usageLabel", () => {
  const version = { used_by: "old", places: ["version"], versions: 1 };
  test("counts the places that have it now", () => {
    expect(usageLabel(uses({ used_by: "a" }, { used_by: "b" }, version))).toBe("Used in 2 places");
    expect(usageLabel(uses({}))).toBe("Used in 1 place");
  });
  test("only calls an image unused when no old version has it either", () => {
    expect([usageState([]), usageLabel([])]).toEqual(["unused", "Unused"]);
    expect([usageState(uses(version)), usageLabel(uses(version))]).toEqual(["versions", "Only in old versions"]);
    expect(usageState(uses(version, {}))).toBe("used");
    // A post in the trash can come back.
    expect(usageState(uses({ deleted: true }))).toBe("used");
  });
});
