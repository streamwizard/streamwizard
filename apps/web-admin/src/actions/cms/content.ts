"use server";

import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { CONTENT_TYPES, EMPTY_CHALLENGE_FIELDS, asContentType, parseFootprint, pathsForChange, tagsForChange } from "@repo/cms";
import { reportError } from "@repo/sentry";
import type { Json } from "@repo/supabase/types/supabase";
import { supabaseAdmin } from "@repo/supabase/next/admin";
import { logPlatformEvent } from "@repo/supabase/queries/platform/events";
import { getCmsContentSummary, insertCmsContent, saveCmsDraft, selectCmsAuthorForUser } from "@repo/supabase/queries/cms/content";
import { trashCmsContent, untrashCmsContent } from "@repo/supabase/queries/cms/publishing";
import { restoreCmsRevision, selectCmsRevisionSettings, selectCmsSettings } from "@repo/supabase/queries/cms/revisions";
import { logged } from "@/lib/admin-log/logged";
import {
  CmsError,
  parseCmsInput,
  readDone,
  requireCmsAdmin,
  throwContentError,
  toCmsActionError,
  type CmsActionResult,
} from "@/lib/cms/action";
import { classifyContentError } from "@/lib/cms/publish/content-errors";
import {
  deriveDraft,
  emptyDraft,
  placeholderSlug,
  type ContentDraft,
  type ContentType,
  type DraftSaveKind,
} from "@/lib/cms/draft";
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
import {
  BAD_DRAFT,
  CHANGED,
  saveDraft,
  saveDraftRequestSchema,
  saveDraftSchema,
  type SaveDraftRequest,
  type SaveDraftResult,
} from "@/lib/cms/save-draft";
import { GONE } from "@/lib/cms/their-version";
import { actorIdentity } from "@/lib/platform-events";
import { cmsIdSchema, contentTypeSchema, lockVersionSchema } from "@/schemas/cms";

// Content section: blog posts, guides and challenges, the working copy. Nothing here
// changes the live site except the trash (it takes a live post down).
// Publishing lives in its own actions.

const CONTENT_PATH = "/content";
const NOT_FILLED_IN = "Your draft is here, but the template or your byline may be missing. If so, start a new one.";
const REVISION_GONE = "That revision doesn't exist anymore.";

const idSchema = cmsIdSchema(GONE);

const createSchema = z.object({ type: contentTypeSchema, templateId: z.string().max(80).optional() });
const revisionSchema = z.object({ id: idSchema, revisionId: cmsIdSchema(REVISION_GONE) });
const restoreSchema = revisionSchema.extend({
  lockVersion: lockVersionSchema,
  settings: z.array(z.enum(RESTORE_SETTINGS)).max(RESTORE_SETTINGS.length),
});
/** What cms_trash returns. `before` is a footprint, for parseFootprint: null when it wasn't on the site. */
const trashedSchema = z.object({ before: z.unknown(), refresh_id: z.number().nullish() });
const trashSchema = z.object({ id: idSchema, lockVersion: lockVersionSchema.nullable() });

interface CreateContentResult extends CmsActionResult {
  id: string | null;
  /** The post is there, but not everything that belongs in it. */
  note: string | null;
}

/**
 * A fresh draft, optionally from a template. The admin's own author profile
 * is credited when they have one.
 */
export async function createContentAction(rawType: ContentType, rawTemplateId?: string): Promise<CreateContentResult> {
  try {
    const actor = await requireCmsAdmin();
    const { type, templateId } = parseCmsInput(createSchema, { type: rawType, templateId: rawTemplateId });
    const { data: author, error: authorError } = await selectCmsAuthorForUser(supabaseAdmin, actor);
    if (authorError) throw authorError;
    const slug = placeholderSlug();
    // The database requires a post with challenge blocks to carry its fields from the start.
    const challenge = CONTENT_TYPES[type].hasChallengeBlocks ? (EMPTY_CHALLENGE_FIELDS as unknown as Json) : null;
    const { data, error } = await logged(actor, "cms.create", (created) => ({ target: created.data?.id }), () =>
      insertCmsContent(supabaseAdmin, { type, slug, createdBy: actor, challenge }),
    );
    if (error) throw error;

    let note: string | null = null;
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
      const { error: saveError } = await saveCmsDraft(supabaseAdmin, {
        contentId: data.id,
        actorId: actor,
        expected: { lockVersion: 0 },
        fields: derived ? (derived.fields as Record<string, Json>) : {},
        sections: (derived?.sections ?? null) as unknown as Json,
        authorIds: author ? [author.id] : null,
        categoryIds: null,
        tagIds: null,
        relatedIds: null,
        revision: "none",
      });
      // The post exists by now, so it opens all the same.
      if (saveError) {
        reportError(saveError, "cms.fill-new-draft", { contentId: data.id });
        note = NOT_FILLED_IN;
      }
    }
    revalidatePath(CONTENT_PATH);
    return { error: null, id: data.id, note };
  } catch (error) {
    return { ...toCmsActionError(error, "create content", "Couldn't create the draft. Try again?"), id: null, note: null };
  }
}

/**
 * Saves the whole draft in one transaction, checked on lock_version. Only for
 * tabs opened before saveDraftAction: delete it a release later.
 */
export async function saveContentDraftAction(
  rawId: string,
  rawType: ContentType,
  rawLockVersion: number,
  rawDraft: ContentDraft,
  rawKind: DraftSaveKind,
): Promise<SaveDraftResult> {
  return saveDraft(() => {
    const { lockVersion, ...input } = parseCmsInput(
      saveDraftSchema.extend({ lockVersion: lockVersionSchema }),
      { id: rawId, type: rawType, lockVersion: rawLockVersion, draft: rawDraft, kind: rawKind },
      BAD_DRAFT,
    );
    return { ...input, expected: { lockVersion } };
  });
}

/** Saves the whole draft in one transaction, checked on the version of the text it was written on. */
export async function saveDraftAction(raw: SaveDraftRequest): Promise<SaveDraftResult> {
  return saveDraft(() => {
    const { contentVersion, editorId, saveNumber, ...input } = parseCmsInput(saveDraftRequestSchema, raw, BAD_DRAFT);
    return { ...input, expected: { contentVersion, editorId, saveNumber } };
  });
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
  /** The post's new lock version. Null when nothing was restored. */
  lockVersion: number | null;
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
    const { data, error } = await logged(actor, "cms.restore-revision", { target: id }, () =>
      restoreCmsRevision(supabaseAdmin, id, actor, lockVersion, revisionId, settings),
    );
    if (error) throwContentError(error, { conflict: CHANGED, notFound: REVISION_GONE });
    revalidatePath(`${CONTENT_PATH}/${id}`, "layout");
    const restored = restoredSchema.parse(data);
    return { error: null, lockVersion: restored.lock_version, notes: restoreNotes(restored) };
  } catch (error) {
    const failure = toCmsActionError(error, "restore revision", "Couldn't restore that revision. Try again?");
    return { ...failure, lockVersion: null, notes: [] };
  }
}

/** Into the trash. A live post comes off the site right away. */
export async function trashContentAction(rawId: string, rawLockVersion: number | null): Promise<CmsActionResult> {
  try {
    const actor = await requireCmsAdmin();
    const { id, lockVersion } = parseCmsInput(trashSchema, { id: rawId, lockVersion: rawLockVersion });
    const { data: summary } = await getCmsContentSummary(supabaseAdmin, id);
    // Throws on a type this version doesn't know, before the post moves.
    const type = summary && asContentType(summary.type);
    const { data, error } = await logged(actor, "cms.trash", { target: id }, () => trashCmsContent(supabaseAdmin, id, actor, lockVersion));
    if (error) {
      const failure = classifyContentError(error);
      if (failure.kind === "conflict") throw new CmsError(CHANGED);
      if (failure.kind === "not_found") return { error: null };
      throw error;
    }
    const trashed = readDone(trashedSchema, data);
    const before = parseFootprint(trashed.before);
    await revalidateCms(tagsForChange(before, null), "immediate", {
      indexNow: pathsForChange(before, null),
      queuedId: trashed.refresh_id,
    });
    if (summary && type) {
      await logPlatformEvent(
        supabaseAdmin,
        {
          type: "content.trashed",
          actorUserId: actor,
          payload: {
            content_id: id,
            content_type: type,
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
    const actor = await requireCmsAdmin();
    const id = parseCmsInput(idSchema, rawId);
    const { error } = await logged(actor, "cms.untrash", { target: id }, () => untrashCmsContent(supabaseAdmin, id));
    if (error) throw error;
    revalidatePath(CONTENT_PATH, "layout");
    return { error: null };
  } catch (error) {
    return toCmsActionError(error, "untrash content", "Couldn't restore it. Try again?");
  }
}
