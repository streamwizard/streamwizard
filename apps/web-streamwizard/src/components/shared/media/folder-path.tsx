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
import { folderPath } from "@/lib/media/library";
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
      <span className="truncate">{folder?.name ?? "Media"}</span>
    </button>
  );
}

/** Where you are in the library, with a way back up. */
export function FolderPath({ folders, folderId, onOpen }: { folders: MediaFolder[]; folderId: string | null; onOpen: (id: string | null) => void }) {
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
