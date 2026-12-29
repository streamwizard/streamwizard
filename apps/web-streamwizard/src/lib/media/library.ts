// What the media library shows, worked out in the browser: the whole library
// is loaded at once, so browsing, searching and sorting need no request.

import type { AssetKind } from "@/lib/media/asset-mime";
import type { AssetListing, MediaFolder, UserAsset } from "@/types/media";

type Library = Pick<AssetListing, "files" | "folders">;

export interface MediaMove {
  assetIds: string[];
  folderIds: string[];
}

/** The open place that is no folder: every file, whatever folder it is in. Folder ids are UUIDs. */
export const ALL_MEDIA = "all";
/** What the top level is called. Its id is null. */
export const TOP_FOLDER = "Main folder";

/** The folder something new goes in. */
export const folderForNew = (place: string | null): string | null => (place === ALL_MEDIA ? null : place);

export type MediaType = "all" | "image" | "audio" | "video" | "more";

export const MEDIA_TYPES: ReadonlyArray<{ key: MediaType; label: string; kinds: AssetKind[] }> = [
  { key: "all", label: "All", kinds: ["image", "audio", "video", "font", "lottie"] },
  { key: "image", label: "Images", kinds: ["image"] },
  { key: "audio", label: "Sounds", kinds: ["audio"] },
  { key: "video", label: "Videos", kinds: ["video"] },
  { key: "more", label: "More", kinds: ["font", "lottie"] },
];

const kindsOf = (type: MediaType): AssetKind[] => MEDIA_TYPES.find((option) => option.key === type)?.kinds ?? [];

export type MediaSort = "newest" | "oldest" | "name" | "size";

export const MEDIA_SORTS: ReadonlyArray<{ key: MediaSort; label: string }> = [
  { key: "newest", label: "Newest" },
  { key: "oldest", label: "Oldest" },
  { key: "name", label: "Name" },
  { key: "size", label: "Largest" },
];

export const KIND_LABELS: Record<AssetKind, string> = {
  image: "Image",
  audio: "Sound",
  video: "Video",
  font: "Font",
  lottie: "Animation",
};

/** "2 files", "1 file". */
export const countOf = (count: number, one: string): string => `${count} ${one}${count === 1 ? "" : "s"}`;

/** ".png", or nothing for a name without one. */
export function fileExtension(name: string): string {
  return /\.[a-zA-Z0-9]{1,10}$/.exec(name)?.[0] ?? "";
}

export const withoutExtension = (name: string): string => name.slice(0, name.length - fileExtension(name).length) || name;

// "Alert 2" before "Alert 10", the way a person would list them.
export const compareNames = (a: string, b: string): number =>
  a.localeCompare(b, undefined, { sensitivity: "base", numeric: true });

export function subfolders(folders: MediaFolder[], parentId: string | null): MediaFolder[] {
  return folders.filter((folder) => folder.parent_folder_id === parentId).sort((a, b) => compareNames(a.name, b.name));
}

/** From the top level down to the folder itself. Empty for the top level and for a folder that is gone. */
export function folderPath(folders: MediaFolder[], folderId: string | null): MediaFolder[] {
  const byId = new Map(folders.map((folder) => [folder.id, folder]));
  const path: MediaFolder[] = [];
  let folder = folderId ? byId.get(folderId) : undefined;
  while (folder && !path.includes(folder)) {
    path.unshift(folder);
    folder = folder.parent_folder_id ? byId.get(folder.parent_folder_id) : undefined;
  }
  return path;
}

/** "Alerts / Raids". */
export const folderPathName = (folders: MediaFolder[], folderId: string | null): string =>
  folderPath(folders, folderId)
    .map((folder) => folder.name)
    .join(" / ");

/** The folder and everything below it. */
export function folderAndBelow(folders: MediaFolder[], folderId: string): Set<string> {
  const found = new Set([folderId]);
  // A set also hands out what is added while it is walked.
  for (const id of found) {
    for (const folder of folders) if (folder.parent_folder_id === id) found.add(folder.id);
  }
  return found;
}

/** "3 files, 2 folders" for what is right in a folder. A click on it shows exactly that. */
export function folderContents(library: Library, folderId: string | null): string {
  const files = library.files.filter((file) => file.folder_id === folderId).length;
  const below = library.folders.filter((folder) => folder.parent_folder_id === folderId).length;
  if (files === 0 && below === 0) return "Empty";
  return [files > 0 && countOf(files, "file"), below > 0 && countOf(below, "folder")].filter(Boolean).join(", ");
}

/** The library as it will be after a move, to show it before the server answers. */
export function afterMove<T extends Library>(library: T, move: MediaMove, targetId: string | null): T {
  return {
    ...library,
    files: library.files.map((file) => (move.assetIds.includes(file.id) ? { ...file, folder_id: targetId } : file)),
    folders: library.folders.map((folder) => (move.folderIds.includes(folder.id) ? { ...folder, parent_folder_id: targetId } : folder)),
  };
}

/** Whether a move changes anything and is possible: no folder goes into itself or below itself. */
export function canMove(library: Library, move: MediaMove, targetId: string | null): boolean {
  for (const id of move.folderIds) if (targetId && folderAndBelow(library.folders, id).has(targetId)) return false;
  return (
    library.files.some((file) => move.assetIds.includes(file.id) && file.folder_id !== targetId) ||
    library.folders.some((folder) => move.folderIds.includes(folder.id) && folder.parent_folder_id !== targetId)
  );
}

function compareFiles(sort: MediaSort): (a: UserAsset, b: UserAsset) => number {
  switch (sort) {
    case "newest":
      return (a, b) => Date.parse(b.created_at) - Date.parse(a.created_at);
    case "oldest":
      return (a, b) => Date.parse(a.created_at) - Date.parse(b.created_at);
    case "name":
      return (a, b) => compareNames(a.file_name, b.file_name);
    case "size":
      return (a, b) => b.size_bytes - a.size_bytes;
  }
}

export interface MediaView {
  /** A folder, null for the top level, or `ALL_MEDIA`. */
  folderId: string | null;
  query: string;
  type: MediaType;
  sort: MediaSort;
}

/**
 * The files to show. A search looks through the whole library, a type through
 * this folder and everything below it, and without either it is only what is
 * right in this folder. In `ALL_MEDIA` it is always everything.
 */
export function visibleFiles(library: Library, view: MediaView): UserAsset[] {
  const needle = view.query.trim().toLowerCase();
  const kinds = kindsOf(view.type);
  const everywhere = view.folderId === ALL_MEDIA;
  const below = view.folderId && !everywhere ? folderAndBelow(library.folders, view.folderId) : null;
  return library.files
    .filter((file) => {
      if (!kinds.includes(file.kind)) return false;
      if (needle) return file.file_name.toLowerCase().includes(needle);
      if (view.type !== "all") return !below || (file.folder_id !== null && below.has(file.folder_id));
      return everywhere || file.folder_id === view.folderId;
    })
    .sort(compareFiles(view.sort));
}

/** The folders to show with them: the ones here, or the ones a search finds. A type shows files only. */
export function visibleFolders(folders: MediaFolder[], view: MediaView): MediaFolder[] {
  const needle = view.query.trim().toLowerCase();
  if (view.type !== "all") return [];
  if (!needle) return subfolders(folders, view.folderId);
  return folders
    .filter((folder) => folder.name.toLowerCase().includes(needle))
    .sort((a, b) => compareNames(a.name, b.name));
}

/** The next folder to make for a path, or the id of its last folder once all of them are there. */
export function missingFolder(
  folders: MediaFolder[],
  parentId: string | null,
  path: string[],
): { done: true; folderId: string } | { done: false; name: string; parentId: string | null } {
  let at = parentId;
  for (const name of path) {
    // Names are compared like the database does.
    const next = folders.find((folder) => folder.parent_folder_id === at && folder.name.toLowerCase() === name.toLowerCase());
    if (!next) return { done: false, name, parentId: at };
    at = next.id;
  }
  if (at === null) throw new Error("A folder path needs at least one name");
  return { done: true, folderId: at };
}
