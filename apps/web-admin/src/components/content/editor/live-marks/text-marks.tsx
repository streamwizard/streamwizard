"use client";

import { memo, useLayoutEffect, useRef } from "react";
import type { Editor } from "@tiptap/react";
import type { Transaction } from "@tiptap/pm/state";
import { Toolbar, ToolbarItem } from "@repo/ui";
import { nodeAtPath } from "@/lib/cms/editor/check-place";
import type { BlockMark } from "@/lib/cms/revisions/live-marks";
import { useEditorWorkspace } from "../editor-workspace";
import { MarkButton } from "./mark-button";
import { useMarks } from "./live-marks";

/** How high a mark for something removed is. It sits on the line between two blocks. */
const EDGE_PX = 16;

/** Where the marks go, from the top of the text. Null for a block that isn't there any more. */
function measure(editor: Editor, marks: BlockMark[], starts: (number | null)[], top: number) {
  return marks.map(({ edge }, index) => {
    const at = starts[index] ?? null;
    const block = at === null ? null : editor.view.nodeDOM(at);
    if (!(block instanceof HTMLElement)) return null;
    const box = block.getBoundingClientRect();
    if (!edge) return { top: box.top - top, height: box.height };
    return { top: (edge === "above" ? box.top - EDGE_PX * 0.75 : box.bottom - EDGE_PX * 0.25) - top, height: EDGE_PX };
  });
}

const Column = memo(function Column({ editor, marks, label }: { editor: Editor; marks: BlockMark[]; label: string }) {
  const column = useRef<HTMLDivElement>(null);
  const { show } = useMarks()!;

  useLayoutEffect(() => {
    let starts = marks.map(({ path }) => nodeAtPath(editor.state.doc, path)?.pos ?? null);
    const place = () => {
      const holder = column.current;
      // Not in a folded section: it comes back in another size, and that places them.
      if (!holder || editor.isDestroyed || holder.offsetParent === null) return;
      const places = measure(editor, marks, starts, holder.getBoundingClientRect().top);
      places.forEach((at, index) => {
        const { style } = holder.children[index] as HTMLElement;
        style.display = at ? "" : "none";
        if (at) Object.assign(style, { top: `${at.top}px`, height: `${at.height}px` });
      });
    };
    // Typing only moves the numbers along. The size of the text says when a line was added, after the browser laid it out.
    const move = ({ transaction }: { transaction: Transaction }) => {
      if (!transaction.docChanged) return;
      starts = starts.map((start) => {
        const moved = start === null ? null : transaction.mapping.mapResult(start);
        return moved && !moved.deletedAfter ? moved.pos : null;
      });
    };
    place();
    editor.on("transaction", move);
    const size = new ResizeObserver(place);
    size.observe(editor.view.dom);
    return () => {
      editor.off("transaction", move);
      size.disconnect();
    };
  }, [editor, marks]);

  return (
    <Toolbar ref={column} orientation="vertical" label={label} className="absolute top-0 -right-2 w-6">
      {marks.map((mark, index) => (
        <ToolbarItem key={index}>
          <MarkButton
            kind={mark.kind}
            words={mark.words}
            className={mark.edge && "z-[1] [&>span]:leading-4"}
            onClick={(event) => show(event.currentTarget, mark)}
          />
        </ToolbarItem>
      ))}
    </Toolbar>
  );
});

/**
 * Next to each block of a text that isn't what is on the site: what happened
 * to it. In the right margin, because the marks of the publish checks and the
 * grip are in the left one. Goes over the text, in something as big as it.
 */
export function TextMarks({ of, section }: { of: string; section?: number }) {
  const marks = useMarks()?.texts.get(of);
  const text = useEditorWorkspace()?.editors.find((editor) => editor.section === section);
  if (!marks?.length || !text) return null;
  return <Column editor={text.editor} marks={marks} label={`${text.label}: what isn't on the site yet`} />;
}
