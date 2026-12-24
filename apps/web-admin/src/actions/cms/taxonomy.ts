"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { cmsTags, isValidSlug, slugify } from "@repo/cms";
import { supabaseAdmin } from "@repo/supabase/next/admin";
import {
  deleteCmsCategory,
  deleteCmsTag,
  mergeCmsTags,
  saveCmsCategory,
  saveCmsTag,
} from "@repo/supabase/queries/cms/taxonomy";
import { logged } from "@/lib/admin-log/logged";
import {
  CmsError,
  isUniqueViolation,
  parseCmsInput,
  requireCmsAdmin,
  throwContentError,
  toCmsActionError,
  type CmsActionResult,
} from "@/lib/cms/action";
import { mergeSchema, refreshChange, refreshMerge, savedSchema } from "@/lib/cms/publish/refresh-change";
import { cmsIdSchema } from "@/schemas/cms";

// Content section: categories and tags. Both are shared by blog posts and
// guides. Renaming one refreshes every public page that shows its name.

const CATEGORIES_PATH = "/content/categories";
const TAGS_PATH = "/content/tags";
const GONE = "That one doesn't exist anymore. Reload the page.";

const idSchema = cmsIdSchema(GONE);

/** A blank slug is made from the name. */
function resolveSlug(slug: string, name: string): string {
  const resolved = slug.trim() || slugify(name);
  if (!isValidSlug(resolved))
    throw new CmsError("Slugs use lowercase letters, numbers and single dashes, like obs-setup.");
  return resolved;
}

const categorySchema = z.object({
  name: z.string().trim().min(1, "Give it a name.").max(80, "Keep the name under 80 characters."),
  slug: z.string().max(80),
  description: z.string().trim().max(300, "Keep the description under 300 characters."),
  position: z.number().int().min(0).max(10_000),
});

type CategoryInput = z.input<typeof categorySchema>;

export async function saveCategoryAction(rawId: string | null, input: CategoryInput): Promise<CmsActionResult> {
  try {
    const actor = await requireCmsAdmin();
    const id = parseCmsInput(idSchema.nullable(), rawId);
    const parsed = parseCmsInput(categorySchema, input, "Check the fields.");
    const row = {
      name: parsed.name,
      slug: resolveSlug(parsed.slug, parsed.name),
      description: parsed.description || null,
      position: parsed.position,
    };

    const cacheTags = [cmsTags.taxonomy, ...(id ? [cmsTags.category(id)] : [])];
    const { data, error } = await logged(actor, id ? "cms.save-category" : "cms.create-category", { target: id }, () =>
      saveCmsCategory(supabaseAdmin, id, row, cacheTags),
    );
    if (isUniqueViolation(error)) throw new CmsError(`Another category already uses the slug "${row.slug}".`);
    if (error) throwContentError(error, { conflict: GONE, notFound: GONE });

    const { refresh_id, mode } = savedSchema.parse(data);
    await refreshChange(refresh_id, cacheTags, mode);
    revalidatePath(CATEGORIES_PATH);
    return { error: null };
  } catch (error) {
    return toCmsActionError(error, "save category", "Couldn't save the category. Try again?");
  }
}

export async function deleteCategoryAction(rawId: string): Promise<CmsActionResult> {
  try {
    const actor = await requireCmsAdmin();
    const id = parseCmsInput(idSchema, rawId);
    const cacheTags = [cmsTags.taxonomy, cmsTags.category(id), cmsTags.listAll];
    const { data: refreshId, error } = await logged(actor, "cms.delete-category", { target: id }, () =>
      deleteCmsCategory(supabaseAdmin, id, cacheTags),
    );
    if (error) throw error;
    await refreshChange(refreshId, cacheTags, "immediate");
    revalidatePath(CATEGORIES_PATH);
    return { error: null };
  } catch (error) {
    return toCmsActionError(error, "delete category", "Couldn't delete the category. Try again?");
  }
}

const tagSchema = z.object({
  name: z.string().trim().min(1, "Give it a name.").max(60, "Keep the name under 60 characters."),
  slug: z.string().max(80),
});

type TagInput = z.input<typeof tagSchema>;

const mergeInputSchema = z
  .object({ sourceId: idSchema, targetId: idSchema })
  .refine(({ sourceId, targetId }) => sourceId !== targetId, "Pick a different tag to merge into.");

export async function saveTagAction(rawId: string | null, input: TagInput): Promise<CmsActionResult> {
  try {
    const actor = await requireCmsAdmin();
    const id = parseCmsInput(idSchema.nullable(), rawId);
    const parsed = parseCmsInput(tagSchema, input, "Check the fields.");
    const row = { name: parsed.name, slug: resolveSlug(parsed.slug, parsed.name) };

    const cacheTags = [cmsTags.taxonomy, ...(id ? [cmsTags.tag(id)] : [])];
    const { data, error } = await logged(actor, id ? "cms.save-tag" : "cms.create-tag", { target: id }, () =>
      saveCmsTag(supabaseAdmin, id, row, cacheTags),
    );
    if (isUniqueViolation(error)) throw new CmsError(`Another tag already uses the slug "${row.slug}".`);
    if (error) throwContentError(error, { conflict: GONE, notFound: GONE });

    await refreshChange(savedSchema.parse(data).refresh_id, cacheTags);
    revalidatePath(TAGS_PATH);
    return { error: null };
  } catch (error) {
    return toCmsActionError(error, "save tag", "Couldn't save the tag. Try again?");
  }
}

interface CreateTagResult extends CmsActionResult {
  tag: { id: string; name: string } | null;
}

/** From the post editor's tag picker: a new tag by name, slug made from it. */
export async function createTagAction(name: string): Promise<CreateTagResult> {
  try {
    const actor = await requireCmsAdmin();
    const parsed = parseCmsInput(tagSchema, { name, slug: "" }, "Check the name.");
    const row = { name: parsed.name, slug: resolveSlug("", parsed.name) };
    const cacheTags = [cmsTags.taxonomy];
    const { data, error } = await logged(actor, "cms.create-tag", {}, () => saveCmsTag(supabaseAdmin, null, row, cacheTags));
    if (isUniqueViolation(error))
      throw new CmsError(`A tag with the slug "${row.slug}" already exists. Pick it from the list.`);
    if (error) throw error;
    const { id, refresh_id } = savedSchema.parse(data);
    // The site skips a tag it doesn't know yet on the posts that have it.
    await refreshChange(refresh_id, cacheTags);
    revalidatePath(TAGS_PATH);
    return { error: null, tag: { id, name: row.name } };
  } catch (error) {
    return { ...toCmsActionError(error, "create tag", "Couldn't add the tag. Try again?"), tag: null };
  }
}

export async function deleteTagAction(rawId: string): Promise<CmsActionResult> {
  try {
    const actor = await requireCmsAdmin();
    const id = parseCmsInput(idSchema, rawId);
    const cacheTags = [cmsTags.taxonomy, cmsTags.tag(id), cmsTags.listAll];
    const { data: refreshId, error } = await logged(actor, "cms.delete-tag", { target: id }, () => deleteCmsTag(supabaseAdmin, id, cacheTags));
    if (error) throw error;
    await refreshChange(refreshId, cacheTags, "immediate");
    revalidatePath(TAGS_PATH);
    return { error: null };
  } catch (error) {
    return toCmsActionError(error, "delete tag", "Couldn't delete the tag. Try again?");
  }
}

/**
 * Folds `sourceId` into `targetId`: every post with the source tag, live
 * copies included, gets the target tag, then the source tag is deleted. One
 * transaction, and no post counts as edited.
 */
export async function mergeTagsAction(rawSourceId: string, rawTargetId: string): Promise<CmsActionResult> {
  try {
    const actor = await requireCmsAdmin();
    const { sourceId, targetId } = parseCmsInput(mergeInputSchema, { sourceId: rawSourceId, targetId: rawTargetId });

    const cacheTags = [cmsTags.taxonomy];
    const { data, error } = await logged(actor, "cms.merge-tags", { target: targetId }, () =>
      mergeCmsTags(supabaseAdmin, sourceId, targetId, cacheTags),
    );
    if (error) throwContentError(error, { conflict: GONE, notFound: GONE });
    await refreshMerge(cacheTags, mergeSchema.parse(data));
    revalidatePath(TAGS_PATH);
    return { error: null };
  } catch (error) {
    return toCmsActionError(error, "merge tags", "Couldn't merge the tags. Try again?");
  }
}
