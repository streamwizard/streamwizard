"use client";

import { Folder, ImageIcon } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@repo/ui";
import { canMove, subfolders, type MediaMove } from "@/lib/media/library";
import type { AssetListing, MediaFolder } from "@/types/media";

interface MoveDialogProps {
  library: AssetListing;
  move: MediaMove;
  /** "ding.mp3", "3 files". */
  what: string;
  onMove: (targetId: string | null) => void;
  onClose: () => void;
}

interface Place {
  folder: MediaFolder | null;
  depth: number;
}

/** Every folder in the order of the tree. */
function places(folders: MediaFolder[], parentId: string | null = null, depth = 1): Place[] {
  return subfolders(folders, parentId).flatMap((folder) => [{ folder, depth }, ...places(folders, folder.id, depth + 1)]);
}

/** Deeper folders are shown at this depth, so a name keeps room on a phone. */
const DEEPEST_SHOWN = 5;

/** Moving without dragging, for a phone or the keyboard. Picking a folder moves right away. */
export function MoveDialog({ library, move, what, onMove, onClose }: MoveDialogProps) {
  const all: Place[] = [{ folder: null, depth: 0 }, ...places(library.folders)];
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[80svh] grid-rows-[auto_minmax(0,1fr)]">
        <DialogHeader>
          <DialogTitle className="pr-6 [overflow-wrap:anywhere]">Move {what}</DialogTitle>
          <DialogDescription>Pick the folder it goes to.</DialogDescription>
        </DialogHeader>
        <ul className="-mx-2 overflow-y-auto px-2 py-1">
          {all.map(({ folder, depth }) => {
            const id = folder?.id ?? null;
            const Icon = folder ? Folder : ImageIcon;
            return (
              <li key={id ?? "top"}>
                <button
                  type="button"
                  disabled={!canMove(library, move, id)}
                  onClick={() => onMove(id)}
                  style={{ paddingLeft: `${0.5 + Math.min(depth, DEEPEST_SHOWN) * 1.25}rem` }}
                  className="flex h-11 w-full cursor-pointer items-center gap-2 rounded-md pr-2 text-left text-sm outline-none hover:bg-accent focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-50 md:h-9"
                >
                  <Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                  <span className="truncate">{folder?.name ?? "Media"}</span>
                </button>
              </li>
            );
          })}
        </ul>
      </DialogContent>
    </Dialog>
  );
}
