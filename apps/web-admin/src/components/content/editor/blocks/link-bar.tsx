"use client";

import { getMarkRange } from "@tiptap/core";
import { useEditorState, type Editor } from "@tiptap/react";
import { ExternalLink, Pencil, Unlink } from "lucide-react";
import { Badge, Button } from "@repo/ui";
import { useEditorWorkspace, useLinkTargets } from "@/components/content/editor/editor-workspace";
import { describeLink } from "@/lib/cms/editor/links";
import { FloatingBar } from "./floating-bar";

/** The link the caret is in: where it goes and where it starts. */
function linkAtCaret(editor: Editor): { href: string; from: number } | null {
  const { selection, schema } = editor.state;
  if (!selection.empty || !editor.isActive("link")) return null;
  const href = String(editor.getAttributes("link").href ?? "");
  const range = getMarkRange(selection.$from, schema.marks.link!, { href });
  return range ? { href, from: range.from } : null;
}

/** Below the link the caret is in: where it goes, without opening the dialog. */
export function LinkBar({ editor, onEdit }: { editor: Editor; onEdit: () => void }) {
  const workspace = useEditorWorkspace();
  const targets = useLinkTargets();
  const link = useEditorState({ editor, selector: ({ editor: e }) => linkAtCaret(e) });
  if (!link) return null;
  const { title, note, open } = describeLink(link.href, targets, workspace?.siteUrl ?? null);

  return (
    <FloatingBar
      editor={editor}
      label="Link"
      placement="bottom-start"
      anchor={() => {
        const { node } = editor.view.domAtPos(link.from + 1, -1);
        return (node instanceof Element ? node : node.parentElement)?.closest("a") ?? null;
      }}
    >
      <span className="min-w-0 max-w-64 truncate px-2 text-sm" title={link.href}>
        {title}
      </span>
      {note && (
        <Badge variant="secondary" className="shrink-0">
          {note}
        </Badge>
      )}
      <Button type="button" variant="ghost" size="icon" className="size-11 shrink-0 md:size-8" aria-label="Edit link" title="Edit link (Ctrl K)" onClick={onEdit}>
        <Pencil className="size-4" aria-hidden />
      </Button>
      {open && (
        <Button asChild variant="ghost" size="icon" className="size-11 shrink-0 md:size-8">
          <a href={open} target="_blank" rel="noopener noreferrer" aria-label="Open link in a new tab" title="Open link in a new tab">
            <ExternalLink className="size-4" aria-hidden />
          </a>
        </Button>
      )}
      <Button
        type="button"
        variant="ghost"
        size="icon"
        className="size-11 shrink-0 md:size-8"
        aria-label="Remove link"
        title="Remove link"
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => editor.chain().focus().unsetLink().run()}
      >
        <Unlink className="size-4" aria-hidden />
      </Button>
    </FloatingBar>
  );
}
