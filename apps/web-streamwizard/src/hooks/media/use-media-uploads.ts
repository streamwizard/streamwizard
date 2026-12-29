"use client";

import { useCallback, useRef, useState } from "react";
import { toast } from "sonner";
import { ensureMediaFolders } from "@/actions/media/folders";
import { requestOrFail } from "@/lib/actions/guard-request";
import type { AssetKind } from "@/lib/media/asset-mime";
import { countOf } from "@/lib/media/library";
import { folderPaths, partitionUploadable, type PickedFile } from "@/lib/media/media-upload";
import { uploadAsset } from "@/lib/media/upload-asset";
import type { AssetListing, UserAsset } from "@/types/media";

export interface UploadProgress {
  name: string;
  percent: number;
  /** Which file this is, of how many. */
  at: number;
  total: number;
}

/** For one file that is uploaded to be used somewhere, not only to be in the library. */
interface SingleUpload {
  /** The file as it should be stored. Throws the sentence to show when it can't be used. */
  prepare?: (file: File) => Promise<File>;
  onUploaded: (asset: UserAsset) => void;
}

interface Batch {
  files: PickedFile[];
  folderId: string | null;
  single?: SingleUpload;
}

const listed = (folders: string[]) => folders.join("/");

/** The folder each path ends up in, made where it wasn't there yet. */
async function foldersFor({ files, folderId }: Batch): Promise<Map<string, string | null>> {
  const ids = new Map<string, string | null>([["", folderId]]);
  const paths = folderPaths(files);
  if (paths.length === 0) return ids;
  const { data, error } = await requestOrFail(
    () => ensureMediaFolders({ parentId: folderId, paths }),
    (error) => ({ data: null, error }),
  );
  if (!data) throw new Error(error ?? "Couldn't make the folders. Try again?");
  paths.forEach((path, i) => ids.set(listed(path), data.folderIds[i] ?? folderId));
  return ids;
}

function tellResult(uploaded: string[], failed: { name: string; reason: string }[]) {
  const [first] = failed;
  if (failed.length === 1 && first) toast.error(`${first.name}: ${first.reason}`);
  else if (first) toast.error(`${countOf(failed.length, "file")} didn't upload.`, { description: `${first.name}: ${first.reason}` });
  if (uploaded.length === 1) toast.success(`Uploaded ${uploaded[0]}`);
  else if (uploaded.length > 1) toast.success(`Uploaded ${countOf(uploaded.length, "file")}`);
}

/**
 * Uploads files one after the other, each in its folder. What is picked while
 * an upload runs waits its turn. `onListing` gets the library after every file.
 * With `kinds`, other files are left out.
 */
export function useMediaUploads(onListing: (listing: AssetListing) => void, kinds?: AssetKind[]) {
  const [progress, setProgress] = useState<UploadProgress | null>(null);
  const queue = useRef<Batch[]>([]);
  const running = useRef(false);

  const run = useCallback(async () => {
    if (running.current) return;
    running.current = true;
    const uploaded: string[] = [];
    const failed: { name: string; reason: string }[] = [];
    let at = 0;
    for (let batch = queue.current.shift(); batch; batch = queue.current.shift()) {
      const waiting = () => queue.current.reduce((sum, next) => sum + next.files.length, 0);
      try {
        const ids = await foldersFor(batch);
        for (const [i, { file, folders }] of batch.files.entries()) {
          at++;
          const left = batch.files.length - i - 1;
          const show = (percent: number) => setProgress({ name: file.name, percent, at, total: at + left + waiting() });
          show(0);
          try {
            const ready = (await batch.single?.prepare?.(file)) ?? file;
            const { url, listing } = await uploadAsset(ready, show, ids.get(listed(folders)) ?? batch.folderId);
            onListing(listing);
            uploaded.push(file.name);
            const asset = listing.files.find((one) => one.url === url);
            if (asset) batch.single?.onUploaded(asset);
          } catch (error) {
            failed.push({ name: file.name, reason: (error as Error).message });
          }
        }
      } catch (error) {
        toast.error((error as Error).message);
      }
    }
    running.current = false;
    setProgress(null);
    tellResult(uploaded, failed);
  }, [onListing]);

  const upload = useCallback(
    (picked: PickedFile[], folderId: string | null, single?: SingleUpload) => {
      const { uploadable, skipped } = partitionUploadable(picked, kinds);
      if (skipped.length > 0) {
        const one = skipped.length === 1;
        toast.info(
          kinds
            ? `Skipped ${countOf(skipped.length, "file")} that can't be used here.`
            : `Skipped ${countOf(skipped.length, "file")} that ${one ? "isn't" : "aren't"} an image, sound, video, font or Lottie JSON.`,
        );
      }
      if (uploadable.length === 0) return;
      const loose = uploadable.length === 1 && uploadable[0]?.folders.length === 0;
      queue.current.push({ files: uploadable, folderId, single: loose ? single : undefined });
      void run();
    },
    [run, kinds],
  );

  return { progress, upload };
}
