"use client";

import { getMarkRange } from "@tiptap/core";
import { useEditorState, type Editor } from "@tiptap/react";
import { ExternalLink, Pencil, Unlink } from "lucide-react";
import type { PostLink } from "@repo/cms";
import { Badge, IconButton, ToolbarItem, useIsMac } from "@repo/ui";
import { useEditorWorkspace, useLinkTargets } from "@/components/content/editor/editor-workspace";
import { currentHref, describeLink } from "@/lib/cms/editor/links";
import { describeShortcut } from "@/lib/cms/shortcuts";
import { FloatingBar } from "./floating-bar";

/** The link the caret is in: where it goes and where it starts. */
function linkAtCaret(editor: Editor): (PostLink & { from: number }) | null {
  const { selection, schema } = editor.state;
  if (!selection.empty || !editor.isActive("link")) return null;
  const { href: address, postId } = editor.getAttributes("link");
  const href = String(address ?? "");
  const range = getMarkRange(selection.$from, schema.marks.link!, { href });
  return range ? { href, postId: postId ?? undefined, from: range.from } : null;
}

/** Below the link the caret is in: where it goes, without opening the dialog. */
export function LinkBar({ editor, onEdit }: { editor: Editor; onEdit: () => void }) {
  const workspace = useEditorWorkspace();
  const keys = describeShortcut("link", useIsMac());
  const targets = useLinkTargets();
  const link = useEditorState({ editor, selector: ({ editor: e }) => linkAtCaret(e) });
  if (!link) return null;
  const { title, note, open } = describeLink(link, targets, workspace?.siteUrl ?? null);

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
      <span className="min-w-0 max-w-64 truncate px-2 text-sm" title={currentHref(link, targets)}>
        {title}
      </span>
      {note && (
        <Badge variant="secondary" className="shrink-0">
          {note}
        </Badge>
      )}
      <ToolbarItem>
        <IconButton type="button" label="Edit link" shortcut={keys} variant="ghost" onClick={onEdit}>
          <Pencil aria-hidden />
        </IconButton>
      </ToolbarItem>
      {open && (
        <ToolbarItem>
          <IconButton asChild label="Open link in a new tab" variant="ghost">
            <a href={open} target="_blank" rel="noopener noreferrer">
              <ExternalLink aria-hidden />
            </a>
          </IconButton>
        </ToolbarItem>
      )}
      <ToolbarItem>
        <IconButton
          type="button"
          label="Remove link"
          variant="ghost"
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => editor.chain().focus().unsetLink().run()}
        >
          <Unlink aria-hidden />
        </IconButton>
      </ToolbarItem>
    </FloatingBar>
  );
}
