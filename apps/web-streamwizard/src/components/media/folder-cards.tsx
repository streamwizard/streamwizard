"use client";

import { useDraggable } from "@dnd-kit/core";
import { Folder } from "lucide-react";
import { Card, cn } from "@repo/ui";
import { useMediaActions } from "@/components/media/media-actions";
import { MEDIA_GRID } from "@/components/media/media-files";
import { FolderMenu } from "@/components/media/media-menus";
import { useFolderDrop } from "@/hooks/media/use-folder-drop";
import { folderContents, folderPathName } from "@/lib/media/library";
import type { AssetListing, MediaFolder } from "@/types/media";

function FolderCard({ folder, library, showPlace }: { folder: MediaFolder; library: AssetListing; showPlace: boolean }) {
  const { openFolder } = useMediaActions();
  const { attach, over, fileDrop } = useFolderDrop("card", folder.id);
  const { setNodeRef, listeners, isDragging } = useDraggable({ id: `card:${folder.id}`, data: { folderId: folder.id } });
  const details = showPlace ? `In ${folderPathName(library.folders, folder.parent_folder_id) || "Media"}` : folderContents(library, folder.id);
  return (
    <Card
      ref={(el) => {
        attach(el);
        setNodeRef(el);
      }}
      {...listeners}
      {...fileDrop}
      className={cn(
        "flex-row items-center gap-0 py-1 pr-1 transition-colors",
        over && "bg-accent ring-2 ring-ring",
        isDragging && "opacity-50",
      )}
    >
      <button
        type="button"
        onClick={() => openFolder(folder.id)}
        className="flex min-w-0 flex-1 cursor-pointer items-center gap-3 rounded-lg py-2 pl-4 text-left outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
      >
        <Folder aria-hidden className="size-5 shrink-0 text-muted-foreground" />
        <span className="min-w-0">
          <span className="block truncate text-sm font-medium" title={folder.name}>
            {folder.name}
          </span>
          <span className="block truncate text-xs text-muted-foreground">
            {details}
          </span>
        </span>
      </button>
      <FolderMenu folder={folder} />
    </Card>
  );
}

/** The folders here, to go into and to drop on. */
export function FolderCards({
  folders,
  library,
  showPlace,
  className,
}: {
  folders: MediaFolder[];
  library: AssetListing;
  /** For a search, which finds folders from everywhere. */
  showPlace: boolean;
  className?: string;
}) {
  if (folders.length === 0) return null;
  return (
    <ul aria-label="Folders" className={cn(MEDIA_GRID, className)}>
      {folders.map((folder) => (
        <li key={folder.id} className="min-w-0">
          <FolderCard folder={folder} library={library} showPlace={showPlace} />
        </li>
      ))}
    </ul>
  );
}
