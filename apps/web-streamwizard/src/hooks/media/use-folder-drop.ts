"use client";

import { createContext, useContext, useState, type DragEvent } from "react";
import { useDroppable } from "@dnd-kit/core";

/** What a page does with a drop on a folder. Without a page that takes drops, folders are only for opening. */
export interface FolderDrops {
  /** Whether what is being dragged can go there. */
  accepts: (folderId: string | null) => boolean;
  /** Files from the computer. */
  onFiles: (dataTransfer: DataTransfer, folderId: string | null) => void;
}

export const FolderDropContext = createContext<FolderDrops | null>(null);

export const hasFiles = (event: { dataTransfer: DataTransfer | null }): boolean =>
  event.dataTransfer?.types.includes("Files") ?? false;

/**
 * Makes an element a folder to drop on: files and folders of the library, and
 * files from the computer. The same folder can be on the page more than once,
 * so `place` says which one this is.
 */
export function useFolderDrop(place: string, folderId: string | null) {
  const drops = useContext(FolderDropContext);
  const [filesOver, setFilesOver] = useState(false);
  const { setNodeRef, isOver } = useDroppable({
    id: `${place}:${folderId ?? "top"}`,
    data: { folderId },
    disabled: !drops,
  });

  const fileDrop = drops
    ? {
        onDragOver: (event: DragEvent) => {
          if (!hasFiles(event)) return;
          event.preventDefault();
          setFilesOver(true);
        },
        onDragLeave: (event: DragEvent) => {
          // Going onto something inside the folder isn't leaving it.
          if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
          setFilesOver(false);
        },
        onDrop: (event: DragEvent) => {
          if (!hasFiles(event)) return;
          // The page takes every drop nobody else took.
          event.preventDefault();
          setFilesOver(false);
          drops.onFiles(event.dataTransfer, folderId);
        },
      }
    : {};

  return { attach: setNodeRef, over: filesOver || (isOver && (drops?.accepts(folderId) ?? false)), fileDrop };
}
