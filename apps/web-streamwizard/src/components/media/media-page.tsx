"use client";

import { useState, useSyncExternalStore, type ReactNode } from "react";
import { useSearchParams } from "next/navigation";
import { FolderPlus, LayoutGrid, List, PanelLeft, PanelTop, Upload } from "lucide-react";
import { toast } from "sonner";
import { Button, IconButton, Spinner, cn } from "@repo/ui";
import { FolderCards } from "@/components/media/folder-cards";
import { FolderTree } from "@/components/shared/media/folder-tree";
import { MediaActionsProvider, type MediaActions, type MediaDialog } from "@/components/media/media-actions";
import { MediaDialogs } from "@/components/media/media-dialogs";
import { MediaDrag } from "@/components/media/media-drag";
import { MediaFiles } from "@/components/media/media-files";
import { FolderMenu } from "@/components/media/media-menus";
import { SelectionBar } from "@/components/media/selection-bar";
import { FolderPath } from "@/components/shared/media/folder-path";
import { StorageUse, UploadLine, UploadRules } from "@/components/shared/media/library-status";
import { MediaEmpty } from "@/components/shared/media/media-empty";
import { MediaPreviewDialog } from "@/components/shared/media/media-preview-dialog";
import { MediaToolbar } from "@/components/shared/media/media-toolbar";
import { UploadButton } from "@/components/shared/media/upload-button";
import { useMediaLibrary } from "@/hooks/media/use-media-library";
import { useMediaUploads } from "@/hooks/media/use-media-uploads";
import { usePageFileDrop } from "@/hooks/media/use-page-file-drop";
import { useReturnFocus } from "@/hooks/media/use-return-focus";
import { useActionTransition } from "@/hooks/use-action-transition";
import { downloadMedia } from "@/lib/media/download-media";
import { ALL_MEDIA, folderForNew, folderPathName, TOP_FOLDER, visibleFiles, visibleFolders, type MediaMove, type MediaType } from "@/lib/media/library";
import { mediaDisplay, mediaLayout, mediaSort } from "@/lib/media/library-preferences";
import { filesFromDrop, type PickedFile } from "@/lib/media/media-upload";
import type { AssetListing, UserAsset } from "@/types/media";

const FOLDER_PARAM = "folder";

/** The open folder is in the address, so Back goes back and a reload stays. The page doesn't load again for it. */
function goToFolder(folderId: string | null) {
  const url = new URL(window.location.href);
  if (folderId) url.searchParams.set(FOLDER_PARAM, folderId);
  else url.searchParams.delete(FOLDER_PARAM);
  window.history.pushState(null, "", url);
}

function PageHeader({ children }: { children?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-4">
      <div className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight">Media</h1>
        <p className="text-sm text-muted-foreground">Upload once, use it in any overlay, workflow or Discord message.</p>
      </div>
      {children && <div className="flex flex-wrap gap-2">{children}</div>}
    </div>
  );
}

export function MediaPage({ initialListing }: { initialListing: AssetListing | null }) {
  const library = useMediaLibrary(initialListing);
  const { listing } = library;
  const [retrying, retry] = useActionTransition();

  if (!listing) {
    return (
      <div className="space-y-6">
        <PageHeader />
        <div role="alert" className="flex flex-col items-start gap-4 text-sm">
          <p>Couldn&apos;t load your media. Your files are still there.</p>
          <Button
            variant="outline"
            className="h-11 md:h-9"
            disabled={retrying}
            onClick={() =>
              retry(async () => {
                const error = await library.reload();
                if (error) toast.error(error);
              })
            }
          >
            {retrying && <Spinner aria-hidden />}
            Try again
          </Button>
        </div>
      </div>
    );
  }
  return <Library library={library} listing={listing} />;
}

function Library({ library, listing }: { library: ReturnType<typeof useMediaLibrary>; listing: AssetListing }) {
  const layout = useSyncExternalStore(mediaLayout.subscribe, mediaLayout.read, () => "sidebar" as const);
  const display = useSyncExternalStore(mediaDisplay.subscribe, mediaDisplay.read, () => "grid" as const);
  const sort = useSyncExternalStore(mediaSort.subscribe, mediaSort.read, () => "newest" as const);
  const asked = useSearchParams()?.get(FOLDER_PARAM) ?? null;
  // An old link to a folder that is gone shows the top level.
  const folderId = asked === ALL_MEDIA || listing.folders.some((folder) => folder.id === asked) ? asked : null;
  const newGoesTo = folderForNew(folderId);

  const [query, setQuery] = useState("");
  const [type, setType] = useState<MediaType>("all");
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [previewed, setPreviewed] = useState<UserAsset | null>(null);
  const [dialog, setDialog] = useState<MediaDialog | null>(null);
  const { progress, upload } = useMediaUploads(library.setListing);
  const focus = useReturnFocus();

  const view = { folderId, query, type, sort };
  const files = visibleFiles(listing, view);
  const folders = visibleFolders(listing.folders, view);
  const searching = query.trim() !== "";
  // Only what is in sight counts, so nobody deletes a file they don't see.
  const selectedFiles = files.filter((file) => picked.has(file.id));
  const selected = new Set(selectedFiles.map((file) => file.id));

  const placeOf = (file: UserAsset) =>
    (searching || type !== "all" || folderId === ALL_MEDIA) && file.folder_id !== folderId ? folderPathName(listing.folders, file.folder_id) : "";

  const actions: MediaActions = {
    openFolder: (id) => {
      setQuery("");
      setType("all");
      setPicked(new Set());
      goToFolder(id);
    },
    ask: (next) => {
      focus.remember();
      setDialog(next);
    },
    preview: (file) => {
      focus.remember();
      setPreviewed(file);
    },
    copyUrl: async (file) => {
      try {
        await navigator.clipboard.writeText(file.url);
        toast.success("URL copied");
      } catch {
        toast.error("Your browser didn't allow copying.");
      }
    },
    download: (chosen) => void downloadMedia(chosen).then((error) => error && toast.error(error)),
    toggleSelected: (id) =>
      setPicked((ids) => {
        const next = new Set(ids);
        if (!next.delete(id)) next.add(id);
        return next;
      }),
  };

  const move = async (what: MediaMove, name: string, targetId: string | null) => {
    setPicked(new Set());
    const error = await library.move(what, targetId);
    if (error) toast.error(error);
    else toast.success(`Moved ${name} to ${folderPathName(listing.folders, targetId) || TOP_FOLDER}`);
  };

  const uploadHere = (incoming: PickedFile[]) => upload(incoming, newGoesTo);
  const dropFiles = (dataTransfer: DataTransfer, target: string | null) => {
    // The browser empties the drop once the event is over, so this starts right away.
    void filesFromDrop(dataTransfer).then(
      (incoming) => upload(incoming, target),
      () => toast.error("Your browser couldn't read that. Try the upload button."),
    );
  };
  const filesOver = usePageFileDrop((dataTransfer) => dropFiles(dataTransfer, newGoesTo));

  const hasTree = layout === "sidebar";
  const nothingYet = listing.files.length === 0 && listing.folders.length === 0;
  // With the tree next to them the cards would show the folders twice, except for a search.
  const cardsClass = hasTree && !searching ? "lg:hidden" : undefined;
  const nothingToShow = files.length === 0 && (folders.length === 0 || (hasTree && !searching));

  return (
    <MediaActionsProvider value={actions}>
      <MediaDrag library={listing} selected={selected} onMove={move} onFiles={dropFiles}>
        <div className="space-y-6">
          <PageHeader>
            <Button variant="outline" className="h-11 md:h-9" onClick={() => actions.ask({ kind: "new-folder", parentId: newGoesTo })}>
              <FolderPlus /> New folder
            </Button>
            <UploadButton folders onPick={uploadHere} />
          </PageHeader>

          <MediaToolbar query={query} onQuery={setQuery} type={type} onType={setType} sort={sort} onSort={mediaSort.save}>
            <IconButton
              variant="ghost"
              label={display === "grid" ? "Show as a list" : "Show as a grid"}
              className="md:size-9"
              onClick={() => mediaDisplay.save(display === "grid" ? "list" : "grid")}
            >
              {display === "grid" ? <List /> : <LayoutGrid />}
            </IconButton>
            <IconButton
              variant="ghost"
              label={hasTree ? "Show folders as cards" : "Show folders in a sidebar"}
              className="max-lg:hidden md:size-9"
              onClick={() => mediaLayout.save(hasTree ? "cards" : "sidebar")}
            >
              {hasTree ? <PanelTop /> : <PanelLeft />}
            </IconButton>
          </MediaToolbar>

          <div className={cn("grid grid-cols-1 gap-6", hasTree && "lg:grid-cols-[16rem_minmax(0,1fr)]")}>
            {hasTree && (
              <div className="max-lg:hidden">
                <FolderTree
                  library={listing}
                  current={folderId}
                  onOpen={actions.openFolder}
                  onCreate={library.createFolder}
                  actionsOf={(folder, newInside) => <FolderMenu folder={folder} onNewFolder={newInside} />}
                />
              </div>
            )}
            <section
              aria-label="Files and folders"
              className={cn("min-h-80 min-w-0 space-y-4 rounded-xl", filesOver && "ring-2 ring-ring ring-offset-8 ring-offset-background")}
            >
              <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
                {searching ? (
                  <h2 className="flex h-11 items-center text-sm font-medium md:h-8">Results from all folders</h2>
                ) : (
                  <FolderPath folders={listing.folders} folderId={folderId} onOpen={actions.openFolder} besideTree={hasTree ? "lg:hidden" : undefined} />
                )}
                {filesOver ? (
                  <p className="flex items-center gap-2 text-sm font-medium">
                    <Upload aria-hidden className="size-4" /> Drop to upload
                  </p>
                ) : (
                  <StorageUse listing={listing} />
                )}
              </div>
              {progress && <UploadLine progress={progress} />}
              <FolderCards folders={folders} library={listing} found={searching} withAll={folderId === null && !searching} className={cardsClass} />
              {files.length > 0 && <MediaFiles files={files} display={display} selected={selected} placeOf={placeOf} />}
              {nothingToShow && !progress && (
                <div className={folders.length > 0 ? "max-lg:hidden" : undefined}>
                  <MediaEmpty
                    view={view}
                    nothingYet={nothingYet}
                    hasFolders={folders.length > 0}
                    onReset={() => (searching ? setQuery("") : setType("all"))}
                  >
                    <UploadButton folders variant="outline" onPick={uploadHere} />
                  </MediaEmpty>
                </div>
              )}
              {selectedFiles.length > 0 && (
                <SelectionBar
                  files={selectedFiles}
                  onSelectAll={selectedFiles.length < files.length ? () => setPicked(new Set(files.map((file) => file.id))) : null}
                  onClear={() => setPicked(new Set())}
                />
              )}
              <UploadRules />
            </section>
          </div>
        </div>
      </MediaDrag>

      <MediaPreviewDialog
        asset={previewed}
        onOpenChange={(open) => {
          if (open) return;
          setPreviewed(null);
          focus.giveBack();
        }}
        onCopyUrl={actions.copyUrl}
        onDownload={(file) => actions.download([file])}
      />
      <MediaDialogs
        dialog={dialog}
        library={library}
        listing={listing}
        onMove={move}
        onFolderDeleted={(id) => {
          if (id === folderId) goToFolder(listing.folders.find((folder) => folder.id === id)?.parent_folder_id ?? null);
        }}
        onClose={() => {
          setDialog(null);
          focus.giveBack();
        }}
      />
    </MediaActionsProvider>
  );
}
