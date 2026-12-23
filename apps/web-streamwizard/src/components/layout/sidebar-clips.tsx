"use client";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@repo/ui";
import { useClipFolderDialog } from "@/providers/clip-folder-dialog-provider";
import type { Database } from "@repo/supabase/types/supabase";
import {
  buildClipFolderTree,
  formatFolderClipCount,
  getActiveFolderHref,
  getFolderUrl,
  type ClipFolderNode,
} from "@/lib/clips/clip-folders";
import { cn } from "@/lib/utils";
import { Clapperboard, ChevronRight, EllipsisVertical, Folder, FolderOpen, Plus } from "lucide-react";
import Link from "next/link";
import { Button } from "@repo/ui";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@repo/ui";
import { SidebarMenuAction, SidebarMenuButton, SidebarMenuItem } from "@repo/ui";
import { useCloseMobileSidebar } from "./use-close-mobile-sidebar";
import { useState } from "react";
import { usePathname } from "next/navigation";

const BRANCH_TOP = 15;
const INDENT_COLUMN_WIDTH = 12;

function isFolderPathActive(folder: ClipFolderNode, activeFolderHref: string | null): boolean {
  if (!activeFolderHref) return false;
  if (folder.href === activeFolderHref) return true;
  return folder.children.some((child) => isFolderPathActive(child, activeFolderHref));
}

interface Props {
  clipFolders: Database["public"]["Tables"]["clip_folders"]["Row"][];
  clipCounts: Record<string, number>;
}

type FolderTreeHandlers = {
  activeFolderHref: string | null;
  clipCounts: Record<string, number>;
  onCreateSubfolder: (folder: ClipFolderNode) => void;
  onEditFolder: (folder: ClipFolderNode) => void;
  onDeleteFolder: (folder: ClipFolderNode) => void;
  onNavigate: () => void;
};

function FolderTreeIndent({ guides, isLast }: { guides: boolean[]; isLast: boolean }) {
  const depth = guides.length;
  if (depth === 0) return null;

  const line = "bg-sidebar-foreground/25";

  return (
    <span className="flex shrink-0 self-stretch" aria-hidden>
      {Array.from({ length: depth }, (_, index) => {
        const isCorner = index === depth - 1;

        return (
          <span
            key={index}
            className="relative shrink-0 self-stretch"
            style={{ width: INDENT_COLUMN_WIDTH }}
          >
            {!isCorner && guides[index] && !isLast ? (
              <span className={cn("absolute bottom-0 left-1/2 top-0 w-px -translate-x-1/2", line)} />
            ) : null}
            {isCorner ? (
              <>
                <span
                  className={cn(
                    "absolute left-1/2 w-px -translate-x-1/2",
                    line,
                    isLast ? "top-0" : "top-0 bottom-0"
                  )}
                  style={isLast ? { height: BRANCH_TOP } : undefined}
                />
                <span className={cn("absolute left-1/2 top-[15px] h-px w-1/2", line)} />
              </>
            ) : null}
          </span>
        );
      })}
    </span>
  );
}

function FolderTreeNode({
  folder,
  guides,
  isLast,
  activeFolderHref,
  clipCounts,
  onCreateSubfolder,
  onEditFolder,
  onDeleteFolder,
  onNavigate,
}: {
  folder: ClipFolderNode;
  guides: boolean[];
  isLast: boolean;
} & FolderTreeHandlers) {
  const isActive = activeFolderHref === folder.href;
  const pathActive = isFolderPathActive(folder, activeFolderHref);
  // Open by default when the current route lives inside this folder, and
  // re-open whenever that becomes true again after a manual collapse. State
  // is adjusted during render (the React "previous prop" pattern) rather
  // than in an effect, so there is no extra render pass.
  const [isOpen, setIsOpen] = useState(pathActive);
  const [prevPathActive, setPrevPathActive] = useState(pathActive);
  if (pathActive !== prevPathActive) {
    setPrevPathActive(pathActive);
    if (pathActive) setIsOpen(true);
  }

  const hasChildren = folder.children.length > 0;
  const folderUrl = getFolderUrl(folder.href);
  const clipCount = clipCounts[folder.id] ?? 0;

  return (
    <li className="relative list-none">
      <div className="group/folder-row relative flex min-w-0 items-center rounded-md hover:bg-sidebar-accent">
        <FolderTreeIndent guides={guides} isLast={isLast} />
        <div className="flex w-5 shrink-0 items-center justify-center">
          {hasChildren ? (
            <button
              type="button"
              className="flex size-5 items-center justify-center rounded-sm text-sidebar-foreground/70 hover:text-sidebar-foreground"
              onClick={() => setIsOpen((open) => !open)}
              aria-label={isOpen ? "Collapse folder" : "Expand folder"}
            >
              <ChevronRight className={cn("size-3.5 transition-transform", isOpen && "rotate-90")} />
            </button>
          ) : null}
        </div>
        <Link
          href={folderUrl}
          onClick={onNavigate}
          className={cn(
            "flex min-w-0 flex-1 items-center gap-1.5 rounded-md py-1.5 pr-1.5",
            guides.length > 0 ? "text-[13px]" : "text-sm",
            isActive
              ? "bg-sidebar-accent font-medium text-sidebar-accent-foreground"
              : "text-sidebar-foreground hover:text-sidebar-accent-foreground"
          )}
        >
          {isActive ? <FolderOpen className="size-3.5 shrink-0" /> : <Folder className="size-3.5 shrink-0" />}
          <span className="truncate">{folder.name}</span>
          {/* Count sits where the actions appear; it fades out when they
              fade in, so the row never shows both. Empty folders show
              nothing rather than a 0. */}
          {clipCount > 0 ? (
            <span
              className={cn(
                "ml-auto shrink-0 rounded-full px-1.5 py-px font-mono text-[10px] leading-4 tabular-nums transition-opacity",
                "group-hover/folder-row:opacity-0 group-has-[[data-folder-actions]:focus-within]/folder-row:opacity-0 group-has-[[data-state=open]]/folder-row:opacity-0",
                isActive
                  ? "bg-sidebar-accent-foreground/10 text-sidebar-accent-foreground/70"
                  : "bg-sidebar-foreground/[0.07] text-sidebar-foreground/55"
              )}
              // The pill shows the bare direct count (no room for "12 · 48" here),
              // but the wording comes from the same formatter the overview page uses.
              aria-label={formatFolderClipCount({ direct: clipCount, total: clipCount }).aria}
            >
              {clipCount}
            </span>
          ) : null}
        </Link>
        <div
          data-folder-actions
          className={cn(
            "absolute inset-y-0 right-0.5 flex items-center gap-px rounded-md bg-sidebar-accent opacity-0 transition-opacity",
            "group-hover/folder-row:opacity-100 focus-within:opacity-100 has-[[data-state=open]]:opacity-100"
          )}
        >
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="size-6 shrink-0"
            onClick={() => onCreateSubfolder(folder)}
          >
            <Plus className="size-3.5" />
            <span className="sr-only">New subfolder in {folder.name}</span>
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button type="button" variant="ghost" size="icon" className="size-6 shrink-0">
                <EllipsisVertical className="size-3.5" />
                <span className="sr-only">Folder actions for {folder.name}</span>
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuLabel>Folder Actions</DropdownMenuLabel>
              <DropdownMenuSeparator />
              <DropdownMenuItem onClick={() => onCreateSubfolder(folder)}>New subfolder</DropdownMenuItem>
              <DropdownMenuItem onClick={() => onEditFolder(folder)}>Rename</DropdownMenuItem>
              <DropdownMenuItem onClick={() => onDeleteFolder(folder)}>Delete</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>

      {hasChildren && isOpen ? (
        <ul className="list-none">
          {folder.children.map((child, index) => (
            <FolderTreeNode
              key={child.id}
              folder={child}
              guides={[...guides, !isLast]}
              isLast={index === folder.children.length - 1}
              activeFolderHref={activeFolderHref}
              clipCounts={clipCounts}
              onCreateSubfolder={onCreateSubfolder}
              onEditFolder={onEditFolder}
              onDeleteFolder={onDeleteFolder}
              onNavigate={onNavigate}
            />
          ))}
        </ul>
      ) : null}
    </li>
  );
}

export default function SidebarClips({ clipFolders, clipCounts }: Props) {
  const pathname = usePathname();
  const closeMobile = useCloseMobileSidebar();
  const { openCreateFolder, openRenameFolder, openDeleteFolder } = useClipFolderDialog();
  const activeFolderHref = getActiveFolderHref(pathname, clipFolders);
  const inFolder = !!activeFolderHref;
  const [isOpen, setIsOpen] = useState<boolean>(inFolder);
  const [prevInFolder, setPrevInFolder] = useState(inFolder);
  if (inFolder !== prevInFolder) {
    setPrevInFolder(inFolder);
    if (inFolder) setIsOpen(true);
  }
  const folderTree = buildClipFolderTree(clipFolders);
  // Exact match, unlike the startsWith checks on its neighbours: /dashboard/clips/<name>
  // is the folder route, so a prefix match would light Clips up on every folder page.
  const isClipsActive = pathname === "/dashboard/clips";
  const isFoldersActive = pathname.startsWith("/dashboard/folders") || inFolder;

  const createFolderButton = (parentFolder?: ClipFolderNode) => {
    openCreateFolder(parentFolder?.id, parentFolder?.name);
  };

  const editFolderButton = (folder: ClipFolderNode) => {
    openRenameFolder(folder.id, folder.name);
  };

  const deleteFolderButton = (folder: ClipFolderNode) => {
    openDeleteFolder(folder.id, folder.name, folder.children.length > 0);
  };

  const folderHandlers: FolderTreeHandlers = {
    activeFolderHref,
    clipCounts,
    onCreateSubfolder: createFolderButton,
    onEditFolder: editFolderButton,
    onDeleteFolder: deleteFolderButton,
    onNavigate: closeMobile,
  };

  return (
    <>
      <SidebarMenuItem>
        <SidebarMenuButton asChild isActive={isClipsActive}>
          <Link href="/dashboard/clips" onClick={closeMobile}>
            <Clapperboard className="mr-2 h-4 w-4" />
            Clips
          </Link>
        </SidebarMenuButton>
      </SidebarMenuItem>

      <Collapsible asChild open={isOpen} onOpenChange={setIsOpen}>
        <SidebarMenuItem>
          {/* pr-14 clears both actions below; the cva default only reserves room for one. */}
          <SidebarMenuButton asChild isActive={isFoldersActive} className="pr-14">
            <Link href="/dashboard/folders" onClick={closeMobile}>
              {isOpen ? <FolderOpen className="mr-2 h-4 w-4" /> : <Folder className="mr-2 h-4 w-4" />}
              Folders
            </Link>
          </SidebarMenuButton>

          <SidebarMenuAction showOnHover className="right-7" onClick={() => createFolderButton()}>
            <Plus />
            <span className="sr-only">Create new folder</span>
          </SidebarMenuAction>

          <CollapsibleTrigger asChild>
            <SidebarMenuAction aria-label={isOpen ? "Collapse folders" : "Expand folders"}>
              <ChevronRight className={cn("transition-transform", isOpen && "rotate-90")} />
            </SidebarMenuAction>
          </CollapsibleTrigger>

          <CollapsibleContent className="outline-none data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95">
            {/* Keeps the tree indented exactly as SidebarMenuSub used to, now that
                the Folders row itself sits level with Vods and Clips. */}
            <ul className="mx-3.5 list-none px-2.5 py-0.5 group-data-[collapsible=icon]:hidden">
              {folderTree.map((folder, index) => (
                <FolderTreeNode
                  key={folder.id}
                  folder={folder}
                  guides={[]}
                  isLast={index === folderTree.length - 1}
                  {...folderHandlers}
                />
              ))}
            </ul>
          </CollapsibleContent>
        </SidebarMenuItem>
      </Collapsible>
    </>
  );
}
