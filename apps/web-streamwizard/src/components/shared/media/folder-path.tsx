"use client";

import { Fragment } from "react";
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbList,
  BreadcrumbSeparator,
  cn,
} from "@repo/ui";
import { useFolderDrop } from "@/hooks/media/use-folder-drop";
import { ALL_MEDIA, folderPath, TOP_FOLDER } from "@/lib/media/library";
import type { MediaFolder } from "@/types/media";

function PathStep({ folder, current, onOpen }: { folder: MediaFolder | null; current: boolean; onOpen: (id: string | null) => void }) {
  const { attach, over, fileDrop } = useFolderDrop("path", folder?.id ?? null);
  return (
    <button
      type="button"
      ref={attach}
      {...fileDrop}
      aria-current={current ? "page" : undefined}
      onClick={() => onOpen(folder?.id ?? null)}
      className={cn(
        "flex h-11 max-w-56 cursor-pointer items-center rounded-md px-1.5 outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 md:h-8",
        current ? "font-medium text-foreground" : "hover:text-foreground",
        over && "bg-accent text-accent-foreground ring-2 ring-ring",
      )}
    >
      <span className="truncate">{folder?.name ?? TOP_FOLDER}</span>
    </button>
  );
}

interface FolderPathProps {
  folders: MediaFolder[];
  /** The folder that is open, or `ALL_MEDIA`. */
  folderId: string | null;
  onOpen: (id: string | null) => void;
  /** Hides the way back to the folders from all media, where the list of folders is next to it. */
  besideTree?: string;
}

/** Where you are in the library, with a way back up. */
export function FolderPath({ folders, folderId, onOpen, besideTree }: FolderPathProps) {
  if (folderId === ALL_MEDIA) {
    return (
      <Breadcrumb className="min-w-0">
        <BreadcrumbList className="gap-0.5 sm:gap-0.5">
          <BreadcrumbItem className={besideTree}>
            <PathStep folder={null} current={false} onOpen={onOpen} />
          </BreadcrumbItem>
          <BreadcrumbSeparator className={besideTree} />
          <BreadcrumbItem>
            <span aria-current="page" className="flex h-11 items-center px-1.5 font-medium text-foreground md:h-8">
              All media
            </span>
          </BreadcrumbItem>
        </BreadcrumbList>
      </Breadcrumb>
    );
  }
  const steps = [null, ...folderPath(folders, folderId)];
  return (
    <Breadcrumb className="min-w-0">
      <BreadcrumbList className="gap-0.5 sm:gap-0.5">
        {steps.map((folder, i) => (
          <Fragment key={folder?.id ?? "top"}>
            {i > 0 && <BreadcrumbSeparator />}
            <BreadcrumbItem className="min-w-0">
              <PathStep folder={folder} current={i === steps.length - 1} onOpen={onOpen} />
            </BreadcrumbItem>
          </Fragment>
        ))}
      </BreadcrumbList>
    </Breadcrumb>
  );
}
