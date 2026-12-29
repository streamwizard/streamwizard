import { MEDIA_SORTS, type MediaSort } from "@/lib/media/library";
import { storedChoice } from "@/lib/stored-choice";

/** Folders as a tree beside the files, or as cards above them. A phone always has the cards. */
export type MediaLayout = "sidebar" | "cards";
/** Files with a big picture, or as rows. */
export type MediaDisplay = "grid" | "list";

const oneOf =
  <T extends string>(choices: readonly T[]) =>
  (value: unknown): value is T =>
    choices.some((choice) => choice === value);

export const isMediaSort = oneOf<MediaSort>(MEDIA_SORTS.map((sort) => sort.key));

export const mediaLayout = storedChoice<MediaLayout>("media-layout", oneOf(["sidebar", "cards"]), "sidebar");
export const mediaDisplay = storedChoice<MediaDisplay>("media-display", oneOf(["grid", "list"]), "grid");
export const mediaSort = storedChoice<MediaSort>("media-sort", isMediaSort, "newest");
