"use client";

import { Download, FolderInput, Trash2, X } from "lucide-react";
import { Button, IconButton } from "@repo/ui";
import { useMediaActions } from "@/components/media/media-actions";
import { countOf } from "@/lib/media/library";
import type { UserAsset } from "@/types/media";

interface SelectionBarProps {
  files: UserAsset[];
  /** Null when all of them are selected already. */
  onSelectAll: (() => void) | null;
  onClear: () => void;
}

/** What to do with the selected files. Stays in sight while scrolling. */
export function SelectionBar({ files, onSelectAll, onClear }: SelectionBarProps) {
  const { ask, download } = useMediaActions();
  const what = countOf(files.length, "file");
  return (
    <div
      role="region"
      aria-label="Selected files"
      className="sticky bottom-[calc(1rem+var(--cookie-banner-space,0px))] z-10 mx-auto flex w-full max-w-xl items-center gap-2 rounded-xl border bg-popover p-2 pl-4 text-popover-foreground shadow-lg"
    >
      <p className="mr-auto text-sm font-medium whitespace-nowrap tabular-nums" aria-live="polite">
        {files.length} selected
      </p>
      {onSelectAll && (
        <Button variant="ghost" size="sm" className="h-11 max-sm:hidden md:h-8" onClick={onSelectAll}>
          Select all
        </Button>
      )}
      <Button
        variant="outline"
        size="sm"
        className="h-11 md:h-8"
        onClick={() => ask({ kind: "move", move: { assetIds: files.map((file) => file.id), folderIds: [] }, what })}
      >
        <FolderInput /> <span className="max-sm:sr-only">Move to</span>
      </Button>
      <IconButton variant="ghost" label="Download selected files" onClick={() => download(files)}>
        <Download />
      </IconButton>
      <IconButton variant="ghost" label="Delete selected files" onClick={() => ask({ kind: "delete-files", files })}>
        <Trash2 />
      </IconButton>
      <IconButton variant="ghost" label="Clear selection" onClick={onClear}>
        <X />
      </IconButton>
    </div>
  );
}
