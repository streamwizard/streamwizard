"use client";

import Link from "next/link";
import { Copy, History, MoreHorizontal, Save, Search, Trash2, Undo2 } from "lucide-react";
import {
  Button,
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@repo/ui";
import { MenuShortcut } from "../../menu-shortcut";

interface MoreMenuProps {
  contentId: string;
  /** Something is on its way, or waits for an answer. */
  busy: boolean;
  conflict: boolean;
  readOnly: boolean;
  inTrash: boolean;
  duplicating: boolean;
  /** Whether changes are marked in the text. Null for a post that isn't on the site. */
  marks: boolean | null;
  onMarks: (on: boolean) => void;
  onSaveVersion: () => void;
  onFind: () => void;
  onDuplicate: () => void;
  /** Left out when the draft is what is on the site. */
  onDiscard?: () => void;
  onTrash: () => void;
}

/** What can be done with a post, apart from publishing it. */
export function MoreMenu({ contentId, busy, conflict, readOnly, inTrash, duplicating, marks, ...on }: MoreMenuProps) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon" className="size-11 md:size-9" aria-label="More actions">
          <MoreHorizontal />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-52 max-md:[&>[role=menuitem]]:min-h-11">
        <DropdownMenuItem onSelect={on.onSaveVersion} disabled={busy || conflict || readOnly}>
          <Save aria-hidden />
          Save version <MenuShortcut name="save" />
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={on.onFind} disabled={readOnly}>
          <Search aria-hidden />
          Find and replace <MenuShortcut name="find" />
        </DropdownMenuItem>
        <DropdownMenuItem asChild>
          <Link href={`/content/${contentId}/revisions`}>
            <History aria-hidden />
            Revisions
          </Link>
        </DropdownMenuItem>
        {marks !== null && (
          <DropdownMenuCheckboxItem className="max-md:min-h-11" checked={marks} onCheckedChange={on.onMarks}>
            Mark changes in the text
          </DropdownMenuCheckboxItem>
        )}
        <DropdownMenuItem onSelect={on.onDuplicate} disabled={busy || duplicating || inTrash}>
          <Copy aria-hidden />
          Duplicate
        </DropdownMenuItem>
        {on.onDiscard && (
          <DropdownMenuItem onSelect={on.onDiscard} disabled={busy || conflict || readOnly}>
            <Undo2 aria-hidden />
            Discard changes…
          </DropdownMenuItem>
        )}
        <DropdownMenuSeparator />
        <DropdownMenuItem variant="destructive" onSelect={on.onTrash} disabled={busy || inTrash}>
          <Trash2 aria-hidden />
          Move to trash
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
