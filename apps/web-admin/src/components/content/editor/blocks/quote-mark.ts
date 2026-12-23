import { Extension, type Editor } from "@tiptap/core";
import { Plugin, PluginKey, TextSelection } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { focusEditor } from "../checks/show-in-text";
import { showPlace } from "../show-place";

// The text a comment quotes, marked after someone clicked the quote. It isn't
// selected, or the next key would replace it. It goes with the first change or
// move of the cursor.

interface Range {
  from: number;
  to: number;
}

const key = new PluginKey<DecorationSet>("cmsQuoteMark");
// A <mark>, so it also shows with the colours of a high contrast theme.
const LOOK = { nodeName: "mark", class: "rounded-xs bg-primary/25 box-decoration-clone text-inherit ring-2 ring-ring", "data-comment-quote": "" };

export const QuoteMark = Extension.create({
  name: "cmsQuoteMark",
  addProseMirrorPlugins() {
    return [
      new Plugin<DecorationSet>({
        key,
        state: {
          init: () => DecorationSet.empty,
          apply: (tr, current) => {
            const range = tr.getMeta(key) as Range | undefined;
            if (range) return DecorationSet.create(tr.doc, [Decoration.inline(range.from, range.to, LOOK)]);
            return tr.docChanged || tr.selectionSet ? DecorationSet.empty : current;
          },
        },
        props: { decorations: (state) => key.getState(state) },
      }),
    ];
  },
});

/** Marks this text, scrolls to it and puts the cursor in front of it. */
export function showQuote({ view }: Editor, range: Range, unfold: (sectionId: string) => void): void {
  const { doc, tr } = view.state;
  view.dispatch(tr.setSelection(TextSelection.create(doc, range.from)).setMeta(key, range));
  const mark = view.dom.querySelector("[data-comment-quote]") ?? view.dom;
  showPlace(mark, unfold, ({ height }) => (height > window.innerHeight / 2 ? "start" : "center"));
  focusEditor(view);
}
