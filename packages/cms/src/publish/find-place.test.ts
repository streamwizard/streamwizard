import { describe, expect, test } from "bun:test";
import type { PostPlace } from "@repo/schemas/cms-preview-messages";
import type { DocNode } from "../doc";
import { findPlace } from "./find-place";
import { placesIn } from "./post-place";

const paragraph = (text: string): DocNode => ({ type: "paragraph", content: text ? [{ type: "text", text }] : [] });
const heading = (text: string): DocNode => ({ ...paragraph(text), type: "heading", attrs: { level: 2 } });
const list = (...items: string[]): DocNode => ({
  type: "bulletList",
  content: items.map((item) => ({ type: "listItem", content: [paragraph(item)] })),
});
const image = (assetId: string): DocNode => ({ type: "image", attrs: { assetId } });
const rule: DocNode = { type: "horizontalRule" };
const settings: DocNode = { type: "challengeSettings", attrs: { settings: [] } };
const places = (...content: DocNode[]) => placesIn({ type: "doc", content });

const OPEN = "Open OBS and add a browser source to your scene.";
const PASTE = "Paste the link from your dashboard.";

/** Where a block of the old text is in the new one: its path, or null. */
function find(before: DocNode[], path: number[], after: DocNode[]) {
  const wanted = places(...before).find((place) => place.kind === "block" && place.path.join() === path.join());
  if (!wanted) throw new Error(`nothing at ${path.join()}`);
  const list = places(...after);
  const found = list[findPlace(list, wanted)];
  return found?.kind === "block" ? found.path : null;
}

describe("the places in a text", () => {
  test("are the blocks without blocks in them, with what they start with", () => {
    const long = paragraph(`${"word ".repeat(30)}end`);
    const broken: DocNode = { type: "paragraph", content: [{ type: "text", text: "One" }, { type: "hardBreak" }, { type: "text", text: "two" }] };
    const embed: DocNode = { type: "embed", attrs: { provider: "youtube", id: "abc" } };
    const found = placesIn({ type: "doc", content: [broken, list("Item"), image("a-1"), embed, rule, settings, long] }, 2);
    expect(found.map((place) => place.kind === "block" && [place.section, place.path, place.start.slice(0, 20)])).toEqual([
      [2, [0], "One two"],
      [2, [1, 0, 0], "Item"],
      [2, [2], "a-1"],
      [2, [3], "youtube abc"],
      [2, [4], ""],
      [2, [5], "challengeSettings"],
      [2, [6], "word word word word "],
    ]);
    expect(found.at(-1)).toHaveProperty("start.length", 80);
  });
});

describe("finding a block again", () => {
  test("that is where it was", () => {
    expect(find([paragraph(OPEN), list("One", "Two")], [1, 1, 0], [paragraph(OPEN), list("One", "Two")])).toEqual([1, 1, 0]);
  });

  test("that moved, because something was added or removed above it", () => {
    expect(find([paragraph(OPEN), paragraph(PASTE)], [1], [paragraph("New"), paragraph(OPEN), paragraph(PASTE)])).toEqual([2]);
    expect(find([paragraph(OPEN), paragraph(PASTE)], [1], [paragraph(PASTE)])).toEqual([0]);
    expect(find([paragraph(OPEN), image("a"), image("b")], [2], [image("b"), paragraph(OPEN)])).toEqual([0]);
    expect(find([settings], [0], [paragraph(OPEN), settings])).toEqual([1]);
  });

  test("that became a heading, or an item of a list", () => {
    expect(find([paragraph(OPEN)], [0], [heading(OPEN)])).toEqual([0]);
    expect(find([paragraph(OPEN), paragraph(PASTE)], [1], [paragraph(OPEN), list("First", PASTE)])).toEqual([1, 1, 0]);
  });

  test("that was edited where it is", () => {
    expect(find([paragraph(OPEN)], [0], [paragraph("Open OBS, and add a new browser source to your scene.")])).toEqual([0]);
    // After the start nothing counts.
    const long = "word ".repeat(20);
    expect(find([paragraph(`${long} one`)], [0], [paragraph(`${long} something else`)])).toEqual([0]);
  });

  test("goes by the block that moved, not by a similar one that took its place", () => {
    const [start, stop] = ["Click the start button in the bottom bar.", "Click the stop button in the bottom bar."];
    expect(find([paragraph(start)], [0], [paragraph(stop), paragraph(start)])).toEqual([1]);
  });
});

describe("a block that can't be found", () => {
  test("was removed", () => {
    expect(find([paragraph(OPEN), paragraph(PASTE)], [1], [paragraph(OPEN)])).toBeNull();
    expect(find([paragraph(OPEN), paragraph(PASTE)], [0], [paragraph(PASTE)])).toBeNull();
    expect(find([image("a")], [0], [image("b")])).toBeNull();
    expect(find([paragraph(""), paragraph(PASTE)], [0], [paragraph(PASTE), paragraph("")])).toBeNull();
    expect(find([paragraph(OPEN), rule], [1], [rule, paragraph(OPEN)])).toBeNull();
  });

  test("changed too much", () => {
    expect(find([paragraph(OPEN)], [0], [paragraph("Close OBS and restart your computer.")])).toBeNull();
    expect(find([paragraph(OPEN)], [0], [heading("Open OBS and add a browser source")])).toBeNull();
  });

  test("moved, and there are two like it", () => {
    expect(find([paragraph(OPEN), paragraph("Save it.")], [1], [paragraph("Save it."), paragraph(OPEN), paragraph("Save it.")])).toBeNull();
  });
});

describe("in a guide", () => {
  const step = (section: number, title: string, text: string): PostPlace[] => [
    { kind: "section", section, start: title },
    ...placesIn({ type: "doc", content: [paragraph(text)] }, section),
  ];
  const before = [...step(0, "Install OBS", OPEN), ...step(1, "Go live", PASTE)];
  const swapped = [...step(0, "Go live", PASTE), ...step(1, "Install OBS", OPEN)];

  test("a section's title and text are found after the sections changed places", () => {
    expect(before.map((place) => findPlace(swapped, place))).toEqual([2, 3, 0, 1]);
  });

  test("a section that is gone is not taken for the one in its place", () => {
    expect(before.map((place) => findPlace(step(0, "Go live", PASTE), place))).toEqual([-1, -1, 0, 1]);
  });

  test("a title is no paragraph with the same words, and a field is only itself", () => {
    const text = placesIn({ type: "doc", content: [paragraph("Go live")] });
    expect(findPlace(text, { kind: "section", section: 1, start: "Go live" })).toBe(-1);
    expect(findPlace([{ kind: "field", field: "summary" }, ...text], { kind: "field", field: "title" })).toBe(-1);
    expect(findPlace([...text, { kind: "field", field: "title" }], { kind: "field", field: "title" })).toBe(1);
  });
});
