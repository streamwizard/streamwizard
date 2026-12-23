import { Extension } from "@tiptap/core";
import type { ResolvedPos } from "@tiptap/pm/model";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import { addedText, curlQuotes, MAY_CURL } from "@/lib/cms/editor/curly-quotes";
import { asRule } from "./undo-rule";

// Curly quotes while typing. What becomes what is in lib/cms/editor/curly-quotes.
//
// Not a Tiptap input rule: those don't run right after inline code, where a
// closing quote often goes, and don't see what a phone's keyboard or a key for
// accents puts in as a whole word.

/** The text of a block up to a place in it, one character for each position. Inline code doesn't show its own. */
function textUpTo($pos: ResolvedPos): string {
  let text = "";
  $pos.parent.forEach((node) => {
    if (!node.isText) text += "\n".repeat(node.nodeSize);
    else if (node.marks.some((mark) => mark.type.spec.code)) text += "x".repeat(node.nodeSize);
    else text += node.text;
  });
  return text.slice(0, $pos.parentOffset);
}

const wholeText = ($pos: ResolvedPos) => textUpTo($pos.doc.resolve($pos.end()));

const takesQuotes = ({ parent }: ResolvedPos) => parent.isTextblock && !parent.type.spec.code;

/** The fixes for the last `typed` characters before a place. */
function fixesAt($end: ResolvedPos, typed: number) {
  if (!takesQuotes($end)) return [];
  const text = textUpTo($end);
  return curlQuotes(text, Math.max(0, text.length - typed)).map(({ at, char }) => ({ pos: $end.start() + at, char }));
}

/** Curls the quotes in the last `typed` characters before a place, as a step of its own to undo. */
export function curlTyped(view: EditorView, typed: number, $end = view.state.selection.$from): void {
  const { tr, schema } = view.state;
  for (const { pos, char } of fixesAt($end, typed))
    tr.replaceWith(pos, pos + 1, schema.text(char, tr.doc.nodeAt(pos)!.marks));
  if (tr.docChanged) view.dispatch(asRule(tr));
}

export const CurlyQuotes = Extension.create({
  name: "cmsCurlyQuotes",
  // After the Markdown shortcuts, which can end with the same key.
  priority: 50,

  addProseMirrorPlugins() {
    /** The block an accent or a word is being put together in, as it was before that. */
    let composing: { start: number; text: string } | null = null;

    return [
      new Plugin({
        key: new PluginKey("cmsCurlyQuotes"),
        props: {
          handleTextInput: (view, _from, _to, text, input) => {
            if (view.composing || !MAY_CURL.test(text)) return false;
            const tr = input();
            if (fixesAt(tr.selection.$from, text.length).length === 0) return false;
            // First what was typed, so undo has that to go back to.
            view.dispatch(tr);
            curlTyped(view, text.length);
            return true;
          },
          handleDOMEvents: {
            compositionstart: (view) => {
              const { $from } = view.state.selection;
              // One can start before the last one was looked at.
              if (takesQuotes($from)) composing ??= { start: $from.start(), text: wholeText($from) };
              return false;
            },
            compositionend: (view) => {
              // Once ProseMirror has read the text.
              setTimeout(() => {
                if (view.isDestroyed || !view.editable || view.composing || !composing) return;
                const { start, text } = composing;
                composing = null;
                const { doc, selection } = view.state;
                const { $from } = selection;
                if (!takesQuotes($from) || $from.start() !== start) return;
                // Only what is new: a quote someone made straight again stays that way.
                const { from, to } = addedText(text, wholeText($from));
                curlTyped(view, to - from, doc.resolve(start + to));
              });
              return false;
            },
          },
        },
      }),
    ];
  },
});
