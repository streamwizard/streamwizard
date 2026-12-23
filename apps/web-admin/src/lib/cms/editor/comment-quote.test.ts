import { describe, expect, test } from "bun:test";
import { getSchema } from "@tiptap/core";
import type { Node as PMNode } from "@tiptap/pm/model";
import { AllSelection, NodeSelection, TextSelection, type Selection } from "@tiptap/pm/state";
import { CellSelection } from "@tiptap/pm/tables";
import { pageOutline, type Doc, type DocNode } from "@repo/cms";
import { cmsExtensions } from "@/components/content/editor/blocks/extensions";
import { commentQuoteSchema, type CommentQuote } from "@/schemas/cms-comments";
import { findQuote, headingAbove, quoteSelection, type PostPart } from "./comment-quote";

const schema = getSchema(cmsExtensions(""));
const text = (value: string, ...marks: string[]): DocNode => ({
  type: "text",
  text: value,
  ...(marks.length > 0 && { marks: marks.map((type) => ({ type })) }),
});
const p = (...content: (string | DocNode)[]): DocNode => ({
  type: "paragraph",
  content: content.map((one) => (typeof one === "string" ? text(one) : one)),
});
const h = (value: string): DocNode => ({ type: "heading", attrs: { level: 2 }, content: value ? [text(value)] : [] });
const image: DocNode = { type: "image", attrs: { assetId: "a", src: "https://cdn.test/a.png", alt: "A mixer" } };
const table = (...rows: string[][]): DocNode => ({
  type: "table",
  content: rows.map((cells) => ({
    type: "tableRow",
    content: cells.map((cell) => ({ type: "tableCell", content: [p(cell)] })),
  })),
});
const docOf = (blocks: DocNode[]) => schema.nodeFromJSON({ type: "doc", content: blocks });

/** A post: its body or intro, and then its guide sections. */
function post(body: DocNode[], ...sections: { title: string; body: DocNode[] }[]) {
  const parts: PostPart[] = [
    { doc: docOf(body) },
    ...sections.map((one, section) => ({ doc: docOf(one.body), section })),
  ];
  const { toc } = pageOutline(
    { type: "doc", content: body } as Doc,
    sections.map((one) => ({ title: one.title, anchor: null, body: { type: "doc", content: one.body } as Doc })),
  );
  return { parts, toc };
}
type Post = ReturnType<typeof post>;

/** Selects from the `nth` time a part says `from` up to the end of `to`. */
function select(doc: PMNode, from: string, to = from, nth = 0): Selection {
  const at = (words: string, after = 0, skip = 0) => {
    const found: number[] = [];
    doc.descendants((node, pos) => {
      for (let i = node.text?.indexOf(words) ?? -1; i !== -1; i = node.text!.indexOf(words, i + 1)) found.push(pos + i);
    });
    const pos = found.filter((one) => one >= after)[skip];
    if (pos === undefined) throw new Error(`"${words}" isn't in the text`);
    return pos;
  };
  const start = at(from, 0, nth);
  return TextSelection.create(doc, start, at(to, start) + to.length);
}

/** A comment on a selection, as it is stored. */
function commentOn({ parts, toc }: Post, selection: Selection, part = parts[0]!): { quote: CommentQuote; anchor: string | null } {
  const quoted = quoteSelection(parts, part, selection);
  if (!quoted) throw new Error("nothing was quoted");
  // What the server and the database take.
  expect(commentQuoteSchema.parse(quoted.quote)).toEqual(quoted.quote);
  return { quote: quoted.quote, anchor: headingAbove(parts, toc, part, quoted.from) };
}
/** Where a comment goes in a post as it is now: the text there, with ‹› around what is marked. Or why nowhere. */
function goTo({ parts, toc }: Post, { quote, anchor }: ReturnType<typeof commentOn>): string {
  const place = findQuote(parts, toc, quote, anchor);
  if (!place.found) return place.why;
  const { doc } = place.part;
  const { from, to } = place;
  const read = (start: number, end: number) => doc.textBetween(start, end, "|", " ");
  return `${read(0, from)}‹${read(from, to)}›${read(to, doc.content.size)}`;
}

describe("what is quoted", () => {
  const quoteOf = (body: DocNode[], pick: (doc: PMNode) => Selection) => {
    const { parts } = post(body);
    return quoteSelection(parts, parts[0]!, pick(parts[0]!.doc))?.quote ?? null;
  };

  test("the words, without the formatting and the space around them", () => {
    const body = [p("Go to ", text("Settings", "bold"), text(" now", "italic"), ". Then wait.")];
    expect(quoteOf(body, (doc) => select(doc, " to ", " now"))).toEqual({
      text: "to Settings now",
      before: "Go ",
      after: ". Then wait.",
      count: 1,
      cut: false,
    });
  });

  test("several blocks, on a line each", () => {
    const body = [h("Audio"), p("Open OBS."), { type: "codeBlock", content: [text("npm  i\nnpm start")] } as DocNode, image, p("Done.")];
    expect(quoteOf(body, (doc) => select(doc, "Open", "Done"))?.text).toBe("Open OBS.\nnpm i\nnpm start\nDone");
    expect(quoteOf(body, (doc) => new AllSelection(doc))?.text).toBe("Audio\nOpen OBS.\nnpm i\nnpm start\nDone.");
  });

  test("the row of a table, and the first cell of a column", () => {
    const body = [table(["a1", "b1"], ["a2", "b2"])];
    const cells = (doc: PMNode) => {
      const found: number[] = [];
      doc.descendants((node, pos) => void (node.type.name === "tableCell" && found.push(pos)));
      return found;
    };
    const pick = (from: number, to: number) => (doc: PMNode) => CellSelection.create(doc, cells(doc)[from]!, cells(doc)[to]!);
    expect(quoteOf(body, pick(0, 1))?.text).toBe("a1\nb1");
    expect(quoteOf(body, pick(1, 0))?.text).toBe("a1\nb1");
    expect(quoteOf(body, pick(1, 3))?.text).toBe("b1");
  });

  test("nothing of a cursor, a space or an image", () => {
    const body = [p("Open OBS."), image];
    expect(quoteOf(body, (doc) => TextSelection.create(doc, 3))).toBeNull();
    expect(quoteOf(body, (doc) => select(doc, " "))).toBeNull();
    expect(quoteOf(body, (doc) => NodeSelection.create(doc, doc.firstChild!.nodeSize))).toBeNull();
  });

  test("a long text up to a whole word, and never half an emoji", () => {
    const long = quoteOf([p("word ".repeat(100))], (doc) => new AllSelection(doc))!;
    expect(long).toMatchObject({ cut: true, text: "word ".repeat(60).trim() });
    // 299 characters and then a pair.
    const emoji = quoteOf([p(`${"x".repeat(299)}😀😀`)], (doc) => new AllSelection(doc))!;
    expect(emoji.text).toBe("x".repeat(299));
    expect(emoji.after).toBe("😀😀");
    // The 40 characters next to it start in the middle of one.
    const beside = quoteOf([p(`😀${"y".repeat(38)} end`)], (doc) => select(doc, "end"))!;
    expect(beside.before).toBe(`${"y".repeat(38)} `);
  });
});

describe("the heading above", () => {
  const guide = post(
    [p("Intro"), h("Before you start"), p("Read")],
    { title: "Install", body: [p("Step one"), h(""), p("Step two")] },
    { title: "Audio", body: [p("Step three")] },
  );
  const above = (part: number, words: string) =>
    headingAbove(guide.parts, guide.toc, guide.parts[part]!, select(guide.parts[part]!.doc, words).from);

  test("in the intro, and in a section, where its title counts", () => {
    const [start, install, untitled, audio] = guide.toc.map((entry) => entry.anchor);
    expect(above(0, "Intro")).toBeNull();
    expect(above(0, "Before")).toBe(start!);
    expect(above(0, "Read")).toBe(start!);
    expect(above(1, "Step one")).toBe(install!);
    expect(above(1, "Step two")).toBe(untitled!);
    expect(above(2, "Step three")).toBe(audio!);
  });

  test("whatever order the editors came up in", () => {
    const parts = [...guide.parts].reverse();
    expect(headingAbove(parts, guide.toc, guide.parts[2]!, 1)).toBe(guide.toc[3]!.anchor);
  });
});

describe("a text that is there once", () => {
  const before = post([h("Audio"), p("First, open OBS and pick your microphone. Then wait."), h("Video"), p("Pick a camera.")]);
  const comment = commentOn(before, select(before.parts[0]!.doc, "pick your microphone"));

  test("is where it was", () => {
    expect(goTo(before, comment)).toBe("Audio|First, open OBS and ‹pick your microphone›. Then wait.|Video|Pick a camera.");
  });

  test("and is found with text put in before it, next to it, or both", () => {
    const more = post([p("New."), h("Audio"), p("First, open OBS and pick your microphone. After that, wait.")]);
    expect(goTo(more, comment)).toContain("‹pick your microphone›");
    const reworded = post([h("Audio"), p("Now pick your microphone, please.")]);
    expect(goTo(reworded, comment)).toBe("Audio|Now ‹pick your microphone›, please.");
  });

  test("also with other formatting, line breaks, spaces and quote marks", () => {
    const quotes = post([p('Click "Go Live" and don\'t wait.')]);
    const said = commentOn(quotes, select(quotes.parts[0]!.doc, '"Go Live" and don\'t'));
    const curly = post([p("Click “", text("Go", "bold"), " Live” and"), p("don’t wait.")]);
    expect(goTo(curly, said)).toBe("Click ‹“Go Live” and|don’t› wait.");
  });

  test("under another heading only when what is around it came along", () => {
    const moved = post([h("Video"), p("First, open OBS and pick your microphone. Then wait.")]);
    expect(goTo(moved, comment)).toContain("‹pick your microphone›");
    const elsewhere = post([h("Audio"), p("Nothing."), h("Video"), p("Also pick your microphone here.")]);
    expect(goTo(elsewhere, comment)).toBe("unclear");
  });

  test("a long one says enough by itself", () => {
    const words = commentOn(before, select(before.parts[0]!.doc, "open OBS and pick your microphone"));
    const elsewhere = post([h("Setup"), p("You open OBS and pick your microphone here.")]);
    expect(goTo(elsewhere, words)).toBe("Setup|You ‹open OBS and pick your microphone› here.");
  });

  test("changed or removed, it is gone", () => {
    expect(goTo(post([h("Audio"), p("First, open OBS and pick a microphone. Then wait.")]), comment)).toBe("gone");
    expect(goTo(post([]), comment)).toBe("gone");
  });

  test("a word isn't found inside another one", () => {
    const art = post([p("Make art today.")]);
    const word = commentOn(art, select(art.parts[0]!.doc, "art"));
    expect(goTo(post([p("Make a start today.")]), word)).toBe("gone");
    const half = commentOn(art, select(art.parts[0]!.doc, "toda"));
    expect(goTo(art, half)).toBe("Make art ‹toda›y.");
  });
});

describe("a text that is there more than once", () => {
  const STEPS = [h("Audio"), p("Open the mixer. Click Apply. Then wait."), h("Video"), p("Open the camera. Click Apply. Then wait.")];
  const before = post(STEPS);
  const doc = before.parts[0]!.doc;
  const first = commentOn(before, select(doc, "Click Apply", "Click Apply", 0));
  const second = commentOn(before, select(doc, "Click Apply", "Click Apply", 1));

  test("is the one that was meant", () => {
    expect(goTo(before, first)).toMatch(/mixer\. ‹Click Apply›/);
    expect(goTo(before, second)).toMatch(/camera\. ‹Click Apply›/);
  });

  test("also with the headings the other way around", () => {
    const swapped = post([...STEPS.slice(2), ...STEPS.slice(0, 2)]);
    expect(goTo(swapped, first)).toMatch(/mixer\. ‹Click Apply›/);
    expect(goTo(swapped, second)).toMatch(/camera\. ‹Click Apply›/);
  });

  test("never the other one when this one is gone", () => {
    expect(goTo(post([h("Audio"), p("Open the mixer. Then wait."), ...STEPS.slice(2)]), first)).toBe("unclear");
    expect(goTo(post(STEPS.slice(2)), first)).toBe("unclear");
    expect(goTo(post(STEPS.slice(0, 2)), second)).toBe("unclear");
    expect(goTo(post([h("Audio"), p("Done.")]), first)).toBe("gone");
  });

  test("by its heading when the text around it changed", () => {
    const reworded = post([h("Audio"), p("In the mixer, click it: Click Apply. Wait."), ...STEPS.slice(2)]);
    expect(goTo(reworded, first)).toBe("unclear");
    const kept = post([h("Audio"), p("Go to the mixer. Click Apply. Then wait."), h("Video"), p("Go to the camera. Click Apply. Then wait.")]);
    expect(goTo(kept, first)).toBe("unclear");
    const longer = post([h("Audio"), p("Now click the Apply button. Wait."), h("Video"), p("Next click the Apply button. Wait.")]);
    const said = commentOn(longer, select(longer.parts[0]!.doc, "click the Apply button", "click the Apply button", 1));
    const after = post([h("Audio"), p("Then click the Apply button once."), h("Video"), p("There, click the Apply button too.")]);
    expect(goTo(after, said)).toBe("Audio|Then click the Apply button once.|Video|There, ‹click the Apply button› too.");
  });

  test("with the same words around both, it says that it can't tell", () => {
    const same = "Open it and click Apply now, then go on with the next one of the steps in this guide.";
    const twice = post([h("Audio"), p(same), p("…"), p(same)]);
    const one = commentOn(twice, select(twice.parts[0]!.doc, "click Apply", "click Apply", 1));
    // What is before the second is different, so it is still clear.
    expect(goTo(twice, one)).toMatch(/…\|Open it and ‹click Apply›/);
    const long = "This is a longer line that is the same in both places, so nothing tells them apart. ";
    const repeated = post([h("Audio"), p(`${long}Click Apply. ${long}`), p(`${long}Click Apply. ${long}`)]);
    expect(goTo(repeated, commentOn(repeated, select(repeated.parts[0]!.doc, "Click Apply")))).toBe("unclear");
  });

  test("a copy that was added doesn't take its place", () => {
    const once = post([h("Audio"), p("Open the mixer. Click Apply. Then wait.")]);
    const said = commentOn(once, select(once.parts[0]!.doc, "Click Apply"));
    // The one that was meant was reworded, and the copy is what it used to be.
    const copied = post([h("Audio"), p("Open the big mixer first. Click Apply. Or wait."), h("Video"), p("Open the mixer. Click Apply. Then wait.")]);
    expect(goTo(copied, said)).toBe("unclear");
  });
});

test("in the section of a guide, also when the sections moved", () => {
  const step = (name: string) => ({ title: name, body: [p(`Open ${name}. Click Apply. Then wait for ${name} to start.`)] });
  const guide = post([p("Click Apply is what you do a lot.")], step("Audio"), step("Video"));
  const comment = commentOn(guide, select(guide.parts[2]!.doc, "Click Apply"), guide.parts[2]);
  expect(goTo(guide, comment)).toBe("Open Video. ‹Click Apply›. Then wait for Video to start.");
  const moved = post([p("Click Apply is what you do a lot.")], step("Video"), step("New"), step("Audio"));
  expect(goTo(moved, comment)).toBe("Open Video. ‹Click Apply›. Then wait for Video to start.");
});
