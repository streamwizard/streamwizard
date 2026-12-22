import { z } from "zod";
import { isFutureDoc } from "@repo/cms";
import { trackCmsEvent } from "@repo/metrics";
import type { Json } from "@repo/supabase/types/supabase";
import { supabaseAdmin } from "@repo/supabase/next/admin";
import {
  getCmsBodyStamps,
  saveCmsDraft,
  selectCmsDraftSavedAt,
  type CmsDraftCheck,
} from "@repo/supabase/queries/cms/content";
import { ActionError } from "@/lib/actions/action-error";
import { CmsError, requireCmsAdmin, throwContentError, toCmsActionError, type CmsActionResult } from "@/lib/cms/action";
import {
  DRAFT_SAVE_KINDS,
  deriveDraft,
  draftSchema,
  type ContentDraft,
  type ContentType,
  type DraftSaveKind,
} from "@/lib/cms/draft";
import { leftOutSchema, type LeftOut } from "@/lib/cms/editor/left-out";
import { classifyContentError } from "@/lib/cms/publish/content-errors";
import { cmsIdSchema, contentTypeSchema, lockVersionSchema } from "@/schemas/cms";

// Server-only: what both save actions do (actions/cms/content.ts).

export const GONE = "That post doesn't exist anymore, or it's in the trash.";
export const CHANGED = "The post changed since you opened it. Reload and try again.";
export const BAD_DRAFT = "Something in the draft doesn't fit. Check the fields.";
const NEWER = "This post was made with a newer version of the editor. Reload the page to edit it.";

export const saveDraftSchema = z.object({
  id: cmsIdSchema(GONE),
  type: contentTypeSchema,
  draft: draftSchema,
  kind: z.enum(DRAFT_SAVE_KINDS),
});

export const saveDraftRequestSchema = saveDraftSchema.extend({
  contentVersion: lockVersionSchema,
  editorId: z.uuid(),
  saveNumber: lockVersionSchema,
});

export interface SaveDraftRequest {
  id: string;
  type: ContentType;
  draft: ContentDraft;
  kind: DraftSaveKind;
  /** The version of the text this one was written on. */
  contentVersion: number;
  /** One open editor, and which of its saves this is. A second try is a new save. */
  editorId: string;
  saveNumber: number;
}

export interface SaveDraftResult extends CmsActionResult {
  /** Someone else saved since this editor loaded it. Nothing was written. */
  conflict: boolean;
  /** Sending the same text again won't help: `error` says what will. */
  final: boolean;
  lockVersion: number | null;
  contentVersion: number | null;
  /** When the content last changed. Older than this save when it changed nothing. */
  savedAt: string | null;
  /** Blocks or links the cleaner had to drop. */
  removed: number;
  /** Tags, images and the like that were deleted since the editor loaded them. The rest is saved. */
  leftOut: LeftOut | null;
}

const savedSchema = z.object({
  lock_version: z.number(),
  content_version: z.number(),
  updated_at: z.string(),
  left_out: leftOutSchema.optional(),
});

/** Checks the admin, then saves what `parse` makes of the action's arguments. */
export async function saveDraft(
  parse: () => z.output<typeof saveDraftSchema> & { expected: CmsDraftCheck },
): Promise<SaveDraftResult> {
  const failed = (result: CmsActionResult, why: { conflict?: boolean; final: boolean }): SaveDraftResult => ({
    ...result,
    conflict: false,
    ...why,
    lockVersion: null,
    contentVersion: null,
    savedAt: null,
    removed: 0,
    leftOut: null,
  });
  // A session that ended isn't a save that failed.
  let admin = false;
  try {
    const actor = await requireCmsAdmin();
    admin = true;
    const { id, type, draft, kind, expected } = parse();

    // What a newer deploy stored holds parts this one can't read, and saving
    // here would drop them. A newer save after this check raises the version,
    // so it ends as a conflict below.
    const { data: stored, error: stampError } = await getCmsBodyStamps(supabaseAdmin, id);
    if (stampError) throw stampError;
    if (stored && [stored, ...stored.sections].some(isFutureDoc)) throw new CmsError(NEWER);

    const derived = deriveDraft(type, draft as ContentDraft);
    const { data, error } = await saveCmsDraft(supabaseAdmin, {
      contentId: id,
      actorId: actor,
      expected,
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
        return failed(
          { error: "Someone else saved this post. Reload to get their changes." },
          { conflict: true, final: true },
        );
      }
      throwContentError(error, { conflict: CHANGED, notFound: GONE });
    }
    const result = savedSchema.parse(data);
    // The save landed either way: without this time, its own is close enough.
    const { data: saved } = await selectCmsDraftSavedAt(supabaseAdmin, id, result.lock_version);
    return {
      error: null,
      conflict: false,
      final: false,
      lockVersion: result.lock_version,
      contentVersion: result.content_version,
      savedAt: saved?.draft_saved_at ?? result.updated_at,
      removed: derived.removed.reduce((count, entry) => count + entry.issues.length, 0),
      leftOut: result.left_out ?? null,
    };
  } catch (error) {
    if (admin) trackCmsEvent("save_failed");
    // A CmsError is a known no. Anything else can pass: the database was busy, the connection broke.
    return failed(toCmsActionError(error, "save draft", "Couldn't save. Your changes are still here, try again?"), {
      final: error instanceof ActionError,
    });
  }
}
