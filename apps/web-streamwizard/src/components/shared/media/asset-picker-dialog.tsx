"use client";

import { useCallback, useEffect, useState, type DragEvent } from "react";
import { Folder } from "lucide-react";
import { Button, Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, Skeleton, cn } from "@repo/ui";
import { toast } from "sonner";
import { listAssets } from "@/actions/media/assets";
import { FolderPath } from "@/components/shared/media/folder-path";
import { StorageUse, UploadLine, UploadRules } from "@/components/shared/media/library-status";
import { MediaEmpty } from "@/components/shared/media/media-empty";
import { MediaThumb } from "@/components/shared/media/media-thumb";
import { MediaToolbar } from "@/components/shared/media/media-toolbar";
import { SoundPreviewButton } from "@/components/shared/media/sound-preview-button";
import { UploadButton } from "@/components/shared/media/upload-button";
import { hasFiles } from "@/hooks/media/use-folder-drop";
import { useMediaUploads } from "@/hooks/media/use-media-uploads";
import { requestOrFail } from "@/lib/actions/guard-request";
import { formatBytes } from "@/lib/format";
import type { AssetKind } from "@/lib/media/asset-mime";
import { folderContents, folderPathName, KIND_LABELS, visibleFiles, visibleFolders, type MediaSort, type MediaType } from "@/lib/media/library";
import { filesFromDrop } from "@/lib/media/media-upload";
import type { AssetListing, MediaFolder, MediaResult, UserAsset } from "@/types/media";

interface AssetPickerDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSelect: (asset: UserAsset) => void;
  kindFilter?: AssetKind[];
  title?: string;
}

// Media-library picker: browse (or upload) an asset and hand its CDN URL back.
// Used by the widget editor and overlay inspector for image/audio/video fields.
export function AssetPickerDialog({ open, onOpenChange, onSelect, kindFilter, title }: AssetPickerDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="h-[85svh] grid-rows-[auto_minmax(0,1fr)] sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>{title ?? "Pick a file"}</DialogTitle>
          <DialogDescription className="sr-only">Choose one of your files, or upload a new one.</DialogDescription>
        </DialogHeader>
        <AssetPickerBody
          kindFilter={kindFilter}
          onSelect={(asset) => {
            onSelect(asset);
            onOpenChange(false);
          }}
        />
      </DialogContent>
    </Dialog>
  );
}

const failed = (error: string): MediaResult => ({ data: null, error });

// Mounts with the dialog content, so the listing is loaded again on every
// open. A copy kept across opens goes stale: it misses files uploaded during
// an earlier open, in another picker, or on the Media page.
function AssetPickerBody({ onSelect, kindFilter }: Pick<AssetPickerDialogProps, "onSelect" | "kindFilter">) {
  const [listing, setListing] = useState<AssetListing | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    void requestOrFail(listAssets, failed).then(({ data }) => {
      if (cancelled) return;
      setListing(data);
      setLoading(false);
    });
    return () => {
      cancelled = true;
    };
  }, [attempt]);

  if (loading) return <PickerSkeleton />;
  if (!listing) {
    return (
      <div role="alert" className="flex flex-col items-start gap-4 text-sm">
        <p>Couldn&apos;t load your media. Your files are still there.</p>
        <Button
          variant="outline"
          className="h-11 md:h-9"
          onClick={() => {
            setLoading(true);
            setAttempt((n) => n + 1);
          }}
        >
          Try again
        </Button>
      </div>
    );
  }
  return <AssetPicker listing={listing} onListing={setListing} kindFilter={kindFilter} onSelect={onSelect} />;
}

function PickerSkeleton() {
  return (
    <div className="space-y-4" aria-busy aria-label="Loading your files">
      <Skeleton className="h-11 w-full md:h-9" />
      {Array.from({ length: 5 }, (_, i) => (
        <Skeleton key={i} className="h-14 w-full" />
      ))}
    </div>
  );
}

const ROW =
  "flex min-h-14 min-w-0 flex-1 cursor-pointer items-center gap-3 rounded-md px-2 py-1.5 text-left outline-none transition-colors hover:bg-accent focus-visible:ring-[3px] focus-visible:ring-ring/50";

function RowText({ name, details }: { name: string; details: string }) {
  return (
    <span className="min-w-0 flex-1">
      <span className="block truncate text-sm font-medium" title={name}>
        {name}
      </span>
      <span className="block truncate text-xs text-muted-foreground">{details}</span>
    </span>
  );
}

interface AssetPickerProps {
  listing: AssetListing;
  onListing: (listing: AssetListing) => void;
  onSelect: (asset: UserAsset) => void;
  kindFilter?: AssetKind[];
}

export function AssetPicker({ listing, onListing, onSelect, kindFilter }: AssetPickerProps) {
  const [openFolder, setOpenFolder] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [type, setType] = useState<MediaType>("all");
  const [sort, setSort] = useState<MediaSort>("newest");
  const [filesOver, setFilesOver] = useState(false);
  const { progress, upload } = useMediaUploads(onListing);

  // Only what can be picked here, so a folder's count is what you find in it.
  const library = { ...listing, files: listing.files.filter((file) => !kindFilter || kindFilter.includes(file.kind)) };
  const folderId = listing.folders.some((folder) => folder.id === openFolder) ? openFolder : null;
  const view = { folderId, query, type, sort };
  const files = visibleFiles(library, view);
  const folders = visibleFolders(library.folders, view);
  const searching = query.trim() !== "";

  const goTo = useCallback((id: string | null) => {
    setQuery("");
    setType("all");
    setOpenFolder(id);
  }, []);

  const placeOf = (parentId: string | null) => {
    const place = searching || type !== "all" ? folderPathName(library.folders, parentId) : "";
    return place && ` in ${place}`;
  };

  const drop = (event: DragEvent) => {
    if (!hasFiles(event)) return;
    event.preventDefault();
    setFilesOver(false);
    void filesFromDrop(event.dataTransfer).then(
      (picked) => upload(picked, folderId),
      () => toast.error("Your browser couldn't read that. Try the upload button."),
    );
  };

  return (
    <div
      className={cn("flex min-h-0 min-w-0 flex-col gap-3 rounded-md", filesOver && "ring-2 ring-ring ring-offset-4 ring-offset-background")}
      onDragOver={(event) => {
        if (!hasFiles(event)) return;
        event.preventDefault();
        setFilesOver(true);
      }}
      onDragLeave={(event) => !event.currentTarget.contains(event.relatedTarget as Node | null) && setFilesOver(false)}
      onDrop={drop}
    >
      <MediaToolbar
        query={query}
        onQuery={setQuery}
        type={type}
        onType={kindFilter ? undefined : setType}
        sort={sort}
        onSort={setSort}
      >
        <UploadButton variant="outline" onPick={(picked) => upload(picked, folderId)} />
      </MediaToolbar>
      <div className="flex flex-wrap items-center justify-between gap-x-4">
        {searching ? (
          <h3 className="flex h-11 items-center text-sm font-medium md:h-8">Results from all folders</h3>
        ) : (
          <FolderPath folders={library.folders} folderId={folderId} onOpen={goTo} />
        )}
        <StorageUse listing={listing} />
      </div>
      {progress && <UploadLine progress={progress} />}
      <div className="-mx-1 min-h-0 flex-1 overflow-y-auto px-1 py-1">
        {folders.length > 0 && (
          <ul aria-label="Folders">
            {folders.map((folder: MediaFolder) => (
              <li key={folder.id} className="flex">
                <button type="button" onClick={() => goTo(folder.id)} className={ROW}>
                  <span className="flex size-10 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground">
                    <Folder aria-hidden className="size-5" />
                  </span>
                  <RowText name={folder.name} details={folderContents(library, folder.id) + placeOf(folder.parent_folder_id)} />
                </button>
              </li>
            ))}
          </ul>
        )}
        {files.length > 0 && (
          <ul aria-label="Files">
            {files.map((file) => (
              <li key={file.id} className="flex items-center gap-1">
                <button type="button" onClick={() => onSelect(file)} className={ROW}>
                  <MediaThumb asset={file} />
                  <RowText name={file.file_name} details={`${KIND_LABELS[file.kind]}, ${formatBytes(file.size_bytes)}${placeOf(file.folder_id)}`} />
                </button>
                {file.kind === "audio" && <SoundPreviewButton url={file.url} variant="ghost" className="size-11 md:size-9" />}
              </li>
            ))}
          </ul>
        )}
        {files.length === 0 && folders.length === 0 && !progress && (
          <MediaEmpty
            view={view}
            nothingYet={library.files.length === 0 && library.folders.length === 0}
            hasFolders={false}
            onReset={() => (searching ? setQuery("") : setType("all"))}
          />
        )}
      </div>
      <UploadRules fonts={!kindFilter || kindFilter.includes("font")} />
    </div>
  );
}
