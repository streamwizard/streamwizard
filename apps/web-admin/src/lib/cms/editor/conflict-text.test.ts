import { expect, test } from "bun:test";
import { emptyDraft } from "@/lib/cms/draft";
import { choseText, clashSentences, conflictTitle, mergedFirstText, mergedText, safetyText, sideLabels } from "./conflict-text";
import type { Clash, DraftField } from "./merge-drafts";

const sam = { by: "Sam", own: false };
const me = { by: null, own: true };
const nobody = { by: null, own: false };
const field = (name: DraftField): Clash => ({ kind: "field", field: name });
const section = (title: string, how: "changed" | "removed by me" | "removed by them" = "changed"): Clash => ({ kind: "section", id: title, title, how });

test("says who saved and when, by the reader's own clock", () => {
  const now = new Date(2026, 9, 20, 15, 0).getTime();
  const today = new Date(2026, 9, 20, 14, 32).toISOString();
  expect(conflictTitle({ ...sam, savedAt: today }, now)).toBe("Sam saved this post at 14:32 while you were editing.");
  expect(conflictTitle({ ...me, savedAt: today }, now)).toBe("You saved this post in another tab at 14:32.");
  expect(conflictTitle({ ...nobody, savedAt: null }, now)).toBe("Someone else saved this post while you were editing.");
  const yesterday = new Date(2026, 9, 19, 23, 50).toISOString();
  expect(conflictTitle({ ...sam, savedAt: yesterday }, now)).toMatch(/^Sam saved this post on 19 Oct.*23:50 while/);
});

test("names what both changed, in the words of the page", () => {
  expect(clashSentences("guide", [field("body")], sam)).toEqual(["You both changed the introduction."]);
  expect(clashSentences("blog", [field("body"), field("title")], me)).toEqual(["Both tabs changed the text and the title."]);
  expect(clashSentences("guide", [section("Setup"), section(" "), { kind: "order" }], sam)).toEqual([
    "You both changed the section “Setup”, an untitled section and the order of the sections.",
  ]);
});

test("a long list stays short", () => {
  const all = [field("title"), field("slug"), field("summary"), field("excerpt"), field("body")];
  expect(clashSentences("blog", all, sam)).toEqual(["You both changed the title, the address, the summary and 2 more things."]);
});

test("says who removed a section and who wrote in it", () => {
  expect(clashSentences("guide", [section("A", "removed by me"), section("B", "removed by them")], sam)).toEqual([
    "You removed the section “A”, and Sam changed it.",
    "Sam removed the section “B”, and you changed it.",
  ]);
  expect(clashSentences("guide", [section("A", "removed by me"), section("B", "removed by them")], me)).toEqual([
    "This tab removed the section “A”, and the other tab changed it.",
    "The other tab removed the section “B”, and this tab changed it.",
  ]);
});

test("every field has a name", () => {
  const names = Object.keys(emptyDraft()).filter((name) => name !== "sections") as DraftField[];
  for (const name of names)
    expect(clashSentences("blog", [field(name)], sam)[0]).not.toContain("undefined");
});

test("only says the text is safe when it is, and that the other side is kept", () => {
  expect(safetyText(true)).toBe("Your version is safe in this browser and nothing has been overwritten.");
  expect(safetyText(false)).toContain("Keep this tab open");
  expect(mergedText(sam)).toBe("Sam also saved this post. Your changes and theirs are both in.");
  expect(mergedFirstText(nobody)).toBe("Someone else's changes were just added. Check them, then try again.");
  for (const other of [sam, me, nobody])
    for (const side of ["mine", "theirs"] as const) expect(choseText(side, other)).toMatch(/under Revisions\.$/);
  expect(sideLabels(sam)).toEqual({ mine: "Keep mine", theirs: "Use theirs" });
});
