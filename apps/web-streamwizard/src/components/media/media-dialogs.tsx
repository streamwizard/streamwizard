"use client";

import { toast } from "sonner";
import { DeleteDialog } from "@/components/media/delete-dialog";
import type { MediaDialog } from "@/components/media/media-actions";
import { MoveDialog } from "@/components/media/move-dialog";
import { NameDialog } from "@/components/media/name-dialog";
import type { useMediaLibrary } from "@/hooks/media/use-media-library";
import { countOf, withoutExtension, type MediaMove } from "@/lib/media/library";
import type { AssetListing } from "@/types/media";

interface MediaDialogsProps {
  dialog: MediaDialog | null;
  library: ReturnType<typeof useMediaLibrary>;
  listing: AssetListing;
  onMove: (move: MediaMove, what: string, targetId: string | null) => void;
  onFolderDeleted: (folderId: string) => void;
  onClose: () => void;
}

/** The window for what a menu asked for. */
export function MediaDialogs({ dialog, library, listing, onMove, onFolderDeleted, onClose }: MediaDialogsProps) {
  const tell = (error: string | null, done: string) => {
    if (error) toast.error(error);
    else toast.success(done);
  };

  switch (dialog?.kind) {
    case undefined:
      return null;
    case "new-folder":
      return (
        <NameDialog
          title="New folder"
          description={dialog.assetIds ? "The file goes right into it, and keeps working." : "Files keep working wherever you put them."}
          action={dialog.assetIds ? "Create and move" : "Create folder"}
          onSave={(name) => library.createFolder(name, dialog.parentId, dialog.assetIds)}
          onClose={onClose}
        />
      );
    case "rename-folder":
      return (
        <NameDialog
          title="Rename folder"
          description="What is in it stays the same."
          initial={dialog.folder.name}
          action="Rename"
          onSave={(name) => library.renameFolder(dialog.folder.id, name)}
          onClose={onClose}
        />
      );
    case "rename-file":
      return (
        <NameDialog
          title="Rename file"
          description="Only the name you see here changes. Everything that uses the file keeps working."
          initial={withoutExtension(dialog.file.file_name)}
          action="Rename"
          onSave={(name) => library.renameFile(dialog.file.id, name)}
          onClose={onClose}
        />
      );
    case "move":
      return (
        <MoveDialog
          library={listing}
          move={dialog.move}
          what={dialog.what}
          onMove={(targetId) => {
            onMove(dialog.move, dialog.what, targetId);
            onClose();
          }}
          onClose={onClose}
        />
      );
    case "delete-folder":
      return (
        <DeleteDialog
          title={`Delete the folder ${dialog.folder.name}?`}
          description="Your files are safe: everything in it moves up one level."
          action="Delete folder"
          onDelete={async () => {
            const error = await library.deleteFolder(dialog.folder.id);
            if (!error) onFolderDeleted(dialog.folder.id);
            tell(error, "Folder deleted");
          }}
          onClose={onClose}
        />
      );
    case "delete-files": {
      const [first] = dialog.files;
      const one = dialog.files.length === 1;
      return (
        <DeleteDialog
          title={one && first ? `Delete ${first.file_name}?` : `Delete ${countOf(dialog.files.length, "file")}?`}
          description={`Overlays, workflows and Discord messages that use ${one ? "it" : "them"} will lose ${one ? "it" : "them"}. This can't be undone.`}
          action={one ? "Delete file" : "Delete files"}
          onDelete={async () => tell(await library.deleteFiles(dialog.files.map((file) => file.id)), one ? "File deleted" : "Files deleted")}
          onClose={onClose}
        />
      );
    }
  }
}
