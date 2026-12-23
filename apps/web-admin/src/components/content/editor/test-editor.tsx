import { act, useEffect } from "react";
import type { Editor } from "@tiptap/react";
import type { ContentType, DocNode } from "@repo/cms";
import type { installDom } from "@/lib/test-dom";

// Only for tests: an editor to press keys in. Call it after installDom(). Where
// things sit on the screen, and what Tab does, need a real browser.

export const text = (value: string, href?: string): DocNode => ({
  type: "text",
  text: value,
  ...(href && { marks: [{ type: "link", attrs: { href } }] }),
});
export const paragraph = (...content: DocNode[]): DocNode => ({ type: "paragraph", content });
export const table = (cell: string): DocNode => ({
  type: "table",
  content: ["a", "b"].map((name) => ({ type: "tableRow", content: [{ type: cell, content: [paragraph(text(name))] }] })),
});

export async function testEditor(dom: Awaited<ReturnType<typeof installDom>>) {
  const { RichTextEditor } = await import("./rich-text-editor");
  const { EditorWorkspace, useEditorWorkspace } = await import("./editor-workspace");
  let editor: Editor;
  let changes = 0;

  function Grab() {
    const active = useEditorWorkspace()?.active;
    useEffect(() => {
      if (active) editor = active.editor;
    }, [active]);
    return null;
  }

  const countChange = () => void changes++;
  const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

  return {
    /** The one that is open. */
    editor: () => editor,
    /** How often it gave its text away, since it opened. */
    changes: () => changes,
    open: (content: DocNode[], extra?: React.ReactNode, contentType?: ContentType) => {
      changes = 0;
      return dom.render(
        <EditorWorkspace
          siteUrl="https://site.test"
          linkTargets={[
            { label: "Clip tips", href: "/blog/clip-tips", hint: "Blog post", live: false, postId: "aaaaaaaa-0000-4000-8000-000000000001" },
            { label: "Clip contest", href: "/blog/clip-contest", hint: "Blog post", live: true, postId: "aaaaaaaa-0000-4000-8000-000000000002" },
          ]}
        >
          <Grab />
          <RichTextEditor
            initial={{ type: "doc", content }}
            onChange={countChange}
            placeholder=""
            label="Body"
            contentType={contentType}
          />
          {extra}
        </EditorWorkspace>,
      );
    },
    /** Puts the caret in a word, and lets the bars notice. */
    caretIn: (word: string) =>
      act(async () => {
        editor.state.doc.descendants((node, pos) => {
          if (node.isText && node.text === word) editor.commands.setTextSelection(pos + 1);
        });
        editor.view.focus();
        await settle();
      }),
    /** Presses a key where the focus is: "Alt+Shift+ArrowUp". */
    press: (keys: string) =>
      act(async () => {
        const held = keys.split("+");
        const key = held.pop()!;
        (document.activeElement ?? document.body).dispatchEvent(
          new KeyboardEvent("keydown", {
            bubbles: true,
            cancelable: true,
            key,
            ctrlKey: held.includes("Ctrl"),
            altKey: held.includes("Alt"),
            shiftKey: held.includes("Shift"),
          }),
        );
        await settle();
      }),
    /** What has the focus, by its name. */
    focused: () => document.activeElement?.getAttribute("aria-label") ?? document.activeElement?.textContent,
  };
}
