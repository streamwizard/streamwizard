"use client";

import { useState, type ReactNode } from "react";
import {
  DndContext,
  DragOverlay,
  MouseSensor,
  pointerWithin,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import { snapCenterToCursor } from "@dnd-kit/modifiers";
import { File, Files, Folder } from "lucide-react";
import { FolderDropContext, type FolderDrops } from "@/hooks/media/use-folder-drop";
import { canMove, countOf, type MediaMove } from "@/lib/media/library";
import type { AssetListing } from "@/types/media";

interface MediaDragProps {
  library: AssetListing;
  selected: ReadonlySet<string>;
  onMove: (move: MediaMove, what: string, targetId: string | null) => void;
  onFiles: FolderDrops["onFiles"];
  children: ReactNode;
}

interface Dragged {
  move: MediaMove;
  what: string;
}

/**
 * Dragging files and folders onto folders, with the mouse. On a phone a finger
 * scrolls, and with the keyboard "Move to" in the menu does the same.
 */
export function MediaDrag({ library, selected, onMove, onFiles, children }: MediaDragProps) {
  const [dragged, setDragged] = useState<Dragged | null>(null);
  const sensors = useSensors(useSensor(MouseSensor, { activationConstraint: { distance: 6 } }));

  const start = ({ active }: DragStartEvent) => {
    const { assetId, folderId } = (active.data.current ?? {}) as { assetId?: string; folderId?: string };
    if (folderId) {
      const folder = library.folders.find((one) => one.id === folderId);
      setDragged({ move: { assetIds: [], folderIds: [folderId] }, what: folder?.name ?? "Folder" });
    } else if (assetId) {
      // A selected file takes the rest of the selection along.
      const assetIds = selected.has(assetId) ? [...selected] : [assetId];
      const file = library.files.find((one) => one.id === assetId);
      setDragged({ move: { assetIds, folderIds: [] }, what: assetIds.length > 1 ? countOf(assetIds.length, "file") : (file?.file_name ?? "File") });
    }
  };

  const end = ({ over }: DragEndEvent) => {
    setDragged(null);
    if (!over || !dragged) return;
    const targetId = (over.data.current as { folderId: string | null }).folderId;
    if (canMove(library, dragged.move, targetId)) onMove(dragged.move, dragged.what, targetId);
  };

  const Icon = !dragged || dragged.move.folderIds.length > 0 ? Folder : dragged.move.assetIds.length > 1 ? Files : File;
  return (
    <FolderDropContext value={{ accepts: (folderId) => dragged !== null && canMove(library, dragged.move, folderId), onFiles }}>
      <DndContext
        id="media"
        sensors={sensors}
        collisionDetection={pointerWithin}
        onDragStart={start}
        onDragEnd={end}
        onDragCancel={() => setDragged(null)}
      >
        {children}
        <DragOverlay dropAnimation={null} modifiers={[snapCenterToCursor]}>
          {dragged && (
            // Under the pointer, so the folder's name stays readable.
            <div className="mx-auto flex w-fit max-w-56 translate-x-1/2 translate-y-full items-center gap-2 rounded-md border bg-popover px-3 py-2 text-sm font-medium text-popover-foreground shadow-lg">
              <Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
              <span className="truncate">{dragged.what}</span>
            </div>
          )}
        </DragOverlay>
      </DndContext>
    </FolderDropContext>
  );
}
