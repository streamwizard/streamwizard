import { describe, expect, test } from "bun:test";
import { pageOutline, type Doc } from "@repo/cms";
import { deriveDraft, emptyDraft, type DraftSection } from "@/lib/cms/draft";
import { copyOfSection, insertSection, moveSection, newSection, putBack, removedSection, type RemovedSection } from "./sections";

const body = (...headings: [text: string, anchor: string | null][]): Doc => ({
  type: "doc",
  content: headings.map(([text, anchor]) => ({
    type: "heading",
    attrs: { level: 3, anchor },
    content: [{ type: "text", text }],
  })),
});
const section = (id: string, title = id, doc = body()): DraftSection => ({ id, title, anchor: id, body: doc });
const ids = (sections: DraftSection[]) => sections.map((one) => one.id).join("");
const list = (names: string) => [...names].map((name) => section(name));

test("a section goes above, below and at the end", () => {
  expect(ids(insertSection(list("ABC"), 0, section("x")))).toBe("xABC");
  expect(ids(insertSection(list("ABC"), 2, section("x")))).toBe("ABxC");
  expect(ids(insertSection(list("ABC"), 3, section("x")))).toBe("ABCx");
  expect(newSection().id).not.toBe(newSection().id);
});

test("a section moves one place, and stays put at the ends", () => {
  expect(ids(moveSection(list("ABC"), "B", -1))).toBe("BAC");
  expect(ids(moveSection(list("ABC"), "B", 1))).toBe("ACB");
  expect(ids(moveSection(list("ABC"), "A", -1))).toBe("ABC");
  expect(ids(moveSection(list("ABC"), "C", 1))).toBe("ABC");
  expect(ids(moveSection(list("ABC"), "gone", 1))).toBe("ABC");
});

describe("copyOfSection", () => {
  const original = section("install", "Install OBS", body(["Windows", "windows"], ["New", null], ["Mac", "on-a-mac"]));
  const taken = ["install", "windows", "windows-2", "on-a-mac"];

  test("has its own id and links, and the same text", () => {
    const copy = copyOfSection(original, taken);
    expect(copy.id).not.toBe(original.id);
    expect(copy).toMatchObject({ title: "Install OBS", anchor: null });
    expect(copy.body).toEqual(body(["Windows", "windows-3"], ["New", null], ["Mac", "mac"]));
  });

  test("leaves the original alone, also when the copy changes", () => {
    const before = structuredClone(original);
    const copy = copyOfSection(original, taken);
    copy.body.content[0]!.content![0]!.text = "Changed";
    expect(original).toEqual(before);
  });

  test("above or below the original, the original's headings keep their links", () => {
    const copy = copyOfSection(original, taken);
    for (const sections of [
      [original, copy],
      [copy, original],
    ]) {
      const { headingAnchors } = pageOutline(body(), sections).sections[sections.indexOf(original)]!;
      expect([headingAnchors[0], headingAnchors[2]]).toEqual(["windows", "on-a-mac"]);
    }
  });
});

describe("putting a deleted section back", () => {
  /** Deletes these one by one, then puts them back in the second order. */
  const undo = (names: string, deleted: string, order: string) => {
    let sections = list(names);
    const gone = new Map<string, RemovedSection>();
    for (const id of deleted) {
      const index = sections.findIndex((one) => one.id === id);
      gone.set(id, removedSection(sections, index, [...gone.values()]));
      sections = sections.filter((one) => one.id !== id);
    }
    for (const id of order) sections = putBack(sections, gone.get(id)!);
    return ids(sections);
  };

  test("lands where it was, in whatever order several come back", () => {
    for (const id of "ABCD") expect(undo("ABCD", id, id)).toBe("ABCD");
    for (const deleted of ["BC", "CB", "AB", "DC", "ABC", "CAB", "ABCD"])
      for (const order of [deleted, [...deleted].reverse().join("")]) expect(undo("ABCD", deleted, order)).toBe("ABCD");
    expect(undo("ABCD", "BC", "C")).toBe("ACD");
  });

  test("next to what it followed when others were added or moved", () => {
    const removed = removedSection(list("ABC"), 1, []);
    expect(ids(putBack(list("AxC"), removed))).toBe("ABxC");
    expect(ids(putBack(list("CxA"), removed))).toBe("CxAB");
    expect(ids(putBack([], removed))).toBe("B");
  });

  test("doing it twice doesn't add it twice", () => {
    const removed = removedSection(list("ABC"), 1, []);
    expect(ids(putBack(putBack(list("AC"), removed), removed))).toBe("ABC");
  });

  test("a save in between changes neither its id nor its links", () => {
    const sections = [section("install", "Setup"), section("old-link", "Setup", body(["Detail", "detail"]))];
    const store = (value: DraftSection[]) => deriveDraft("guide", { ...emptyDraft(), sections: value }).sections;
    const before = store(sections);
    const removed = removedSection(sections, 1, []);
    expect(store(sections.slice(0, 1))).toHaveLength(1);
    expect(store(putBack(sections.slice(0, 1), removed))).toEqual(before);
  });
});
