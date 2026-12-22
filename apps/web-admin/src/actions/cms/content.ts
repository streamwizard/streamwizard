"use server";

import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { EMPTY_CHALLENGE_FIELDS, asContentType, isFutureDoc, parseFootprint, pathsForChange, tagsForChange } from "@repo/cms";
import { trackCmsEvent } from "@repo/metrics";
import type { Json } from "@repo/supabase/types/supabase";
import { supabaseAdmin } from "@repo/supabase/next/admin";
import { logPlatformEvent } from "@repo/supabase/queries/platform/events";
import {
  getCmsBodyStamps,
  getCmsContentSummary,
  insertCmsContent,
  restoreCmsRevision,
  saveCmsDraft,
  selectCmsDraftSavedAt,
  selectCmsAuthorForUser,
  selectCmsRevisionSettings,
  selectCmsSettings,
  trashCmsContent,
  untrashCmsContent,
} from "@repo/supabase/queries/cms/content";
import {
  CmsError,
  parseCmsInput,
  requireCmsAdmin,
  throwContentError,
  toCmsActionError,
  type CmsActionResult,
} from "@/lib/cms/action";
import { classifyContentError } from "@/lib/cms/publish/content-errors";
import {
  DRAFT_SAVE_KINDS,
  deriveDraft,
  draftSchema,
  emptyDraft,
  placeholderSlug,
  type ContentDraft,
  type ContentType,
  type DraftSaveKind,
} from "@/lib/cms/draft";
import { leftOutSchema, type LeftOut } from "@/lib/cms/editor/left-out";
import { findTemplate } from "@/lib/cms/editor/templates";
import { revalidateCms } from "@/lib/cms/publish/revalidate";
import {
  RESTORE_SETTINGS,
  restoredSchema,
  restoreNotes,
  restoreOptions,
  type RestoreOption,
  type RestoreSetting,
} from "@/lib/cms/restore/restore-settings";
import { actorIdentity } from "@/lib/platform-events";
import { cmsIdSchema, contentTypeSchema, lockVersionSchema } from "@/schemas/cms";

// Content section: blog posts, guides and challenges, the working copy. Nothing here
// changes the live site except the trash (it takes a live post down).
// Publishing lives in its own actions.

const CONTENT_PATH = "/content";
const GONE = "That post doesn't exist anymore, or it's in the trash.";

const REVISION_GONE = "That revision doesn't exist anymore.";
const CHANGED = "The post changed since you opened it. Reload and try again.";

const NEWER = "This post was made with a newer version of the editor. Reload the page to edit it.";

const idSchema = cmsIdSchema(GONE);

const createSchema = z.object({ type: contentTypeSchema, templateId: z.string().max(80).optional() });
const saveDraftSchema = z.object({
  id: idSchema,
  type: contentTypeSchema,
  lockVersion: lockVersionSchema,
  draft: draftSchema,
  kind: z.enum(DRAFT_SAVE_KINDS),
});
const revisionSchema = z.object({ id: idSchema, revisionId: cmsIdSchema(REVISION_GONE) });
const restoreSchema = revisionSchema.extend({
  lockVersion: lockVersionSchema,
  settings: z.array(z.enum(RESTORE_SETTINGS)).max(RESTORE_SETTINGS.length),
});
const trashSchema = z.object({ id: idSchema, lockVersion: lockVersionSchema.nullable() });

interface CreateContentResult extends CmsActionResult {
  id: string | null;
}

/**
 * A fresh draft, optionally from a template. The admin's own author profile
 * is credited when they have one.
 */
export async function createContentAction(rawType: ContentType, rawTemplateId?: string): Promise<CreateContentResult> {
  try {
    const actor = await requireCmsAdmin();
    const { type, templateId } = parseCmsInput(createSchema, { type: rawType, templateId: rawTemplateId });
    const slug = placeholderSlug();
    // The database requires a challenge to carry its fields from the start.
    const challenge = type === "challenge" ? (EMPTY_CHALLENGE_FIELDS as unknown as Json) : null;
    const { data, error } = await insertCmsContent(supabaseAdmin, { type, slug, createdBy: actor, challenge });
    if (error) throw error;

    const { data: author } = await selectCmsAuthorForUser(supabaseAdmin, actor);
    const template = findTemplate(type, templateId);
    if (author || template) {
      // Through deriveDraft like any other save, so a template's content is
      // cleaned, counted and anchored the same way typed content is.
      const content = template?.build();
      const derived = content
        ? deriveDraft(type, {
            ...emptyDraft(),
            summary: content.summary,
            body: content.body,
            prerequisites: content.prerequisites,
            sections: content.sections.map((section) => ({
              id: randomUUID(),
              title: section.title,
              anchor: null,
              body: section.body,
            })),
          })
        : null;
      await saveCmsDraft(supabaseAdmin, {
        contentId: data.id,
        actorId: actor,
        expectedLockVersion: 0,
        fields: derived ? (derived.fields as Record<string, Json>) : {},
        sections: derived && type === "guide" ? (derived.sections as unknown as Json) : null,
        authorIds: author ? [author.id] : null,
        categoryIds: null,
        tagIds: null,
        relatedIds: null,
        revision: "none",
      });
    }
    revalidatePath(CONTENT_PATH);
    return { error: null, id: data.id };
  } catch (error) {
    return { ...toCmsActionError(error, "create content", "Couldn't create the draft. Try again?"), id: null };
  }
}

interface SaveDraftResult extends CmsActionResult {
  /** Someone else saved since this editor loaded it. Nothing was written. */
  conflict: boolean;
  lockVersion: number | null;
  /** When the content last changed. Older than this save when it changed nothing. */
  savedAt: string | null;
  /** Blocks or links the cleaner had to drop. */
  removed: number;
  /** Tags, images and the like that were deleted since the editor loaded them. The rest is saved. */
  leftOut: LeftOut | null;
}

const savedSchema = z.object({ lock_version: z.number(), updated_at: z.string(), left_out: leftOutSchema.optional() });

/** Saves the whole draft in one transaction. */
export async function saveContentDraftAction(
  rawId: string,
  rawType: ContentType,
  rawLockVersion: number,
  rawDraft: ContentDraft,
  rawKind: DraftSaveKind,
): Promise<SaveDraftResult> {
  const failed = (result: CmsActionResult, conflict = false): SaveDraftResult => ({
    ...result,
    conflict,
    lockVersion: null,
    savedAt: null,
    removed: 0,
    leftOut: null,
  });
  // A session that ended isn't a save that failed.
  let admin = false;
  try {
    const actor = await requireCmsAdmin();
    admin = true;
    const { id, type, lockVersion, draft, kind } = parseCmsInput(
      saveDraftSchema,
      { id: rawId, type: rawType, lockVersion: rawLockVersion, draft: rawDraft, kind: rawKind },
      "Something in the draft doesn't fit. Check the fields.",
    );

    // What a newer deploy stored holds parts this one can't read, and saving
    // here would drop them. A newer save after this check raises the lock
    // version, so it ends as a conflict below.
    const { data: stored, error: stampError } = await getCmsBodyStamps(supabaseAdmin, id);
    if (stampError) throw stampError;
    if (stored && [stored, ...stored.sections].some(isFutureDoc)) throw new CmsError(NEWER);

    const derived = deriveDraft(type, draft as ContentDraft);
    const { data, error } = await saveCmsDraft(supabaseAdmin, {
      contentId: id,
      actorId: actor,
      expectedLockVersion: lockVersion,
      fields: derived.fields as Record<string, Json>,
      sections: (derived.sections as unknown as Json) ?? null,
      authorIds: draft.authorIds,
      categoryIds: draft.categoryIds,
      tagIds: draft.tagIds,
      relatedIds: draft.relatedIds,
      revision: kind,
    });
    if (error) {
      if (classifyContentError(error).kind === "conflict") {
        trackCmsEvent("save_conflict");
        return failed({ error: "Someone else saved this post. Reload to get their changes." }, true);
      }
      throwContentError(error, { conflict: CHANGED, notFound: GONE });
    }
    const result = savedSchema.parse(data);
    // The save landed either way: without this time, its own is close enough.
    const { data: saved } = await selectCmsDraftSavedAt(supabaseAdmin, id, result.lock_version);
    return {
      error: null,
      conflict: false,
      lockVersion: result.lock_version,
      savedAt: saved?.draft_saved_at ?? result.updated_at,
      removed: derived.removed.reduce((count, entry) => count + entry.issues.length, 0),
      leftOut: result.left_out ?? null,
    };
  } catch (error) {
    if (admin) trackCmsEvent("save_failed");
    return failed(toCmsActionError(error, "save draft", "Couldn't save. Your changes are still here, try again?"));
  }
}

export interface RestoreOptionsResult extends CmsActionResult {
  /** The version's settings that differ from now. Null when they couldn't be loaded. */
  settings: RestoreOption[] | null;
  /** When a scheduled post goes live, and a restored version with it. */
  goesLiveAt: string | null;
}

/** What the restore dialog lists: the settings that only come back when asked. */
export async function loadRestoreOptionsAction(rawId: string, rawRevisionId: string): Promise<RestoreOptionsResult> {
  try {
    await requireCmsAdmin();
    const { id, revisionId } = parseCmsInput(revisionSchema, { id: rawId, revisionId: rawRevisionId });
    const [now, then] = await Promise.all([
      selectCmsSettings(supabaseAdmin, id),
      selectCmsRevisionSettings(supabaseAdmin, id, revisionId),
    ]);
    if (now.error) throw now.error;
    if (then.error) throw then.error;
    if (!now.data) throw new CmsError(GONE);
    if (!then.data) throw new CmsError(REVISION_GONE);
    return {
      error: null,
      settings: restoreOptions(then.data, now.data),
      goesLiveAt: now.data.status === "scheduled" ? now.data.publish_at : null,
    };
  } catch (error) {
    const failure = toCmsActionError(error, "load restore options", "Couldn't load that revision. Try again?");
    return { ...failure, settings: null, goesLiveAt: null };
  }
}

interface RestoreResult extends CmsActionResult {
  /** What didn't come back, a sentence each. */
  notes: string[];
}

export async function restoreRevisionAction(
  rawId: string,
  rawLockVersion: number,
  rawRevisionId: string,
  rawSettings: RestoreSetting[],
): Promise<RestoreResult> {
  try {
    const actor = await requireCmsAdmin();
    const { id, lockVersion, revisionId, settings } = parseCmsInput(restoreSchema, {
      id: rawId,
      lockVersion: rawLockVersion,
      revisionId: rawRevisionId,
      settings: rawSettings,
    });
    const { data, error } = await restoreCmsRevision(supabaseAdmin, id, actor, lockVersion, revisionId, settings);
    if (error) throwContentError(error, { conflict: CHANGED, notFound: REVISION_GONE });
    revalidatePath(`${CONTENT_PATH}/${id}`, "layout");
    return { error: null, notes: restoreNotes(restoredSchema.parse(data)) };
  } catch (error) {
    return { ...toCmsActionError(error, "restore revision", "Couldn't restore that revision. Try again?"), notes: [] };
  }
}

/** Into the trash. A live post comes off the site right away. */
export async function trashContentAction(rawId: string, rawLockVersion: number | null): Promise<CmsActionResult> {
  try {
    const actor = await requireCmsAdmin();
    const { id, lockVersion } = parseCmsInput(trashSchema, { id: rawId, lockVersion: rawLockVersion });
    const { data: summary } = await getCmsContentSummary(supabaseAdmin, id);
    const { data, error } = await trashCmsContent(supabaseAdmin, id, actor, lockVersion);
    if (error) {
      const failure = classifyContentError(error);
      if (failure.kind === "conflict") throw new CmsError(CHANGED);
      if (failure.kind === "not_found") return { error: null };
      throw error;
    }
    const trashed = data as { before?: unknown; refresh_id?: number | null } | null;
    const before = parseFootprint(trashed?.before);
    await revalidateCms(tagsForChange(before, null), "immediate", {
      indexNow: pathsForChange(before, null),
      queuedId: trashed?.refresh_id,
    });
    if (summary) {
      await logPlatformEvent(
        supabaseAdmin,
        {
          type: "content.trashed",
          actorUserId: actor,
          payload: {
            content_id: id,
            content_type: asContentType(summary.type),
            title: summary.title,
            slug: summary.slug,
            was_public: before !== null,
            ...(await actorIdentity(actor)),
          },
        },
        "cms.trash",
      );
    }
    revalidatePath(CONTENT_PATH, "layout");
    return { error: null };
  } catch (error) {
    return toCmsActionError(error, "trash content", "Couldn't move it to the trash. Try again?");
  }
}

/** Back from the trash, as a draft. */
export async function untrashContentAction(rawId: string): Promise<CmsActionResult> {
  try {
    await requireCmsAdmin();
    const id = parseCmsInput(idSchema, rawId);
    const { error } = await untrashCmsContent(supabaseAdmin, id);
    if (error) throw error;
    revalidatePath(CONTENT_PATH, "layout");
    return { error: null };
  } catch (error) {
    return toCmsActionError(error, "untrash content", "Couldn't restore it. Try again?");
  }
}
