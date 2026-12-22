import { describe, expect, test } from "bun:test";
import { getSchema } from "@tiptap/core";
import { EditorState, NodeSelection, TextSelection, type Transaction } from "@tiptap/pm/state";
import type { DocNode } from "@repo/cms";
import { cmsExtensions } from "@/components/content/editor/blocks/extensions";
import {
  deleteBlock,
  duplicateBlock,
  moveBlock,
  outerBlockPos,
  removeCallout,
  selectAtomBeside,
  typeBelowAtom,
} from "./block-edits";

const schema = getSchema(cmsExtensions(""));

const p = (text: string): DocNode => ({ type: "paragraph", ...(text ? { content: [{ type: "text", text }] } : {}) });
const image: DocNode = { type: "image", attrs: { alt: "A cat", caption: "Taken on stream" } };
const divider: DocNode = { type: "horizontalRule" };
const callout = (variant: string, ...content: DocNode[]): DocNode => ({ type: "callout", attrs: { variant }, content });
const list = (...items: string[]): DocNode => ({
  type: "bulletList",
  content: items.map((item) => ({ type: "listItem", content: [p(item)] })),
});

/** An editor holding `content`, with the caret where "|" is in the text. */
function edit(...content: DocNode[]): EditorState {
  const doc = schema.nodeFromJSON({ type: "doc", content });
  let caret = -1;
  doc.descendants((node, pos) => {
    if (node.isText && node.text!.includes("|")) caret = pos + node.text!.indexOf("|");
  });
  const state = EditorState.create({ doc });
  if (caret === -1) return state;
  const tr = state.tr.delete(caret, caret + 1);
  return state.apply(tr.setSelection(TextSelection.create(tr.doc, caret)));
}

/** The document in one line, with the caret back in as "|" and the selected block in brackets. */
function show(state: EditorState): string {
  const { selection } = state;
  const selected = selection instanceof NodeSelection ? selection.from : -1;
  const line = (node: typeof state.doc, start: number): string => {
    if (node.isTextblock) {
      const at = selection.from - start;
      const text = node.textContent;
      return selected === -1 && at >= 0 && at <= text.length ? `${text.slice(0, at)}|${text.slice(at)}` : text;
    }
    const parts: string[] = [];
    node.forEach((child, offset) => parts.push(block(child, start + offset)));
    return parts.join(" / ");
  };
  const block = (node: typeof state.doc, pos: number): string => {
    const inner = node.isAtom ? node.type.name : line(node, pos + 1);
    const named = node.type.name === "callout" ? `callout(${inner})` : node.type.name === "bulletList" ? `list(${inner})` : inner;
    return pos === selected ? `[${named}]` : named;
  };
  return line(state.doc, 0);
}

const posOf = (state: EditorState, index: number) => {
  let pos = 0;
  for (let i = 0; i < index; i++) pos += state.doc.child(i).nodeSize;
  return pos;
};

function move(state: EditorState, index: number, direction: -1 | 1): string {
  const { tr } = state;
  moveBlock(tr, posOf(state, index), direction);
  tr.doc.check();
  return show(state.apply(tr));
}

const apply = (state: EditorState, tr: Transaction | null) => (tr ? show(state.apply(tr)) : null);

function change(edit: typeof deleteBlock, state: EditorState, index: number): string {
  const { tr } = state;
  edit(tr, posOf(state, index));
  tr.doc.check();
  return show(state.apply(tr));
}

describe("duplicateBlock", () => {
  test("puts the copy below, with the caret at its end", () => {
    expect(change(duplicateBlock, edit(p("|A"), p("B")), 0)).toBe("A / A| / B");
    expect(change(duplicateBlock, edit(p("A"), p("|B")), 1)).toBe("A / B / B|");
    expect(change(duplicateBlock, edit(list("o|ne", "two"), p("B")), 0)).toBe("list(one / two) / list(one / two|) / B");
  });

  test("selects the copy of an image", () => {
    expect(change(duplicateBlock, edit(p("A|"), image), 1)).toBe("A / image / [image]");
  });
});

describe("deleteBlock", () => {
  test("leaves the caret in the next block, or in the one before the last", () => {
    expect(change(deleteBlock, edit(p("A"), p("|B"), p("C")), 1)).toBe("A / |C");
    expect(change(deleteBlock, edit(p("A"), p("|B")), 1)).toBe("A|");
  });

  test("takes the whole list or callout", () => {
    expect(change(deleteBlock, edit(p("A"), list("o|ne", "two"), p("C")), 1)).toBe("A / |C");
  });

  test("leaves an empty line when it was the only block", () => {
    expect(change(deleteBlock, edit(p("A|")), 0)).toBe("|");
    expect(change(deleteBlock, edit(image), 0)).toBe("|");
  });
});

describe("moveBlock", () => {
  const long = "A long paragraph";

  test("swaps a block with the next one, whatever their sizes", () => {
    expect(move(edit(p(`|${long}`), p("BB"), p("CCC")), 0, 1)).toBe(`BB / |${long} / CCC`);
    expect(move(edit(p("A"), p("|BB"), p(long)), 1, 1)).toBe(`A / ${long} / |BB`);
  });

  test("swaps a block with the previous one", () => {
    expect(move(edit(p("A"), p("BB"), p(`${long}|`)), 2, -1)).toBe(`A / ${long}| / BB`);
    expect(move(edit(p(long), p("B|B"), p("C")), 1, -1)).toBe(`B|B / ${long} / C`);
  });

  test("goes past images, lists and callouts in one piece", () => {
    expect(move(edit(p("|A"), image, p("C")), 0, 1)).toBe("image / |A / C");
    expect(move(edit(p("|A"), callout("tip", p("One"), list("two", "three"))), 0, 1)).toBe(
      "callout(One / list(two / three)) / |A",
    );
    expect(move(edit(callout("tip", p("One"), p("T|wo")), p("B")), 0, 1)).toBe("B / callout(One / T|wo)");
  });

  test("keeps every attribute", () => {
    const state = edit(p("|A"), image, p("C"));
    const { tr } = state;
    moveBlock(tr, posOf(state, 1), 1);
    expect(tr.doc.lastChild!.attrs).toEqual(state.doc.child(1).attrs);
  });

  test("puts the caret in the moved block when it was somewhere else", () => {
    expect(move(edit(p("A|"), p("BB"), p("CCC")), 1, 1)).toBe("A / CCC / |BB");
    expect(move(edit(p("A|"), image, p("CCC")), 1, 1)).toBe("A / CCC / [image]");
  });

  test("does nothing at the ends", () => {
    const state = edit(p("|A"), p("B"));
    for (const [index, direction] of [[0, -1], [1, 1]] as const) {
      const { tr } = state;
      expect(moveBlock(tr, posOf(state, index), direction)).toBe(false);
      expect(tr.docChanged).toBe(false);
    }
  });
});

describe("outerBlockPos", () => {
  test("finds the block around the caret, however deep", () => {
    const state = edit(p("A"), callout("tip", list("on|e")), p("B"));
    expect(outerBlockPos(state)).toBe(posOf(state, 1));
  });

  test("finds a selected image, and nothing for a selection over two blocks", () => {
    const state = edit(p("A"), image, p("B"));
    const selected = state.apply(state.tr.setSelection(NodeSelection.create(state.doc, 3)));
    expect(outerBlockPos(selected)).toBe(3);
    expect(outerBlockPos(state.apply(state.tr.setSelection(TextSelection.create(state.doc, 1, 6))))).toBeNull();
  });
});

describe("selectAtomBeside", () => {
  test("selects the image before or after the caret and leaves it there", () => {
    const after = edit(p("A"), image, p("|B"));
    expect(apply(after, selectAtomBeside(after, -1))).toBe("A / [image] / B");
    const before = edit(p("A|"), image, p("B"));
    expect(apply(before, selectAtomBeside(before, 1))).toBe("A / [image] / B");
  });

  test("leaves the key alone elsewhere: inside text, beside text, with a divider, on an empty line", () => {
    const inside = edit(image, p("A|B"), image);
    expect(selectAtomBeside(inside, -1)).toBeNull();
    expect(selectAtomBeside(inside, 1)).toBeNull();
    expect(selectAtomBeside(edit(p("A"), p("|B")), -1)).toBeNull();
    expect(selectAtomBeside(edit(divider, p("|B")), -1)).toBeNull();
    expect(selectAtomBeside(edit(image, p("|")), -1)).toBeNull();
    expect(selectAtomBeside(edit(p("|B")), -1)).toBeNull();
  });

  test("leaves the key alone with text selected", () => {
    const state = edit(image, p("AB"));
    expect(selectAtomBeside(state.apply(state.tr.setSelection(TextSelection.create(state.doc, 2, 4))), -1)).toBeNull();
  });
});

describe("typeBelowAtom", () => {
  test("starts a paragraph below the selected image", () => {
    const state = edit(p("A"), image, p("B"));
    const selected = state.apply(state.tr.setSelection(NodeSelection.create(state.doc, 3)));
    expect(apply(selected, typeBelowAtom(selected, "new"))).toBe("A / image / new| / B");
    expect(apply(selected, typeBelowAtom(selected, ""))).toBe("A / image / | / B");
  });

  test("leaves typing alone everywhere else", () => {
    expect(typeBelowAtom(edit(image, p("|B")), "x")).toBeNull();
    const state = edit(p("A"), image, p("B"));
    // The image together with text around it: typing replaces that, as it always does.
    const wide = state.apply(state.tr.setSelection(TextSelection.create(state.doc, 1, 5)));
    expect(typeBelowAtom(wide, "x")).toBeNull();
  });
});

describe("removeCallout", () => {
  const remove = (state: EditorState) => {
    const { tr } = state;
    expect(removeCallout(tr)).toBe(true);
    tr.doc.check();
    return show(state.apply(tr));
  };

  test("keeps everything in it, for every kind", () => {
    for (const variant of ["info", "tip", "warning"]) {
      expect(remove(edit(p("A"), callout(variant, p("One"), p("T|wo"), p("Three")), p("B")))).toBe(
        "A / One / T|wo / Three / B",
      );
    }
  });

  test("takes away the callout, not the list the caret is in", () => {
    expect(remove(edit(callout("tip", p("One"), list("tw|o", "three"))))).toBe("One / list(tw|o / three)");
  });

  test("takes only the inner one of two", () => {
    expect(remove(edit(callout("info", callout("tip", p("On|e")), p("Two"))))).toBe("callout(On|e / Two)");
  });

  test("does nothing outside a callout", () => {
    const { tr } = edit(p("|A"), callout("tip", p("One")));
    expect(removeCallout(tr)).toBe(false);
    expect(tr.docChanged).toBe(false);
  });
});
