"use client";

import { memo, useCallback, useEffect, useMemo, useRef, useState, type ComponentProps } from "react";
import type { Editor } from "@tiptap/react";
import { toast } from "sonner";
import { WHOLE_POST, type CommentSubject } from "@/components/content/editor/dialogs/comment-composer";
import { CommentsSheet } from "@/components/content/editor/dialogs/comments-sheet";
import { findQuote, headingAbove, quoteSelection } from "@/lib/cms/editor/comment-quote";
import { isShortcut } from "@/lib/cms/shortcuts";
import type { CommentQuote } from "@/schemas/cms-comments";
import { showQuote } from "./blocks/quote-mark";
import { focusEditor } from "./checks/show-in-text";
import { useOverview } from "./overview-context";
import { useEditorWorkspace } from "./editor-workspace";

type PostCommentsProps = Omit<
  ComponentProps<typeof CommentsSheet>,
  "headings" | "subject" | "onSubjectChange" | "findQuote" | "onQuote" | "onClosed"
>;

/** The comments, and the way between them and the text: a new one on what is selected, and back to what one quotes. */
export const PostComments = memo(function PostComments(props: PostCommentsProps) {
  const { onOpenChange } = props;
  const { toc, unfold } = useOverview();
  const workspace = useEditorWorkspace();
  const editors = workspace?.editors;
  const takeComments = workspace?.takeComments;
  const [subject, setSubject] = useState<CommentSubject>(WHOLE_POST);
  /** The text the comments were opened from, to go back to. */
  const from = useRef<Editor | null>(null);
  const headings = useMemo(
    () => toc.map((entry) => ({ anchor: entry.anchor, text: entry.text || "Untitled heading" })),
    [toc],
  );

  /** The texts as they are at this moment. */
  const parts = useCallback(
    () => (editors ?? []).map(({ editor, section }) => ({ editor, section, doc: editor.state.doc })),
    [editors],
  );
  const find = useCallback(
    (quote: CommentQuote, anchor: string | null) => findQuote(parts(), toc, quote, anchor),
    [parts, toc],
  );

  const comment = useCallback(
    (editor: Editor) => {
      const now = parts();
      const part = now.find((one) => one.editor === editor);
      if (part) {
        const { selection } = editor.state;
        const quoted = quoteSelection(now, part, selection);
        setSubject({
          quote: quoted?.quote ?? null,
          anchor: headingAbove(now, toc, part, quoted?.from ?? selection.from),
          wordless: !quoted && !selection.empty,
        });
      }
      from.current = editor;
      onOpenChange(true);
    },
    [parts, toc, onOpenChange],
  );
  useEffect(() => takeComments?.(comment), [takeComments, comment]);

  // On the page and not in an editor: one that can't be edited doesn't get the keys.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!isShortcut(event, "comment") || document.querySelector('[role="dialog"][data-state="open"]')) return;
      event.preventDefault();
      // Selected text that can't be edited has no focus. In a field of the page, what was selected before doesn't count.
      const focused = document.activeElement?.closest("input, textarea, .ProseMirror");
      const at = focused ?? document.getSelection()?.anchorNode ?? null;
      const editor = editors?.find((handle) => handle.editor.view.dom.contains(at))?.editor;
      if (editor) comment(editor);
      else onOpenChange(true);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [editors, comment, onOpenChange]);

  const goTo = (quote: CommentQuote, anchor: string | null) => {
    from.current = null;
    const place = find(quote, anchor);
    if (place.found) showQuote(place.part.editor, place, unfold);
    // It was there when the quote was pressed.
    else toast.info("That text just changed.");
  };

  const goBack = () => {
    const editor = from.current;
    from.current = null;
    if (editor && !editor.isDestroyed) focusEditor(editor.view);
  };

  return (
    <CommentsSheet
      {...props}
      headings={headings}
      subject={subject}
      onSubjectChange={setSubject}
      findQuote={find}
      onQuote={goTo}
      onClosed={goBack}
    />
  );
});
