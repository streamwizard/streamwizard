"use client";

import { useDraggable } from "@dnd-kit/core";
import { Card, Checkbox, cn } from "@repo/ui";
import { useMediaActions } from "@/components/media/media-actions";
import { FileMenu } from "@/components/media/media-menus";
import { MediaThumb } from "@/components/shared/media/media-thumb";
import { SoundPreviewButton } from "@/components/shared/media/sound-preview-button";
import { formatBytes, formatDate } from "@/lib/format";
import { KIND_LABELS } from "@/lib/media/library";
import type { MediaDisplay } from "@/lib/media/library-preferences";
import type { UserAsset } from "@/types/media";

/** Folders and files use the same columns, so they line up. */
export const MEDIA_GRID = "grid grid-cols-1 gap-4 min-[420px]:grid-cols-2 md:grid-cols-[repeat(auto-fill,minmax(13rem,1fr))]";

interface FileProps {
  file: UserAsset;
  selected: boolean;
  /** Where it is, when files from more than one folder are listed. */
  place: string;
}

function SelectBox({ file, selected }: { file: UserAsset; selected: boolean }) {
  const { toggleSelected } = useMediaActions();
  return (
    // The whole square takes the tap, not only the small box.
    <label className="flex size-11 shrink-0 cursor-pointer items-center justify-center md:size-8">
      <Checkbox checked={selected} onCheckedChange={() => toggleSelected(file.id)} aria-label={`Select ${file.file_name}`} />
    </label>
  );
}

function useFileDrag(file: UserAsset) {
  return useDraggable({ id: `file:${file.id}`, data: { assetId: file.id } });
}

const OPENS = "cursor-pointer text-left outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50";

function FileCard({ file, selected, place }: FileProps) {
  const { preview } = useMediaActions();
  const { setNodeRef, listeners, isDragging } = useFileDrag(file);
  return (
    <Card
      ref={setNodeRef}
      {...listeners}
      className={cn("gap-0 overflow-hidden py-0", selected && "ring-2 ring-ring", isDragging && "opacity-50")}
    >
      <div className="relative">
        <button type="button" onClick={() => preview(file)} aria-label={`Preview ${file.file_name}`} className={cn("block w-full", OPENS)}>
          <MediaThumb asset={file} large />
        </button>
        {file.kind === "audio" && <SoundPreviewButton url={file.url} className="absolute right-2 bottom-2 size-11 md:size-9" />}
      </div>
      <div className="flex items-center p-1">
        <SelectBox file={file} selected={selected} />
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium" title={file.file_name}>
            {file.file_name}
          </p>
          <p className="truncate text-xs text-muted-foreground">
            {formatBytes(file.size_bytes)}
            {place && ` in ${place}`}
          </p>
        </div>
        <FileMenu file={file} />
      </div>
    </Card>
  );
}

function FileRow({ file, selected, place }: FileProps) {
  const { preview } = useMediaActions();
  const { setNodeRef, listeners, isDragging } = useFileDrag(file);
  return (
    <div
      ref={setNodeRef}
      {...listeners}
      className={cn("flex items-center gap-1 rounded-md py-1 pr-1", selected && "bg-accent", isDragging && "opacity-50")}
    >
      <SelectBox file={file} selected={selected} />
      <button type="button" onClick={() => preview(file)} className={cn("flex min-w-0 flex-1 items-center gap-3 rounded-md", OPENS)}>
        <MediaThumb asset={file} />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-medium" title={file.file_name}>
            {file.file_name}
          </span>
          <span className="block truncate text-xs text-muted-foreground">
            {KIND_LABELS[file.kind]}, {formatBytes(file.size_bytes)}
            {place && ` in ${place}`}
          </span>
        </span>
        <span className="hidden shrink-0 px-2 text-xs text-muted-foreground tabular-nums sm:block" suppressHydrationWarning>
          {formatDate(file.created_at)}
        </span>
      </button>
      {file.kind === "audio" && <SoundPreviewButton url={file.url} variant="ghost" className="size-11 md:size-8" />}
      <FileMenu file={file} />
    </div>
  );
}

interface MediaFilesProps {
  files: UserAsset[];
  display: MediaDisplay;
  selected: ReadonlySet<string>;
  placeOf: (file: UserAsset) => string;
}

export function MediaFiles({ files, display, selected, placeOf }: MediaFilesProps) {
  const File = display === "grid" ? FileCard : FileRow;
  return (
    <ul
      aria-label="Files"
      className={display === "grid" ? MEDIA_GRID : "divide-y"}
    >
      {files.map((file) => (
        <li key={file.id} className="min-w-0">
          <File file={file} selected={selected.has(file.id)} place={placeOf(file)} />
        </li>
      ))}
    </ul>
  );
}
