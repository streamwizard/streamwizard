// Helpers for getting files into the media library: walking a dropped folder,
// and keeping out what the library would refuse anyway. Kept out of the
// component so they can be tested without a browser.

import { HIDDEN_CHARACTERS, MAX_FOLDER_NAME } from "@/schemas/assets";
import { kindFromMime, uploadMimeType, type AssetKind } from "@/lib/media/asset-mime";

/** A picked file, with the names of the folders it was in, outermost first. */
export interface PickedFile {
  file: File;
  folders: string[];
}

/**
 * Files worth sending: not hidden (.DS_Store and friends ride along in every
 * folder) and of a type the upload action accepts. The rest would each fail
 * with its own error toast, which is noise when someone drops a folder.
 * With `kinds`, only files of those kinds are worth it.
 */
export function partitionUploadable(picked: PickedFile[], kinds?: AssetKind[]): { uploadable: PickedFile[]; skipped: PickedFile[] } {
  const uploadable: PickedFile[] = [];
  const skipped: PickedFile[] = [];
  for (const item of picked) {
    const hidden = [...item.folders, item.file.name].some((name) => name.startsWith("."));
    const kind = kindFromMime(uploadMimeType(item.file));
    if (!hidden && kind && (!kinds || kinds.includes(kind))) uploadable.push(item);
    else skipped.push(item);
  }
  return { uploadable, skipped };
}

/** The files of an `<input type="file">`. One that picks a folder says where each file was in it. */
export function filesFromInput(files: FileList): PickedFile[] {
  return Array.from(files, (file) => ({
    file,
    folders: (file.webkitRelativePath || "").split("/").slice(0, -1).map(libraryFolderName),
  }));
}

/** A folder name from the computer as the library takes it. */
export function libraryFolderName(name: string): string {
  const clean = [...name.replaceAll(HIDDEN_CHARACTERS, "")].slice(0, MAX_FOLDER_NAME).join("").trim();
  return clean || "Folder";
}

/** The different folders the files were in, to make them once each. */
export function folderPaths(picked: PickedFile[]): string[][] {
  const paths = new Map(picked.map(({ folders }) => [folders.join("/"), folders]));
  return [...paths.values()].filter((path) => path.length > 0);
}

// The bits of the File and Directory Entries API a drop hands us. Declared
// here so the walk can be tested with plain objects.
interface FileEntryLike {
  isFile: true;
  isDirectory: false;
  file(success: (file: File) => void, error?: (err: unknown) => void): void;
}
interface DirectoryEntryLike {
  isFile: false;
  isDirectory: true;
  name: string;
  createReader(): {
    readEntries(success: (entries: EntryLike[]) => void, error?: (err: unknown) => void): void;
  };
}
export type EntryLike = FileEntryLike | DirectoryEntryLike;

/** Every file under the given entries, folders walked all the way down. */
export async function filesFromEntries(entries: EntryLike[], folders: string[] = []): Promise<PickedFile[]> {
  const out: PickedFile[] = [];
  for (const entry of entries) {
    if (entry.isFile) {
      out.push({ file: await new Promise<File>((resolve, reject) => entry.file(resolve, reject)), folders });
    } else {
      const reader = entry.createReader();
      const inside = [...folders, libraryFolderName(entry.name)];
      // readEntries hands a folder over in batches (100 at a time in Chrome)
      // and signals the end with an empty one.
      for (;;) {
        const batch = await new Promise<EntryLike[]>((resolve, reject) => reader.readEntries(resolve, reject));
        if (batch.length === 0) break;
        out.push(...(await filesFromEntries(batch, inside)));
      }
    }
  }
  return out;
}

/**
 * The files in a drop, with any folders in it expanded. The entries have to
 * be taken synchronously, inside the drop handler: the browser empties the
 * DataTransfer once the event returns.
 */
export function filesFromDrop(dataTransfer: DataTransfer): Promise<PickedFile[]> {
  const entries: EntryLike[] = [];
  for (const item of Array.from(dataTransfer.items ?? [])) {
    if (item.kind !== "file") continue;
    const entry = item.webkitGetAsEntry?.() as EntryLike | null | undefined;
    if (entry) entries.push(entry);
  }
  // Browsers without the entries API still fill dataTransfer.files.
  if (entries.length === 0) return Promise.resolve(filesFromInput(dataTransfer.files));
  return filesFromEntries(entries);
}
