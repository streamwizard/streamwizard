"use client";

import { useRef, type ReactNode } from "react";
import { Copy, Download, Eye, FolderInput, FolderPlus, MoreVertical, Pencil, Trash2 } from "lucide-react";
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

interface ActionsMenuProps {
  name: string;
  /** Runs once the menu is gone, and then keeps the focus. For what puts the cursor in a field on the page. */
  onClosed?: () => boolean;
  children: ReactNode;
}

function ActionsMenu({ name, onClosed, children }: ActionsMenuProps) {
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
      <DropdownMenuContent
        align="end"
        onMouseDown={(event) => event.stopPropagation()}
        onCloseAutoFocus={(event) => {
          if (onClosed?.()) event.preventDefault();
        }}
      >
        {children}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function FileMenu({ file }: { file: UserAsset }) {
  const { ask, preview, copyUrl, download } = useMediaActions();
  return (
    <ActionsMenu name={file.file_name}>
      <DropdownMenuItem onSelect={() => preview(file)}>
        <Eye /> Preview
      </DropdownMenuItem>
      <DropdownMenuItem onSelect={() => download([file])}>
        <Download /> Download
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
      <DropdownMenuItem onSelect={() => ask({ kind: "new-folder", parentId: file.folder_id, assetIds: [file.id] })}>
        <FolderPlus /> Move to new folder
      </DropdownMenuItem>
      <DropdownMenuSeparator />
      <DropdownMenuItem variant="destructive" onSelect={() => ask({ kind: "delete-files", files: [file] })}>
        <Trash2 /> Delete
      </DropdownMenuItem>
    </ActionsMenu>
  );
}

interface FolderMenuProps {
  folder: MediaFolder;
  /** Asks for the name of a new folder in its own place instead of in a window. */
  onNewFolder?: () => void;
}

export function FolderMenu({ folder, onNewFolder }: FolderMenuProps) {
  const { ask } = useMediaActions();
  const naming = useRef(false);

  const startNaming = () => {
    if (!naming.current) return false;
    naming.current = false;
    onNewFolder?.();
    return true;
  };
  return (
    <ActionsMenu name={folder.name} onClosed={startNaming}>
      <DropdownMenuItem
        onSelect={() => {
          if (onNewFolder) naming.current = true;
          else ask({ kind: "new-folder", parentId: folder.id });
        }}
      >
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
