"use client";

import { createContext, useContext } from "react";
import type { MediaMove } from "@/lib/media/library";
import type { MediaFolder, UserAsset } from "@/types/media";

/** What a menu can ask for. Each opens its own window. */
export type MediaDialog =
  /** With files, those go into the new folder. */
  | { kind: "new-folder"; parentId: string | null; assetIds?: string[] }
  | { kind: "rename-folder"; folder: MediaFolder }
  | { kind: "delete-folder"; folder: MediaFolder }
  | { kind: "rename-file"; file: UserAsset }
  | { kind: "delete-files"; files: UserAsset[] }
  | { kind: "move"; move: MediaMove; what: string };

export interface MediaActions {
  openFolder: (folderId: string | null) => void;
  ask: (dialog: MediaDialog) => void;
  preview: (file: UserAsset) => void;
  copyUrl: (file: UserAsset) => void;
  download: (files: UserAsset[]) => void;
  toggleSelected: (fileId: string) => void;
}

const MediaActionsContext = createContext<MediaActions | null>(null);

export const MediaActionsProvider = MediaActionsContext.Provider;

export function useMediaActions(): MediaActions {
  const actions = useContext(MediaActionsContext);
  if (!actions) throw new Error("useMediaActions needs the media page around it");
  return actions;
}
