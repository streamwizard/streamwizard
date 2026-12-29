"use client";

import { useCallback, useState } from "react";
import { deleteAssets, listAssets, renameAsset } from "@/actions/media/assets";
import { createMediaFolder, deleteMediaFolder, moveMedia, renameMediaFolder } from "@/actions/media/folders";
import { requestOrFail } from "@/lib/actions/guard-request";
import { afterMove, type MediaMove } from "@/lib/media/library";
import { MAX_ASSETS_PER_CALL } from "@/schemas/assets";
import type { AssetListing, MediaResult } from "@/types/media";

const failed = (error: string): MediaResult => ({ data: null, error });

/** At least one part, so a move of only folders still goes out. */
export function inParts(ids: string[]): string[][] {
  const parts: string[][] = [];
  for (let i = 0; i === 0 || i < ids.length; i += MAX_ASSETS_PER_CALL) parts.push(ids.slice(i, i + MAX_ASSETS_PER_CALL));
  return parts;
}

/**
 * The library on the page and everything that changes it. Each change answers
 * with the sentence to show when it didn't work, or null.
 */
export function useMediaLibrary(initial: AssetListing | null) {
  const [listing, setListing] = useState(initial);

  const run = useCallback(async (job: () => Promise<MediaResult>): Promise<string | null> => {
    const { data, error } = await requestOrFail(job, failed);
    // Part of a change can go through, so there may be both.
    if (data) setListing(data);
    return error;
  }, []);

  /** Shows the move at once, and takes it back when it didn't work. */
  const move = async ({ assetIds, folderIds }: MediaMove, targetId: string | null): Promise<string | null> => {
    setListing(listing && afterMove(listing, { assetIds, folderIds }, targetId));
    const parts = inParts(assetIds);
    for (const [i, part] of parts.entries()) {
      const { data, error } = await requestOrFail(
        () => moveMedia({ assetIds: part, folderIds: i === 0 ? folderIds : [], targetId }),
        failed,
      );
      if (error) {
        setListing(data ?? listing);
        return error;
      }
      // Only the last answer has all of it.
      if (data && i === parts.length - 1) setListing(data);
    }
    return null;
  };

  const deleteFiles = useCallback(
    async (assetIds: string[]) => {
      for (const part of inParts(assetIds)) {
        const error = await run(() => deleteAssets({ assetIds: part }));
        if (error) return error;
      }
      return null;
    },
    [run],
  );

  /** With files, those go into the new folder. */
  const createFolder = useCallback(
    async (name: string, parentId: string | null, assetIds: string[] = []) => {
      const { data, error } = await requestOrFail(() => createMediaFolder({ name, parentId }), failed);
      if (data) setListing(data);
      if (error || assetIds.length === 0) return error;
      const made = data?.folders.find((folder) => folder.parent_folder_id === parentId && folder.name === name.trim());
      const problem = made ? await run(() => moveMedia({ assetIds, folderIds: [], targetId: made.id })) : "";
      return problem === null ? null : "The folder is there, but the move didn't work. Drag the file onto it instead.";
    },
    [run],
  );

  return {
    listing,
    setListing,
    move,
    deleteFiles,
    reload: useCallback(() => run(listAssets), [run]),
    createFolder,
    renameFolder: useCallback((folderId: string, name: string) => run(() => renameMediaFolder({ folderId, name })), [run]),
    deleteFolder: useCallback((folderId: string) => run(() => deleteMediaFolder({ folderId })), [run]),
    renameFile: useCallback((assetId: string, name: string) => run(() => renameAsset({ assetId, name })), [run]),
  };
}
