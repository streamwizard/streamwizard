"use client";

import { useDraggable } from "@dnd-kit/core";
import { Folder, Images, type LucideIcon } from "lucide-react";
import { Card, cn } from "@repo/ui";
import { useMediaActions } from "@/components/media/media-actions";
import { MEDIA_GRID } from "@/components/media/media-files";
import { FolderMenu } from "@/components/media/media-menus";
import { useFolderDrop } from "@/hooks/media/use-folder-drop";
import { ALL_MEDIA, countOf, folderContents, folderPathName, TOP_FOLDER } from "@/lib/media/library";
import type { AssetListing, MediaFolder } from "@/types/media";

const CARD = "flex-row items-center gap-0 py-1 pr-1 transition-colors";

function CardOpener({ Icon, name, details, onOpen }: { Icon: LucideIcon; name: string; details: string; onOpen: () => void }) {
  return (
    <button
      type="button"
      onClick={onOpen}
      className="flex min-w-0 flex-1 cursor-pointer items-center gap-3 rounded-lg py-2 pl-4 text-left outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
    >
      <Icon aria-hidden className="size-5 shrink-0 text-muted-foreground" />
      <span className="min-w-0">
        <span className="block truncate text-sm font-medium" title={name}>
          {name}
        </span>
        <span className="block truncate text-xs text-muted-foreground">{details}</span>
      </span>
    </button>
  );
}

function FolderCard({ folder, library, found }: { folder: MediaFolder; library: AssetListing; found: boolean }) {
  const { openFolder } = useMediaActions();
  const { attach, over, fileDrop } = useFolderDrop("card", folder.id);
  const { setNodeRef, listeners, isDragging } = useDraggable({ id: `card:${folder.id}`, data: { folderId: folder.id } });
  const details = found ? `In ${folderPathName(library.folders, folder.parent_folder_id) || TOP_FOLDER}` : folderContents(library, folder.id);
  return (
    <Card
      ref={(el) => {
        attach(el);
        setNodeRef(el);
      }}
      {...listeners}
      {...fileDrop}
      className={cn(
        CARD,
        over && "bg-accent ring-2 ring-ring",
        isDragging && "opacity-50",
      )}
    >
      <CardOpener Icon={Folder} name={folder.name} details={details} onOpen={() => openFolder(folder.id)} />
      <FolderMenu folder={folder} />
    </Card>
  );
}

/** The folders here, to go into and to drop on. */
export function FolderCards({
  folders,
  library,
  found,
  withAll,
  className,
}: {
  folders: MediaFolder[];
  library: AssetListing;
  /** By a search, which finds folders from everywhere. */
  found: boolean;
  /** Offers all files together first. */
  withAll: boolean;
  className?: string;
}) {
  const { openFolder } = useMediaActions();
  if (folders.length === 0) return null;
  return (
    <ul aria-label="Folders" className={cn(MEDIA_GRID, className)}>
      {withAll && (
        <li className="min-w-0">
          <Card className={CARD}>
            <CardOpener Icon={Images} name="All media" details={countOf(library.files.length, "file")} onOpen={() => openFolder(ALL_MEDIA)} />
          </Card>
        </li>
      )}
      {folders.map((folder) => (
        <li key={folder.id} className="min-w-0">
          <FolderCard folder={folder} library={library} found={found} />
        </li>
      ))}
    </ul>
  );
}
