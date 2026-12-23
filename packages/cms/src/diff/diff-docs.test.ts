import { describe, expect, it } from "bun:test";
import type { Doc, DocNode } from "../doc";
import { cell, heading, image, list, paragraph as p, table, text } from "../__fixtures__/every-block";
import { blockPaths, blockText, listBlocks, type Block } from "./blocks";
import { blockDetails, blockName, changeNotes } from "./describe";
import { diffDocs, type BlockChange } from "./diff-docs";
import { diffPlainText, type TextPart, type TextRun } from "./text";

const doc = (...content: DocNode[]): Doc => ({ type: "doc", content });
const link = (href: string, postId?: string) => ({ type: "link", attrs: postId ? { href, postId } : { href } });

const words = (runs: TextRun[]) => runs.map((run) => run.text).join("");
/** "Set it to [-6000-]{+8000+}", with "~" around text that only got other formatting. */
const written = (parts: TextPart[]) =>
  parts
    .map(({ kind, text: value }) =>
      kind === "removed" ? `[-${value}-]` : kind === "added" ? `{+${value}+}` : kind === "format" ? `~${value}~` : value,
    )
    .join("");
const deepText = (block: Block): string => [words(block.runs), ...block.children.map(deepText)].filter(Boolean).join(" ");

/** The comparison as lines of text, without what stayed the same. */
function lines(changes: BlockChange[]): string[] {
  return changes.flatMap((change) => {
    if (change.kind === "same") return [];
    if (change.kind === "added") return [`+ ${blockName(change.after)}: ${deepText(change.after)}`];
    if (change.kind === "removed") return [`- ${blockName(change.before)}: ${deepText(change.before)}`];
    const notes = changeNotes(change).map(({ text: note, from, to }) => (from === undefined ? note : `${note}: ${from || "none"} → ${to || "none"}`));
    const own = [`~ ${blockName(change.after)}: ${written(change.parts)}`.trim(), ...notes].join(" | ");
    return change.children.length > 0 ? [own, ...lines(change.children).map((line) => `  ${line}`)] : [own];
  });
}
const compare = (before: DocNode[], after: DocNode[]) => lines(diffDocs(doc(...before), doc(...after)).changes);

describe("text", () => {
  it("marks only the words that changed, and leaves the word before an added one alone", () => {
    expect(compare([p("Set it to 6000 please.")], [p("Set it to 8000 please, now.")])).toEqual([
      "~ Paragraph: Set it to [-6000-]{+8000+} please{+, now+}.",
    ]);
    expect(written(diffPlainText("a b", "a b c"))).toBe("a b{+ c+}");
    expect(written(diffPlainText("the old text here", "the new words here"))).toBe("the [-old text-]{+new words+} here");
    expect(written(diffPlainText("Go 👨‍👩‍👧", "Go 👨‍👩‍👦"))).toBe("Go [-👨‍👩‍👧-]{+👨‍👩‍👦+}");
  });

  it("compares formatting apart from the words", () => {
    expect(
      compare(
        [p("Open the ", text("settings", link("/a")), " now")],
        [p("Open the ", text("settings", link("/b")), " ", text("now", { type: "bold" }))],
      ),
    ).toEqual(["~ Paragraph: Open the ~settings~ ~now~ | Link changed: /a → /b | Bold added"]);
    expect(compare([p(text("OBS", link("/a")))], [p("OBS")])).toEqual(["~ Paragraph: ~OBS~ | Link removed, it went to /a"]);
    // The id a save fills in is no change. Another post at the same address is.
    const [ONE, TWO] = ["aaaaaaaa-0000-4000-8000-000000000001", "aaaaaaaa-0000-4000-8000-000000000002"];
    const linked = (postId?: string) => [p(text("OBS", link("/a", postId)))];
    expect(compare(linked(), linked(ONE))).toEqual(compare(linked(), linked()));
    expect(compare(linked(ONE), linked(TWO))).toEqual(["~ Paragraph: ~OBS~ | Link goes to another post now, at the same address: /a"]);
  });

  it("keeps the formatting of a word that was replaced", () => {
    const diff = diffDocs(doc(p("Go live")), doc(p("Go ", text("online", { type: "bold" }))));
    expect(diff.changes[0]).toMatchObject({
      parts: [{ kind: "same" }, { kind: "removed", marks: [] }, { kind: "added", marks: [{ type: "bold" }] }],
    });
  });

  it("isn't fooled by how the text is cut into nodes", () => {
    const bold = { type: "bold" };
    const diff = diffDocs(doc(p("One ", "two ", text("three", bold), text(" four", bold))), doc(p("One two ", text("three four", bold))));
    expect(diff).toMatchObject({ changed: false, unexplained: false });
  });

  it("shows an indentation change in code, line by line", () => {
    const code = (value: string): DocNode => ({ type: "codeBlock", attrs: { language: "json" }, content: [text(value)] });
    expect(compare([code('{\n  "a": 1,\n  "b": 2\n}')], [code('{\n    "a": 1,\n  "b": 2\n}')])).toEqual([
      '~ Code block: {\n[-  -]{+    +}"a": 1,\n  "b": 2\n}',
    ]);
  });
});

describe("blocks", () => {
  it("pairs an edited paragraph with itself when a new one comes in above it", () => {
    expect(
      compare(
        [p("OBS records your stream."), p("Set the bitrate to 6000.")],
        [p("Read this first."), p("OBS records your whole stream."), p("Set the bitrate to 6000.")],
      ),
    ).toEqual(["+ Paragraph: Read this first.", "~ Paragraph: OBS records your {+whole +}stream."]);
  });

  it("shows a move once, also when the text changed on the way", () => {
    const rest = [heading(2, "One"), p("The first part."), p("The second part.")];
    expect(compare([...rest, p("Test it offline before you go live")], [p("Test it before you go live"), ...rest])).toEqual([
      "~ Paragraph: Test it [-offline -]before you go live | Moved up 3 places",
    ]);
  });

  it("names a block that became another kind", () => {
    expect(compare([heading(2, "Setup")], [heading(3, "Set up")])).toEqual(["~ Heading 3: [-Setup-]{+Set up+} | Heading 2 is now heading 3"]);
    expect(compare([p("Go live")], [list("bulletList", "Go live")])).toEqual(["~ List item: Go live | Paragraph is now a list item"]);
    expect(compare([p("Go live")], [{ type: "callout", attrs: { variant: "tip" }, content: [heading(2, "Go live")] }])).toEqual([
      "~ Heading 2: Go live | Paragraph is now heading 2 | Place: On its own → In a callout",
    ]);
  });

  it("shows an empty line that came or went", () => {
    expect(compare([p("a"), p("b")], [p("a"), p(), p("b")])).toEqual(["+ Paragraph: "]);
  });

  it("matches an image to the one that took its place", () => {
    expect(compare([p("a"), image(), p("b")], [p("a"), image({ assetId: "other", alt: "Audio mixer" }), p("b")])).toEqual([
      "~ Image: | Alt text: The scene list → Audio mixer | Different picture",
    ]);
  });
});

describe("lists and callouts", () => {
  it("shows an item that went a level deeper", () => {
    expect(compare([list("bulletList", "One", "Two")], [list("bulletList", [p("One"), list("bulletList", "Two")])])).toEqual([
      "~ List item: Two | Indented",
    ]);
  });

  it("shows a list's own setting once, not on every item", () => {
    const from = (start: number) => ({ ...list("orderedList", "One", "Two"), attrs: { start } });
    expect(compare([from(1)], [from(4)])).toEqual(["~ Numbered item: One | Numbering starts at: 1 → 4"]);
  });

  it("shows a list cut in two, and an item that joined the one above", () => {
    expect(compare([list("bulletList", "One", "Two")], [list("bulletList", "One"), list("bulletList", "Two")])).toEqual([
      "~ List item: Two | Starts a new bullet list",
    ]);
    expect(compare([list("bulletList", "One", "Two")], [list("bulletList", [p("One"), p("Two")])])).toEqual([
      "~ List item: Two | Joined with the list item above",
    ]);
  });
});

describe("tables", () => {
  it("shows a new column as one cell per row, next to an edited one", () => {
    expect(compare([table(["Quality", "Bitrate"], ["HD", "6000"])], [table(["Quality", "Bitrate", "Fps"], ["HD", "8000", "60"])])).toEqual([
      "~ Table row:",
      "  + Header cell: Fps",
      "~ Table row:",
      "  ~ Cell:",
      "    ~ Paragraph: [-6000-]{+8000+}",
      "  + Cell: 60",
    ]);
  });

  it("shows a header row that became an ordinary one", () => {
    const row = (type: string): DocNode => ({ type: "table", content: [{ type: "tableRow", content: [cell("Quality", type)] }] });
    expect(compare([row("tableHeader")], [row("tableCell")])).toEqual(["~ Table row:", "  ~ Cell: | Header cell is now a cell"]);
  });
});

describe("challenge blocks", () => {
  const settings = (...rows: [name: string, value: string][]): DocNode => ({
    type: "challengeSettings",
    attrs: {
      settings: rows.map(([name, value]) => ({ category: "round", name, default: value, description: "How long it takes.", config_key: "" })),
    },
  });

  it("compares the rows, not the block as a whole", () => {
    expect(
      compare([settings(["play-seconds", "60"], ["rounds", "10"])], [settings(["rounds", "10"], ["play-seconds", "90"], ["hearts", "3"])]),
    ).toEqual(["~ Settings:", "  ~ Setting: | Moved down 1 place | Default: 60 → 90", "  + Setting: "]);
  });

  it("lists what's in a row that came or went", () => {
    const [added] = diffDocs(doc(), doc(settings(["hearts", "3"]))).changes;
    if (added?.kind !== "added") throw new Error("The settings block should be new");
    expect(blockDetails(added.after.children[0]!)).toEqual([
      { label: "Category", text: "round" },
      { label: "Name", text: "hearts" },
      { label: "Default", text: "3" },
      { label: "Description", text: "How long it takes." },
    ]);
  });
});

describe("long documents", () => {
  it("compares 1,000 edited blocks without trying every way to line them up", () => {
    const words1000 = (edit: string) => Array.from({ length: 1_000 }, (_, index) => p(`Step ${index} of the guide about scene ${index % 90}${edit}`));
    const started = process.cpuUsage();
    const { changes } = diffDocs(doc(...words1000("")), doc(...words1000(" and sound")));
    expect(changes.filter((change) => change.kind === "changed")).toHaveLength(1_000);
    // About 0.5 s of processor time. The limit only has to catch it getting out of
    // hand. Not the clock: in CI the tests share the machine with the type checks.
    const { user, system } = process.cpuUsage(started);
    expect((user + system) / 1_000).toBeLessThan(4_000);
  }, 60_000);
});

it("finds each listed block back in the document", () => {
  const nodes = [p("One"), list("bulletList", "Two", [p("Three"), list("orderedList", "Four")]), table(["Five", "Six"]), image()];
  const paths = blockPaths(nodes);
  expect(paths).toEqual([[0], [1, 0, 0], [1, 1, 0], [1, 1, 1, 0, 0], [2, 0], [3]]);
  const at = (path: number[]) => path.reduce<DocNode>((node, index) => node.content![index]!, { type: "doc", content: nodes });
  expect(paths.map((path) => at(path).type)).toEqual(listBlocks(nodes).map((block) => block.type));
  expect(listBlocks(nodes).map(blockText)).toEqual(["One", "Two", "Three", "Four", "Five Six", ""]);
});
