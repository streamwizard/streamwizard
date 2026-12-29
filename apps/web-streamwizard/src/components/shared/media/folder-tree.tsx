"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { useDraggable } from "@dnd-kit/core";
import { ChevronRight, Folder, FolderOpen, FolderPlus, Images } from "lucide-react";
import { IconButton, cn } from "@repo/ui";
import { NewFolderRow } from "@/components/shared/media/new-folder-row";
import { useFolderDrop } from "@/hooks/media/use-folder-drop";
import { ALL_MEDIA, folderPath, subfolders, TOP_FOLDER } from "@/lib/media/library";
import type { AssetListing, MediaFolder } from "@/types/media";

/** How long something has to hang over a closed folder before it opens. */
const OPEN_AFTER_MS = 600;

interface TreeProps {
  library: AssetListing;
  /** The folder that is open, or `ALL_MEDIA`. */
  current: string | null;
  onOpen: (folderId: string | null) => void;
  /** What is at the end of a folder's row. `newInside` puts the field for a new folder in it. */
  actionsOf: (folder: MediaFolder, newInside: () => void) => ReactNode;
}

interface FolderTreeProps extends TreeProps {
  /** Answers with the sentence to show when it didn't work, or null. */
  onCreate: (name: string, parentId: string | null) => Promise<string | null>;
}

interface RowProps extends TreeProps {
  folder: MediaFolder;
  opened: ReadonlySet<string>;
  setOpened: (folderId: string, open: boolean) => void;
  onNewFolder: (parentId: string) => void;
  /** The field for the name of a new folder, when it goes in this one. */
  naming: (parentId: string) => ReactNode;
}

const ROW = "flex items-center rounded-md transition-colors";
const NAME = "flex h-9 min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-md pr-1 text-left text-sm outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50";

function rowLook(current: boolean, over: boolean): string {
  return cn(ROW, current ? "bg-accent font-medium text-accent-foreground" : "hover:bg-accent/50", over && "bg-accent ring-2 ring-ring");
}

const filesIn = (library: AssetListing, folderId: string | null) => library.files.filter((file) => file.folder_id === folderId).length;

function FileCount({ count }: { count: number }) {
  if (count === 0) return null;
  return (
    <span className="ml-auto shrink-0 pl-2 text-xs font-normal text-muted-foreground tabular-nums">
      {count}
      <span className="sr-only"> {count === 1 ? "file" : "files"}</span>
    </span>
  );
}

function FolderRow({ folder, opened, setOpened, onNewFolder, naming, ...tree }: RowProps) {
  const { library, current, onOpen, actionsOf } = tree;
  const { attach, over, fileDrop } = useFolderDrop("tree", folder.id);
  const { setNodeRef, listeners, isDragging } = useDraggable({ id: `tree:${folder.id}`, data: { folderId: folder.id } });
  const below = subfolders(library.folders, folder.id);
  const open = opened.has(folder.id);
  const newFolder = naming(folder.id);
  const opensSoon = over && !open && below.length > 0;

  useEffect(() => {
    if (!opensSoon) return;
    const timer = setTimeout(() => setOpened(folder.id, true), OPEN_AFTER_MS);
    return () => clearTimeout(timer);
  }, [opensSoon, folder.id, setOpened]);

  const Icon = current === folder.id ? FolderOpen : Folder;
  return (
    <li>
      <div
        ref={(el) => {
          attach(el);
          setNodeRef(el);
        }}
        {...listeners}
        {...fileDrop}
        className={cn(rowLook(current === folder.id, over), isDragging && "opacity-50")}
      >
        {below.length > 0 ? (
          <button
            type="button"
            aria-expanded={open}
            aria-label={`Folders in ${folder.name}`}
            onClick={() => setOpened(folder.id, !open)}
            className="flex h-9 w-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50"
          >
            <ChevronRight aria-hidden className={cn("size-4 transition-transform motion-reduce:transition-none", open && "rotate-90")} />
          </button>
        ) : (
          <span className="w-7 shrink-0" />
        )}
        <button
          type="button"
          data-folder={folder.id}
          aria-current={current === folder.id ? "page" : undefined}
          onClick={() => onOpen(folder.id)}
          className={NAME}
        >
          <Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
          <span className="truncate" title={folder.name}>
            {folder.name}
          </span>
          <FileCount count={filesIn(library, folder.id)} />
        </button>
        {actionsOf(folder, () => onNewFolder(folder.id))}
      </div>
      {(newFolder || (open && below.length > 0)) && (
        <ul className="ml-3.5 border-l pl-1">
          {newFolder}
          {below.map((child) => (
            <FolderRow
              key={child.id}
              {...tree}
              folder={child}
              opened={opened}
              setOpened={setOpened}
              onNewFolder={onNewFolder}
              naming={naming}
            />
          ))}
        </ul>
      )}
    </li>
  );
}

/** All files together, and then every folder of the library, one under the other. */
export function FolderTree({ onCreate, ...tree }: FolderTreeProps) {
  const { library, current, onOpen } = tree;
  const { attach, over, fileDrop } = useFolderDrop("tree", null);
  const [opened, setOpenedIds] = useState<ReadonlySet<string>>(new Set());
  const [namingIn, setNamingIn] = useState<{ parentId: string | null } | null>(null);
  const nav = useRef<HTMLElement>(null);
  const [shown, setShown] = useState<string | null>(null);

  const setOpened = (folderId: string, open: boolean) =>
    setOpenedIds((ids) => {
      const next = new Set(ids);
      if (open) next.add(folderId);
      else next.delete(folderId);
      return next;
    });

  // Going to a folder some other way, like a card or Back, opens the way to it.
  if (shown !== current) {
    setShown(current);
    setOpenedIds(new Set([...opened, ...folderPath(library.folders, current).map((folder) => folder.id)]));
  }

  const startNaming = (parentId: string | null) => {
    if (parentId) setOpened(parentId, true);
    setNamingIn({ parentId });
  };

  const naming = (parentId: string | null) =>
    namingIn?.parentId === parentId && (
      <NewFolderRow
        key="new-folder"
        onSave={(name) => onCreate(name, parentId)}
        onClose={(byKeyboard) => {
          setNamingIn(null);
          if (byKeyboard) nav.current?.querySelector<HTMLElement>(`[data-folder="${parentId ?? ""}"]`)?.focus();
        }}
      />
    );

  const TopIcon = current === null ? FolderOpen : Folder;
  return (
    <nav ref={nav} aria-label="Folders" className="space-y-0.5">
      <div className={rowLook(current === ALL_MEDIA, false)}>
        <button
          type="button"
          aria-current={current === ALL_MEDIA ? "page" : undefined}
          onClick={() => onOpen(ALL_MEDIA)}
          // As wide as the names with a button behind them, so the counts line up.
          className={cn(NAME, "mr-8 pl-2")}
        >
          <Images aria-hidden className="size-4 shrink-0 text-muted-foreground" />
          All media
          <FileCount count={library.files.length} />
        </button>
      </div>
      <div ref={attach} {...fileDrop} className={rowLook(current === null, over)}>
        <button
          type="button"
          data-folder=""
          aria-current={current === null ? "page" : undefined}
          onClick={() => onOpen(null)}
          className={cn(NAME, "pl-2")}
        >
          <TopIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
          {TOP_FOLDER}
          <FileCount count={filesIn(library, null)} />
        </button>
        <IconButton variant="ghost" label={`New folder in ${TOP_FOLDER}`} className="shrink-0" onClick={() => startNaming(null)}>
          <FolderPlus />
        </IconButton>
      </div>
      <ul className="space-y-0.5">
        {naming(null)}
        {subfolders(library.folders, null).map((folder) => (
          <FolderRow
            key={folder.id}
            {...tree}
            folder={folder}
            opened={opened}
            setOpened={setOpened}
            onNewFolder={startNaming}
            naming={naming}
          />
        ))}
      </ul>
    </nav>
  );
}
