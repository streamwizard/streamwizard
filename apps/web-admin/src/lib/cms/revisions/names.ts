import { supabaseAdmin } from "@repo/supabase/next/admin";
import type { Block } from "@repo/cms/diff/blocks";
import { selectCmsAssetsByIds } from "@repo/supabase/queries/cms/assets";
import { listCmsAuthors } from "@repo/supabase/queries/cms/authors";
import { listCmsContentTitles } from "@repo/supabase/queries/cms/content";
import { listCmsCategories, listCmsTags } from "@repo/supabase/queries/cms/taxonomy";
import { cmsAssetUrl } from "@/lib/cms/media/storage";
import type { ContentDiff, NameKind } from "./compare-content";

// Server-only. What the ids in a comparison are called, and where the
// pictures are. Only what changed is looked up.

/** Public URL by image id. An image that isn't here was deleted. */
export type RevisionImages = Record<string, string>;
/** Name by id, per kind. A name that isn't here was deleted. */
export type RevisionNames = Partial<Record<NameKind, Record<string, string>>>;

export async function loadNames(diff: ContentDiff): Promise<RevisionNames> {
  return loadNamesOf((kind) =>
    diff.fields.flatMap((field) => (field.kind === "items" && field.of === kind ? field.items.map((change) => change.item) : [])),
  );
}

/** What these are called. A kind without ids isn't looked up. */
export async function loadNamesOf(idsOf: (kind: NameKind) => string[]): Promise<RevisionNames> {
  const read = async (
    kind: NameKind,
    load: (ids: string[]) => PromiseLike<{ data: { id: string; name: string }[] | null; error: unknown }>,
  ) => {
    const ids = idsOf(kind);
    if (ids.length === 0) return [];
    const { data, error } = await load(ids);
    if (error) throw error;
    return [[kind, Object.fromEntries((data ?? []).map((row) => [row.id, row.name]))]];
  };
  const names = await Promise.all([
    read("author", () => listCmsAuthors(supabaseAdmin, true)),
    read("category", () => listCmsCategories(supabaseAdmin)),
    read("tag", () => listCmsTags(supabaseAdmin)),
    read("post", async (ids) => {
      const { data, error } = await listCmsContentTitles(supabaseAdmin, ids);
      return { data: data?.map((row) => ({ id: row.id, name: row.title.trim() || "Untitled" })) ?? null, error };
    }),
  ]);
  return Object.fromEntries(names.flat()) as RevisionNames;
}

/** The images in what changed: the cover, the social image and the blocks that aren't the same. */
export function changedImages(diff: ContentDiff): string[] {
  const ids = new Set<unknown>();
  const visit = (block: Block) => {
    if (block.type === "image") ids.add(block.attrs.assetId);
    block.children.forEach(visit);
  };
  for (const field of diff.fields) if (field.kind === "image") ids.add(field.from).add(field.to);
  for (const doc of [diff.body, ...diff.sections.map((section) => section.body)])
    for (const change of doc?.changes ?? []) {
      if (change.kind === "removed" || change.kind === "changed") visit(change.before);
      if (change.kind === "added" || change.kind === "changed") visit(change.after);
    }
  return [...ids].filter((id) => typeof id === "string");
}

export async function loadImages(diff: ContentDiff): Promise<RevisionImages> {
  const ids = changedImages(diff);
  if (ids.length === 0) return {};
  const { data, error } = await selectCmsAssetsByIds(supabaseAdmin, ids);
  if (error) throw error;
  return Object.fromEntries((data ?? []).map((asset) => [asset.id, cmsAssetUrl(asset.key)]));
}
