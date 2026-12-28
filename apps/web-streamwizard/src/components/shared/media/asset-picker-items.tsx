"use client";

import { Folder, Images, type LucideIcon } from "lucide-react";
import { Spinner, cn } from "@repo/ui";
import { MediaThumb } from "@/components/shared/media/media-thumb";
import { SoundPreviewButton } from "@/components/shared/media/sound-preview-button";
import { formatBytes } from "@/lib/format";
import { ALL_MEDIA, countOf, KIND_LABELS } from "@/lib/media/library";
import type { MediaFolder, UserAsset } from "@/types/media";

const PRESSABLE = "cursor-pointer rounded-md text-left outline-none transition-colors hover:bg-accent focus-visible:ring-[3px] focus-visible:ring-ring/50";
const ROW = cn("flex min-h-14 min-w-0 flex-1 items-center gap-3 px-2 py-1.5", PRESSABLE);

function ItemText({ name, details }: { name: string; details: string }) {
  return (
    <span className="min-w-0 flex-1">
      <span className="block truncate text-sm font-medium" title={name}>
        {name}
      </span>
      <span className="block truncate text-xs text-muted-foreground">{details}</span>
    </span>
  );
}

function PlaceRow({ Icon, name, details, onOpen }: { Icon: LucideIcon; name: string; details: string; onOpen: () => void }) {
  return (
    <li className="flex min-w-0">
      <button type="button" onClick={onOpen} className={ROW}>
        <span className="flex size-10 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground">
          <Icon aria-hidden className="size-5" />
        </span>
        <ItemText name={name} details={details} />
      </button>
    </li>
  );
}

interface PickerFoldersProps {
  folders: MediaFolder[];
  /** How many files there are in total, to offer them all together first. */
  total?: number;
  /** Next to each other instead of under each other. */
  grid: boolean;
  detailsOf: (folder: MediaFolder) => string;
  onOpen: (folderId: string) => void;
  className?: string;
}

export function PickerFolders({ folders, total, grid, detailsOf, onOpen, className }: PickerFoldersProps) {
  return (
    <ul aria-label="Folders" className={cn(grid && "mb-3 grid grid-cols-1 min-[420px]:grid-cols-2 sm:grid-cols-3", className)}>
      {total !== undefined && <PlaceRow Icon={Images} name="All media" details={countOf(total, "file")} onOpen={() => onOpen(ALL_MEDIA)} />}
      {folders.map((folder) => (
        <PlaceRow key={folder.id} Icon={Folder} name={folder.name} details={detailsOf(folder)} onOpen={() => onOpen(folder.id)} />
      ))}
    </ul>
  );
}

interface PickerFilesProps {
  files: UserAsset[];
  /** Big pictures, for when the picture is what you choose by. */
  grid: boolean;
  /** Where a file is, when files from more than one folder are listed. */
  placeOf: (file: UserAsset) => string;
  /** The file that is looked at before it is used. */
  checking: string | null;
  onPick: (file: UserAsset) => void;
}

export function PickerFiles({ files, grid, placeOf, checking, onPick }: PickerFilesProps) {
  return (
    <ul aria-label="Files" className={cn(grid && "grid grid-cols-2 gap-1 sm:grid-cols-3")}>
      {files.map((file) => {
        const busy = checking === file.id;
        const size = `${formatBytes(file.size_bytes)}${placeOf(file)}`;
        return (
          <li key={file.id} className={cn("min-w-0", !grid && "flex items-center gap-1")}>
            <button type="button" aria-busy={busy || undefined} onClick={() => onPick(file)} className={grid ? cn("block w-full space-y-1.5 p-2", PRESSABLE) : ROW}>
              <span className="relative block shrink-0">
                <MediaThumb asset={file} large={grid} className={cn(grid && "rounded-md", busy && "opacity-50")} />
                {busy && <Spinner aria-hidden className="absolute inset-0 m-auto" />}
              </span>
              <ItemText name={file.file_name} details={grid ? size : `${KIND_LABELS[file.kind]}, ${size}`} />
            </button>
            {file.kind === "audio" && <SoundPreviewButton url={file.url} variant="ghost" className="size-11 md:size-9" />}
          </li>
        );
      })}
    </ul>
  );
}
