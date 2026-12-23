import { asContentType, type ContentStatus, type ContentType } from "@repo/cms";
import { CONTENT_STATUS_LABELS, CONTENT_TYPE_LABELS } from "@/lib/cms/content-types";

// Where an image is used, in the words of the media library. Pure. The rows
// come from cms_asset_usage, the same list that decides what may be deleted.

/** In the order they are named. */
const PLACES = ["avatar", "cover", "share_image", "text", "section", "live", "planned", "version"] as const;
type Place = (typeof PLACES)[number];

interface UsageRow {
  asset_id: string;
  used_by: string;
  type: string;
  title: string;
  status: string;
  deleted: boolean;
  places: string[];
  sections: string[];
  versions: number;
}

/** One post or author that uses an image. */
export interface ImageUse {
  id: string;
  title: string;
  /** Where to change it. */
  href: string;
  /** "Guide, published": what it is. */
  what: string;
  /** "Cover, text, live version": where in it the image is. */
  where: string;
  /** Nothing but saved versions of this post has it. */
  onlyVersions: boolean;
  /** It is the post's share image. */
  shared: boolean;
}

const versionCount = (count: number) => (count === 1 ? "1 old version" : `${count} old versions`);

function placeName(place: Place, row: UsageRow): string {
  switch (place) {
    case "avatar":
      return "avatar";
    case "cover":
      return "cover";
    case "share_image":
      return "share image";
    case "text":
      return "text";
    case "section": {
      const names = row.sections.map((title) => `“${title.trim() || "Untitled section"}”`);
      return `section ${names.join(", ")}`;
    }
    case "live":
      return "live version";
    case "planned":
      return "planned update";
    case "version":
      return versionCount(row.versions);
  }
}

function toUse(row: UsageRow): ImageUse {
  const places = PLACES.filter((place) => row.places.includes(place));
  const onlyVersions = places.length === 1 && places[0] === "version";
  const where = places.map((place) => placeName(place, row)).join(", ");
  const base = { id: row.used_by, where: where.charAt(0).toUpperCase() + where.slice(1), onlyVersions, shared: places.includes("share_image") };
  if (row.type === "author") {
    return {
      ...base,
      title: row.title,
      href: `/content/authors/${row.used_by}`,
      what: row.deleted ? "Author, deleted" : "Author",
    };
  }
  const type: ContentType = asContentType(row.type);
  const { name, untitled } = CONTENT_TYPE_LABELS[type];
  return {
    ...base,
    title: row.title.trim() || untitled,
    // A post in the trash has no editor: the list is where it can come back.
    href: row.deleted
      ? `/content?trash=1&q=${row.used_by}`
      : onlyVersions
        ? `/content/${row.used_by}/revisions`
        : `/content/${row.used_by}`,
    what: `${name}, ${row.deleted ? "in the trash" : CONTENT_STATUS_LABELS[row.status as ContentStatus].toLowerCase()}`,
  };
}

/** The uses of each image, by its id. Old versions come last. An image that isn't in it is unused. */
export function imageUses(rows: readonly UsageRow[]): Map<string, ImageUse[]> {
  const byImage = new Map<string, ImageUse[]>();
  for (const row of rows) byImage.set(row.asset_id, [...(byImage.get(row.asset_id) ?? []), toUse(row)]);
  for (const uses of byImage.values()) {
    uses.sort((a, b) => Number(a.onlyVersions) - Number(b.onlyVersions) || a.title.localeCompare(b.title));
  }
  return byImage;
}

/** unused: free to delete. versions: only saved versions have it. used: it's in a post or an avatar now. */
export type UsageState = "unused" | "versions" | "used";

export function usageState(uses: readonly ImageUse[]): UsageState {
  if (uses.length === 0) return "unused";
  return uses.every((use) => use.onlyVersions) ? "versions" : "used";
}

/** "Used in 3 places", on the image's card. Posts that only have it in old versions don't count, unless they're all there is. */
export function usageLabel(uses: readonly ImageUse[]): string {
  const state = usageState(uses);
  if (state === "unused") return "Unused";
  if (state === "versions") return "Only in old versions";
  const count = uses.filter((use) => !use.onlyVersions).length;
  return `Used in ${count} place${count === 1 ? "" : "s"}`;
}
