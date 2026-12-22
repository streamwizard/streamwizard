"use client";

import { useState } from "react";
import { DragHandle } from "@tiptap/extension-drag-handle-react";
import type { Editor } from "@tiptap/react";
import { GripVertical } from "lucide-react";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger, IconButton } from "@repo/ui";
import { focusText } from "@/components/content/editor/toolbar/focus-text";
import { BlockMenuItems } from "./block-menu";

// A grip beside the block the pointer is over. Dragging reorders, a click opens
// a menu that does the same. It only shows with a mouse, so it is no Tab stop:
// the keyboard has block-keys.ts and "Block actions" in the toolbar.

/**
 * Radix opens a menu as soon as the mouse button goes down, and then the grip
 * could never be dragged. This one leaves that handler out, so a press can
 * still become a drag and only a click opens the menu.
 */
function Grip({ onOpen, ...props }: React.ComponentProps<typeof IconButton> & { onOpen: () => void }) {
  return (
    <IconButton {...props} type="button" tabIndex={-1} onPointerDown={undefined} onClick={onOpen}>
      <GripVertical />
    </IconButton>
  );
}

export function BlockHandle({ editor }: { editor: Editor }) {
  const [pos, setPos] = useState<number | null>(null);
  const [open, setOpen] = useState(false);

  return (
    <DragHandle editor={editor} className="pr-1" onNodeChange={({ node, pos: at }) => setPos(node ? at : null)}>
      <DropdownMenu open={open} onOpenChange={setOpen}>
        <DropdownMenuTrigger asChild>
          <Grip
            onOpen={() => setOpen(true)}
            label="Move this block, or open its menu"
            variant="ghost"
            className="size-6 cursor-grab text-muted-foreground active:cursor-grabbing md:size-6"
          />
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="start"
          className="w-64"
          onCloseAutoFocus={(event) => {
            // To the text, not back to the grip: there the next key would do nothing.
            event.preventDefault();
            focusText(editor);
          }}
        >
          <BlockMenuItems editor={editor} find={() => pos} />
        </DropdownMenuContent>
      </DropdownMenu>
    </DragHandle>
  );
}
