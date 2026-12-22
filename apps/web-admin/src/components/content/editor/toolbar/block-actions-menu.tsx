"use client";

import type { Editor } from "@tiptap/react";
import { SquareMenu } from "lucide-react";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger, IconButton, ToolbarItem } from "@repo/ui";
import { BlockMenuItems } from "@/components/content/editor/blocks/block-menu";
import { outerBlockPos } from "@/lib/cms/editor/block-edits";
import { useMenuToText } from "./focus-text";

/** The menu of the grip beside a block, for the block the caret is in. The grip needs a mouse. */
export function BlockActionsMenu({ editor }: { editor: Editor }) {
  const menu = useMenuToText(editor);
  return (
    <DropdownMenu onOpenChange={menu.onOpenChange}>
      <ToolbarItem>
        <DropdownMenuTrigger asChild>
          <IconButton type="button" label="Block actions" variant="ghost" className="size-9 md:size-8">
            <SquareMenu />
          </IconButton>
        </DropdownMenuTrigger>
      </ToolbarItem>
      <DropdownMenuContent align="start" className="w-64" onCloseAutoFocus={menu.onCloseAutoFocus}>
        <BlockMenuItems editor={editor} find={() => outerBlockPos(editor.state)} onPick={menu.onPick} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
