"use client";

import { useState } from "react";
import { DragHandle } from "@tiptap/extension-drag-handle-react";
import { Selection } from "@tiptap/pm/state";
import type { Editor } from "@tiptap/react";
import { ArrowDown, ArrowUp, Copy, GripVertical, Trash2 } from "lucide-react";
import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from "@repo/ui";
import { moveBlock, type Direction } from "@/lib/cms/editor/block-edits";

// A grip beside the block the pointer is over. Dragging reorders, a click opens
// a menu that does the same. It only shows with a mouse: from the keyboard,
// Alt+Shift with an arrow moves the block the caret is in (block-keys.ts).

/**
 * Radix opens a menu as soon as the mouse button goes down, and then the grip
 * could never be dragged. This one leaves that handler out, so a press can
 * still become a drag and only a click opens the menu.
 */
function Grip({ onOpen, ...props }: React.ComponentProps<typeof Button> & { onOpen: () => void }) {
  return (
    <Button {...props} type="button" onPointerDown={undefined} onClick={onOpen}>
      <GripVertical className="size-4" />
    </Button>
  );
}

export function BlockHandle({ editor }: { editor: Editor }) {
  const [pos, setPos] = useState<number | null>(null);
  const [open, setOpen] = useState(false);

  const move = (direction: Direction) =>
    editor.commands.command(({ tr }) => pos !== null && moveBlock(tr, pos, direction));

  const duplicate = () => {
    const node = pos === null ? null : editor.state.doc.nodeAt(pos);
    if (pos !== null && node) editor.commands.insertContentAt(pos + node.nodeSize, node.toJSON());
  };

  const remove = () => {
    const node = pos === null ? null : editor.state.doc.nodeAt(pos);
    if (pos === null || !node) return;
    editor
      .chain()
      .deleteRange({ from: pos, to: pos + node.nodeSize })
      .command(({ tr }) => {
        // The caret goes where the block was, not where it was before the menu opened.
        tr.setSelection(Selection.near(tr.doc.resolve(Math.min(pos, tr.doc.content.size)))).scrollIntoView();
        return true;
      })
      .run();
  };

  return (
    <DragHandle editor={editor} className="pr-1" onNodeChange={({ node, pos: at }) => setPos(node ? at : null)}>
      <DropdownMenu open={open} onOpenChange={setOpen}>
        <DropdownMenuTrigger asChild>
          <Grip
            onOpen={() => setOpen(true)}
            variant="ghost"
            size="icon"
            className="size-6 cursor-grab text-muted-foreground active:cursor-grabbing"
            aria-label="Move this block, or open its menu"
          />
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="start"
          className="w-52"
          onCloseAutoFocus={(event) => {
            // To the text, not back to the grip: there the next key would do nothing.
            event.preventDefault();
            editor.commands.focus(null, { scrollIntoView: false });
          }}
        >
          <DropdownMenuItem disabled={pos === null} onSelect={() => move(-1)}>
            <ArrowUp aria-hidden />
            Move up
            <DropdownMenuShortcut>Alt Shift ↑</DropdownMenuShortcut>
          </DropdownMenuItem>
          <DropdownMenuItem disabled={pos === null} onSelect={() => move(1)}>
            <ArrowDown aria-hidden />
            Move down
            <DropdownMenuShortcut>Alt Shift ↓</DropdownMenuShortcut>
          </DropdownMenuItem>
          <DropdownMenuItem disabled={pos === null} onSelect={duplicate}>
            <Copy aria-hidden />
            Duplicate
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem variant="destructive" disabled={pos === null} onSelect={remove}>
            <Trash2 aria-hidden />
            Delete
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </DragHandle>
  );
}
