import { describe, expect, test } from "bun:test";
import { getSchema } from "@tiptap/core";
import { EditorState, NodeSelection, TextSelection, type Transaction } from "@tiptap/pm/state";
import type { DocNode } from "@repo/cms";
import { cmsExtensions } from "@/components/content/editor/blocks/extensions";
import { moveOut } from "./move-out";

const schema = getSchema(cmsExtensions(""));
const p = (text: string): DocNode => ({ type: "paragraph", content: [{ type: "text", text }] });
const image = (alt: string): DocNode => ({ type: "image", attrs: { alt } });

/** Enough of an editor view to drag from and drop into. */
function view(...content: DocNode[]) {
  const fake = {
    state: EditorState.create({ doc: schema.nodeFromJSON({ type: "doc", content }) }),
    dragging: null as { node?: NodeSelection } | null,
    isDestroyed: false,
    dispatch(tr: Transaction) {
      fake.state = fake.state.apply(tr);
    },
  };
  return fake;
}
type Fake = ReturnType<typeof view>;

const shown = ({ state }: Fake) => {
  const blocks: string[] = [];
  state.doc.forEach((node) => blocks.push(node.isAtom ? String(node.attrs.alt) : node.textContent));
  return blocks.join(" / ");
};

/** What Tiptap does after a drop from another editor, once for every paste rule. */
const tiptapDeletes = (source: Fake) => {
  for (let i = 0; i < 5; i++) {
    const { from, to } = source.state.selection;
    source.dispatch(source.state.tr.delete(from, to));
  }
};
const settled = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("moveOut", () => {
  test("takes the dragged block out and nothing beside it", async () => {
    const source = view(p("A"), image("one"), image("two"), p("B"));
    const target = view(p("There"));
    source.dragging = { node: NodeSelection.create(source.state.doc, 3) };
    moveOut(source as never, target);
    target.dispatch(target.state.tr.insert(0, schema.nodeFromJSON(image("one"))));
    await settled();
    tiptapDeletes(source);
    expect(shown(source)).toBe("A / two / B");
    expect(source.dragging).toBeNull();
  });

  test("takes selected text out", async () => {
    const source = view(p("Hello there"), p("B"));
    const target = view(p("There"));
    source.dispatch(source.state.tr.setSelection(TextSelection.create(source.state.doc, 1, 7)));
    moveOut(source as never, target);
    target.dispatch(target.state.tr.insertText("Hello ", 1));
    await settled();
    tiptapDeletes(source);
    expect(shown(source)).toBe("there / B");
  });

  test("keeps everything when nothing landed", async () => {
    const source = view(p("A"), image("one"), p("B"));
    source.dragging = { node: NodeSelection.create(source.state.doc, 3) };
    moveOut(source as never, view(p("There")));
    await settled();
    tiptapDeletes(source);
    expect(shown(source)).toBe("A / one / B");
  });
});
