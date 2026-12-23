"use client";

import { useCallback, useSyncExternalStore, type ComponentProps } from "react";
import { useEditorState, type Editor } from "@tiptap/react";
import { BubbleMenu } from "@tiptap/react/menus";
import { Bold, Heading2, Heading3, Italic, Link as LinkIcon, MessageSquarePlus } from "lucide-react";
import { Toolbar } from "@repo/ui";
import { useEditorWorkspace } from "@/components/content/editor/editor-workspace";
import { toolbarBottom } from "./floating-bar";
import { ToolButton } from "@/components/content/editor/toolbar/tool-button";
import { useMediaQuery } from "@/hooks/use-media-query";
import { CHALLENGE_BLOCK_TYPES } from "@/lib/cms/editor/challenge-nodes";

const KEY = "cmsSelectionMenu";
// Kept outside the component: a new object would redraw the menu on every render.
const INSIDE: Pick<ComponentProps<typeof BubbleMenu>["options"] & {}, "shift" | "flip"> = {
  // Not under what is beside the text.
  shift: ({ elements }) => ({ boundary: elements.floating.parentElement ?? undefined }),
  flip: () => ({ padding: { top: toolbarBottom() } }),
};
const ABOVE = { ...INSIDE, placement: "top" } as const;
const BELOW = { ...INSIDE, placement: "bottom" } as const;
// A phone has a menu of its own above the text, and handles right below it.
const BELOW_HANDLES = { ...INSIDE, placement: "bottom", offset: 32 } as const;

/** What has a bar of its own, or fields. */
const NO_TEXT = ["image", "embed", ...CHALLENGE_BLOCK_TYPES];

const onSelection = (onChange: () => void) => {
  document.addEventListener("selectionchange", onChange);
  return () => document.removeEventListener("selectionchange", onChange);
};

/**
 * Whether some of the text is selected. For a text that can't be edited: there
 * the selection comes and goes without the editor gaining or losing focus.
 */
function useSelected(editor: Editor): boolean {
  const selected = useCallback(() => {
    const selection = document.getSelection();
    return selection?.isCollapsed === false && editor.isInitialized && editor.view.dom.contains(selection.anchorNode);
  }, [editor]);
  return useSyncExternalStore(onSelection, selected, () => false);
}

/** Right at the selection: formatting without a trip to the toolbar, and commenting on it. */
export function SelectionMenu({
  editor,
  readOnly,
  onLink,
}: {
  editor: Editor;
  /** Then it only comments. */
  readOnly: boolean;
  onLink: () => void;
}) {
  const workspace = useEditorWorkspace();
  const touch = useMediaQuery("(pointer: coarse)");
  const selected = useSelected(editor);
  const state = useEditorState({
    editor,
    selector: ({ editor: e }) => ({
      bold: e.isActive("bold"),
      italic: e.isActive("italic"),
      link: e.isActive("link"),
      h2: e.isActive("heading", { level: 2 }),
      h3: e.isActive("heading", { level: 3 }),
      table: e.isActive("table"),
      code: e.isActive("codeBlock"),
    }),
  });
  const chain = () => editor.chain().focus();
  const formats = !readOnly && !state.code;
  if (readOnly && !selected) return null;
  if (!formats && !workspace) return null;

  const comment = () => {
    // A press on one of its buttons keeps the menu open, also when focus leaves the text.
    editor.view.dispatch(editor.state.tr.setMeta(KEY, "hide"));
    workspace?.comment(editor);
  };

  return (
    <BubbleMenu
      editor={editor}
      pluginKey={KEY}
      // Above a table is the table's own bar.
      options={touch ? BELOW_HANDLES : state.table && !readOnly ? BELOW : ABOVE}
      shouldShow={({ editor: e, view, from, to }) =>
        // Hidden once focus leaves the editor (a dialog opened, the writer clicked away).
        (readOnly || view.hasFocus()) && from !== to && !NO_TEXT.some((type) => e.isActive(type))
      }
    >
      <Toolbar
        label={formats ? "Format selection" : "Selection"}
        className="flex gap-0.5 rounded-lg border bg-popover p-1 shadow-md"
      >
        {formats && (
          <>
            <ToolButton label="Bold" icon={Bold} active={state.bold} onClick={() => chain().toggleBold().run()} />
            <ToolButton label="Italic" icon={Italic} active={state.italic} onClick={() => chain().toggleItalic().run()} />
            <ToolButton label="Link" icon={LinkIcon} active={state.link} onClick={onLink} />
            <span className="mx-0.5 my-1.5 w-px bg-border" aria-hidden />
            <ToolButton
              label="Heading 2"
              icon={Heading2}
              active={state.h2}
              onClick={() => chain().toggleHeading({ level: 2 }).run()}
            />
            <ToolButton
              label="Heading 3"
              icon={Heading3}
              active={state.h3}
              onClick={() => chain().toggleHeading({ level: 3 }).run()}
            />
          </>
        )}
        {formats && workspace && <span className="mx-0.5 my-1.5 w-px bg-border" aria-hidden />}
        {workspace && (
          <ToolButton label="Comment on this" shortcut="comment" icon={MessageSquarePlus} onClick={comment} />
        )}
      </Toolbar>
    </BubbleMenu>
  );
}
