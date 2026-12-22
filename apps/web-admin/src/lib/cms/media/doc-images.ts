import { walk, type Doc, type DocNode } from "@repo/cms";
import type { ContentDraft } from "@/lib/cms/draft";

// An image in a text points at its id, and also has the address and pixel size
// its file had when it was put there. Only the editor uses those: the site looks
// the file up by id. Once the image is replaced they are out of date.

/** What an image's file is now. */
export interface ImageFile {
  src: string;
  width: number | null;
  height: number | null;
}

function mapImages<T extends Doc | DocNode>(node: T, change: (attrs: Record<string, unknown>) => Record<string, unknown>): T {
  return {
    ...node,
    ...(node.type === "image" && node.attrs ? { attrs: change(node.attrs) } : {}),
    ...(node.content ? { content: node.content.map((child) => mapImages(child, change)) } : {}),
  };
}

function mapDraft(draft: ContentDraft, change: Parameters<typeof mapImages>[1]): ContentDraft {
  return {
    ...draft,
    body: mapImages(draft.body, change),
    sections: draft.sections.map((section) => ({ ...section, body: mapImages(section.body, change) })),
  };
}

/** The ids of the images in a draft: the cover and share image first, then the ones in its texts. */
export function draftImageIds(draft: ContentDraft): string[] {
  const ids = new Set<unknown>([draft.coverAssetId, draft.ogAssetId]);
  for (const doc of [draft.body, ...draft.sections.map((section) => section.body)])
    walk(doc, (node) => node.type === "image" && ids.add(node.attrs?.assetId));
  return [...ids].filter((id) => typeof id === "string");
}

/** The draft with each image's file as it is now. An image that isn't in `files` stays as it was. */
export function withCurrentFiles(draft: ContentDraft, files: ReadonlyMap<string, ImageFile>): ContentDraft {
  return mapDraft(draft, (attrs) => {
    const file = files.get(String(attrs.assetId));
    return file ? { ...attrs, ...file } : attrs;
  });
}

/** The draft with images by their id only, to compare two: another file of the same image is no edit. */
export function withoutFiles(draft: ContentDraft): ContentDraft {
  return mapDraft(draft, (attrs) =>
    Object.fromEntries(Object.entries(attrs).filter(([name]) => !["src", "width", "height"].includes(name))),
  );
}
