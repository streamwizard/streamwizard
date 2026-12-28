"use client";

import type { ReactNode } from "react";
import { Copy, Eye, FolderInput, FolderPlus, MoreVertical, Pencil, Trash2 } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  IconButton,
} from "@repo/ui";
import { useMediaActions } from "@/components/media/media-actions";
import type { MediaFolder, UserAsset } from "@/types/media";

function ActionsMenu({ name, children }: { name: string; children: ReactNode }) {
  return (
    // Not modal: most items open a window, which would keep the menu's block on
    // clicks and leave the page dead once it closes.
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <IconButton variant="ghost" label={`Actions for ${name}`} className="shrink-0">
          <MoreVertical />
        </IconButton>
      </DropdownMenuTrigger>
      {/* React sends its events on to the card, which would start a drag. */}
      <DropdownMenuContent align="end" onMouseDown={(event) => event.stopPropagation()}>
        {children}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function FileMenu({ file }: { file: UserAsset }) {
  const { ask, preview, copyUrl } = useMediaActions();
  return (
    <ActionsMenu name={file.file_name}>
      <DropdownMenuItem onSelect={() => preview(file)}>
        <Eye /> Preview
      </DropdownMenuItem>
      <DropdownMenuItem onSelect={() => copyUrl(file)}>
        <Copy /> Copy URL
      </DropdownMenuItem>
      <DropdownMenuItem onSelect={() => ask({ kind: "rename-file", file })}>
        <Pencil /> Rename
      </DropdownMenuItem>
      <DropdownMenuItem onSelect={() => ask({ kind: "move", move: { assetIds: [file.id], folderIds: [] }, what: file.file_name })}>
        <FolderInput /> Move to
      </DropdownMenuItem>
      <DropdownMenuSeparator />
      <DropdownMenuItem variant="destructive" onSelect={() => ask({ kind: "delete-files", files: [file] })}>
        <Trash2 /> Delete
      </DropdownMenuItem>
    </ActionsMenu>
  );
}

export function FolderMenu({ folder }: { folder: MediaFolder }) {
  const { ask } = useMediaActions();
  return (
    <ActionsMenu name={folder.name}>
      <DropdownMenuItem onSelect={() => ask({ kind: "new-folder", parentId: folder.id })}>
        <FolderPlus /> New folder inside
      </DropdownMenuItem>
      <DropdownMenuItem onSelect={() => ask({ kind: "rename-folder", folder })}>
        <Pencil /> Rename
      </DropdownMenuItem>
      <DropdownMenuItem onSelect={() => ask({ kind: "move", move: { assetIds: [], folderIds: [folder.id] }, what: folder.name })}>
        <FolderInput /> Move to
      </DropdownMenuItem>
      <DropdownMenuSeparator />
      <DropdownMenuItem variant="destructive" onSelect={() => ask({ kind: "delete-folder", folder })}>
        <Trash2 /> Delete
      </DropdownMenuItem>
    </ActionsMenu>
  );
}
