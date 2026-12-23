import { Editor } from "@tiptap/core";
import type { DocNode } from "@repo/cms";
import { cmsExtensions } from "./extensions";

// Only for tests: an editor without a page around it, to type in. Call
// installDom() first.

export type TypingEditor = ReturnType<typeof typingEditor>;

/** An editor with the caret at the end of its first block of text. */
export function typingEditor(content: DocNode[] = [{ type: "paragraph" }]) {
  const editor = new Editor({ extensions: cmsExtensions(""), content: { type: "doc", content } });
  let end = 0;
  editor.state.doc.descendants((node, pos) => {
    if (node.isTextblock) end ||= pos + 1 + node.content.size;
  });
  editor.commands.setTextSelection(end);

  const { view } = editor;
  const put = (text: string) => {
    const { from, to } = view.state.selection;
    const plain = () => view.state.tr.insertText(text);
    if (!view.someProp("handleTextInput", (handle) => handle(view, from, to, text, plain))) view.dispatch(plain());
  };
  const press = (key: string) => {
    const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
    return view.someProp("handleKeyDown", (handle) => handle(view, event)) ?? false;
  };
  return {
    editor,
    /** Puts text in at once, like a suggestion of a phone's keyboard. */
    put,
    press,
    /** One key at a time. A line end is Enter. */
    type: (text: string) => {
      for (const key of text) if (key === "\n") press("Enter"); else put(key);
    },
    /** The text of every block that has some. */
    texts: () => {
      const texts: string[] = [];
      editor.state.doc.descendants((node) => {
        if (node.isTextblock && node.content.size > 0) texts.push(node.textContent);
      });
      return texts;
    },
    html: () => editor.getHTML().replace(/<p><\/p>$/, ""),
  };
}
