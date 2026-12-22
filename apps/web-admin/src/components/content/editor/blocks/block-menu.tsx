"use client";

import { Fragment, useId, useState } from "react";
import type { Editor } from "@tiptap/react";
import { ArrowDown, ArrowUp, Copy, Trash2, type LucideIcon } from "lucide-react";
import {
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
} from "@repo/ui";
import { useLocked } from "@/components/content/editor/lockable";
import { BLOCK_SHORTCUTS, NO_BLOCK, blockPlace, runBlockAction, type BlockAction } from "./block-actions";

const ITEMS: { action: BlockAction; label: string; icon: LucideIcon }[] = [
  { action: "moveUp", label: "Move up", icon: ArrowUp },
  { action: "moveDown", label: "Move down", icon: ArrowDown },
  { action: "duplicate", label: "Duplicate", icon: Copy },
  { action: "delete", label: "Delete", icon: Trash2 },
];

/** What the menu for a block has in it, from the grip and from the toolbar. */
export function BlockMenuItems({
  editor,
  find,
  onPick,
}: {
  editor: Editor;
  /** Where the block starts, asked when the menu opens. Null when it isn't one block. */
  find: () => number | null;
  onPick?: () => void;
}) {
  const locked = useLocked();
  const labelId = useId();
  const [pos] = useState(find);
  const [place] = useState(() => blockPlace(editor, pos));
  return (
    <DropdownMenuGroup aria-labelledby={labelId}>
      {/* With the caret in a table or a list it's the whole one that moves or goes. */}
      <DropdownMenuLabel id={labelId}>{place?.name ?? NO_BLOCK}</DropdownMenuLabel>
      {ITEMS.map(({ action, label, icon: Icon }) => (
        <Fragment key={action}>
          {action === "delete" && <DropdownMenuSeparator />}
          <DropdownMenuItem
            variant={action === "delete" ? "destructive" : "default"}
            className="min-h-11 md:min-h-8"
            disabled={locked || !place || place.cannot.has(action)}
            onSelect={() => {
              onPick?.();
              runBlockAction(editor, action, pos);
            }}
          >
            <Icon aria-hidden />
            {label}{" "}
            <DropdownMenuShortcut className="max-md:hidden">{BLOCK_SHORTCUTS[action]}</DropdownMenuShortcut>
          </DropdownMenuItem>
        </Fragment>
      ))}
    </DropdownMenuGroup>
  );
}
