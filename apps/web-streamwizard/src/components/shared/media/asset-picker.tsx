"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { FolderPlus } from "lucide-react";
import { IconButton, cn } from "@repo/ui";
import { toast } from "sonner";
import { createMediaFolder } from "@/actions/media/folders";
import { PickerFiles, PickerFolders } from "@/components/shared/media/asset-picker-items";
import { FolderPath } from "@/components/shared/media/folder-path";
import { FolderTree } from "@/components/shared/media/folder-tree";
import { StorageUse, UploadLine, UploadRules } from "@/components/shared/media/library-status";
import { MediaEmpty } from "@/components/shared/media/media-empty";
import { MediaToolbar } from "@/components/shared/media/media-toolbar";
import { UploadButton } from "@/components/shared/media/upload-button";
import { FolderDropContext, hasFiles } from "@/hooks/media/use-folder-drop";
import { useMediaUploads } from "@/hooks/media/use-media-uploads";
import { requestOrFail } from "@/lib/actions/guard-request";
import type { AssetKind } from "@/lib/media/asset-mime";
import { ALL_MEDIA, folderContents, folderForNew, folderPathName, visibleFiles, visibleFolders, type MediaSort, type MediaType } from "@/lib/media/library";
import { filesFromDrop, type PickedFile } from "@/lib/media/media-upload";
import type { AssetListing, UserAsset } from "@/types/media";

/** What a picker takes, and what it does with a file before it is used. */
export interface AssetPickerOptions {
  onSelect: (asset: UserAsset) => void;
  /** Only these kinds are shown and can be uploaded. Left out: everything. */
  kindFilter?: AssetKind[];
  /**
   * Changes a file before it is uploaded for this place, like cutting a picture
   * to a banner. Throws the sentence to show when it can't be used.
   */
  prepare?: (file: File) => Promise<File>;
  /** Looks at a file before it is used. Throws the sentence to show when it can't be used here. */
  check?: (asset: UserAsset) => Promise<void>;
}

interface AssetPickerProps extends AssetPickerOptions {
  listing: AssetListing;
  onListing: (listing: AssetListing) => void;
}

/** Folders and files to pick one from, and a way to add more. A single upload is used right away. */
export function AssetPicker({ listing, onListing, onSelect, kindFilter, prepare, check }: AssetPickerProps) {
  const [openFolder, setOpenFolder] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [type, setType] = useState<MediaType>("all");
  const [sort, setSort] = useState<MediaSort>("newest");
  const [filesOver, setFilesOver] = useState(false);
  const [checking, setChecking] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const { progress, upload } = useMediaUploads(onListing, kindFilter);

  // An upload goes on when the window closes. It is then in the library, but no longer picked.
  const open = useRef(false);
  useEffect(() => {
    open.current = true;
    return () => {
      open.current = false;
    };
  }, []);

  const pick = async (asset: UserAsset) => {
    if (checking) return;
    setProblem(null);
    setChecking(asset.id);
    try {
      await check?.(asset);
      if (open.current) onSelect(asset);
    } catch (error) {
      setProblem(error instanceof Error && error.message ? error.message : "Couldn't use that file. Try another one.");
    }
    setChecking(null);
  };

  // Only what can be picked here, so a folder's count is what you find in it.
  const library = { ...listing, files: listing.files.filter((file) => !kindFilter || kindFilter.includes(file.kind)) };
  const folderId = openFolder === ALL_MEDIA || listing.folders.some((folder) => folder.id === openFolder) ? openFolder : null;
  const view = { folderId, query, type, sort };
  const files = visibleFiles(library, view);
  const folders = visibleFolders(library.folders, view);
  const searching = query.trim() !== "";

  // When there is only something to look at, the pictures are big.
  const grid = kindFilter !== undefined && kindFilter.every((kind) => kind === "image" || kind === "video");

  const goTo = useCallback((id: string | null) => {
    setQuery("");
    setType("all");
    setOpenFolder(id);
  }, []);

  const placeOf = (parentId: string | null) => {
    const place = searching || type !== "all" || folderId === ALL_MEDIA ? folderPathName(library.folders, parentId) : "";
    return place && ` in ${place}`;
  };

  const add = (picked: PickedFile[], target = folderForNew(folderId)) => {
    setProblem(null);
    upload(picked, target, { prepare, onUploaded: pick });
  };

  const createFolder = async (name: string, parentId: string | null) => {
    const { data, error } = await requestOrFail(
      () => createMediaFolder({ name, parentId }),
      (error) => ({ data: null, error }),
    );
    if (data) onListing(data);
    return error;
  };

  const dropFiles = (dataTransfer: DataTransfer, target: string | null) => {
    setFilesOver(false);
    void filesFromDrop(dataTransfer).then(
      (picked) => add(picked, target),
      () => toast.error("Your browser couldn't read that. Try the upload button."),
    );
  };

  return (
    <div
      className={cn("flex min-h-0 min-w-0 flex-col gap-3 rounded-md", filesOver && "ring-2 ring-ring ring-offset-4 ring-offset-background")}
      onDragOver={(event) => {
        if (!hasFiles(event)) return;
        // A folder it hangs over shows that itself.
        setFilesOver(!event.isDefaultPrevented());
        event.preventDefault();
      }}
      onDragLeave={(event) => !event.currentTarget.contains(event.relatedTarget as Node | null) && setFilesOver(false)}
      onDrop={(event) => {
        if (!hasFiles(event) || event.isDefaultPrevented()) return;
        event.preventDefault();
        dropFiles(event.dataTransfer, folderForNew(folderId));
      }}
    >
      <MediaToolbar
        query={query}
        onQuery={setQuery}
        type={type}
        onType={kindFilter ? undefined : setType}
        sort={sort}
        onSort={setSort}
      >
        <UploadButton folders kinds={kindFilter} variant="outline" onPick={(picked) => add(picked)} />
      </MediaToolbar>
      <FolderDropContext value={{ accepts: () => false, onFiles: dropFiles }}>
        <div className="grid min-h-0 flex-1 grid-cols-1 gap-6 md:grid-cols-[13rem_minmax(0,1fr)] lg:grid-cols-[15rem_minmax(0,1fr)]">
          <div className="-m-1 min-h-0 overflow-y-auto p-1 max-md:hidden">
            <FolderTree
              library={library}
              current={folderId}
              onOpen={goTo}
              onCreate={createFolder}
              // Only at the open folder, or every row has the same button. The rest keep its room, so the counts line up.
              actionsOf={(folder, newInside) =>
                folder.id === folderId ? (
                  <IconButton variant="ghost" label={`New folder in ${folder.name}`} className="shrink-0" onClick={newInside}>
                    <FolderPlus />
                  </IconButton>
                ) : (
                  <span className="w-8 shrink-0" />
                )
              }
            />
          </div>
          <div className="flex min-h-0 min-w-0 flex-col gap-3">
            <div className="flex flex-wrap items-center justify-between gap-x-4">
              {searching ? (
                <h3 className="flex h-11 items-center text-sm font-medium md:h-8">Results from all folders</h3>
              ) : (
                <FolderPath folders={library.folders} folderId={folderId} onOpen={goTo} besideTree="md:hidden" />
              )}
              <StorageUse listing={listing} />
            </div>
            {progress && <UploadLine progress={progress} />}
            {problem && (
              <p role="alert" className="text-sm text-destructive">
                {problem}
              </p>
            )}
            <div className="-mx-1 min-h-0 flex-1 overflow-y-auto px-1 py-1">
              {folders.length > 0 && (
                <PickerFolders
                  folders={folders}
                  total={folderId === null && !searching ? library.files.length : undefined}
                  grid={grid}
                  detailsOf={(folder) => folderContents(library, folder.id) + placeOf(folder.parent_folder_id)}
                  onOpen={goTo}
                  // The list on the left has them already, except what a search finds.
                  className={searching ? undefined : "md:hidden"}
                />
              )}
              {files.length > 0 && (
                <PickerFiles files={files} grid={grid} placeOf={(file) => placeOf(file.folder_id)} checking={checking} onPick={pick} />
              )}
              {files.length === 0 && (folders.length === 0 || !searching) && !progress && (
                <div className={folders.length > 0 ? "max-md:hidden" : undefined}>
                  <MediaEmpty
                    view={view}
                    nothingYet={library.files.length === 0 && library.folders.length === 0}
                    hasFolders={folders.length > 0}
                    onReset={() => (searching ? setQuery("") : setType("all"))}
                  />
                </div>
              )}
            </div>
          </div>
        </div>
      </FolderDropContext>
      <UploadRules kinds={kindFilter} />
    </div>
  );
}
