"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { CONTENT_TYPES } from "@repo/cms";
import { supabaseAdmin } from "@repo/supabase/next/admin";
import { dismissCmsProposal, takeCmsProposal } from "@repo/supabase/queries/cms/proposals";
import { logged } from "@/lib/admin-log/logged";
import {
  CmsError,
  parseCmsInput,
  requireCmsAdmin,
  throwContentError,
  toCmsActionError,
  type CmsActionResult,
} from "@/lib/cms/action";
import type { MoveResult } from "@/lib/cms/editor/move";
import { clashLabel } from "@/lib/cms/proposals/clash-labels";
import { loadProposal } from "@/lib/cms/proposals/load-proposal";
import { restoredSchema, restoreNotes } from "@/lib/cms/restore/restore-settings";
import { compareContent, type ContentDiff } from "@/lib/cms/revisions/compare-content";
import { loadImages, loadNames, type RevisionImages, type RevisionNames } from "@/lib/cms/revisions/names";
import { CHANGED, storedDraft } from "@/lib/cms/save-draft";
import { cmsIdSchema, lockVersionSchema } from "@/schemas/cms";

// What an admin does with a change an AI agent proposed. Only the draft can
// change here, never the site.

const DECIDED = "Someone already decided on this change, or the post is in the trash.";

export interface ShownProposal {
  /** The version of the text it is compared with. */
  contentVersion: number;
  guide: boolean;
  /** People changed the text after the agent read it. */
  older: boolean;
  /** The parts both changed. They stay as they are, unless someone says otherwise. */
  clashes: string[];
  /** There is something to take over without replacing newer text. */
  canKeep: boolean;
  /** From the text now to the agent's. */
  diff: ContentDiff;
  names: RevisionNames;
  images: RevisionImages;
}

export async function showProposalAction(rawId: string): Promise<CmsActionResult & { proposal: ShownProposal | null }> {
  try {
    await requireCmsAdmin();
    const found = await loadProposal(parseCmsInput(cmsIdSchema(DECIDED), rawId));
    if (!found) throw new CmsError(DECIDED);
    const { row, type, draft, older, clashes, kept, replaced } = found;
    const guide = CONTENT_TYPES[type].hasSections;
    const diff = compareContent(draft, replaced);
    const [names, images] = await Promise.all([loadNames(diff), loadImages(diff)]);
    return {
      error: null,
      proposal: {
        contentVersion: row.content_version,
        guide,
        older,
        clashes: clashes.map((clash) => clashLabel(clash, guide)),
        canKeep: clashes.length === 0 || compareContent(draft, kept).changed,
        ...{ diff, names, images },
      },
    };
  } catch (error) {
    return { ...toCmsActionError(error, "show proposal", "Couldn't load the change. Try again?"), proposal: null };
  }
}

const takeSchema = z.object({
  id: cmsIdSchema(DECIDED),
  lockVersion: lockVersionSchema,
  contentVersion: lockVersionSchema,
  replaceNewer: z.boolean(),
});

interface TakeResult extends MoveResult {
  /** What didn't come along, a sentence each. */
  notes: string[];
}

/**
 * Puts the change in the draft. `contentVersion` is the text the admin saw it
 * next to: with another one there may be newer text they don't know about.
 */
export async function takeProposalAction(input: z.input<typeof takeSchema>): Promise<TakeResult> {
  try {
    const actor = await requireCmsAdmin();
    const { id, lockVersion, contentVersion, replaceNewer } = parseCmsInput(takeSchema, input);
    const found = await loadProposal(id);
    if (!found) throw new CmsError(DECIDED);
    const { row, type } = found;
    // The database checks the lock version again, so what is merged here is what the change goes into.
    if (row.lock_version !== lockVersion) throw new CmsError(CHANGED);
    if (row.content_version !== contentVersion)
      throw new CmsError("The text changed while this was open. Look at the change again.");
    const { args } = await storedDraft(type, replaceNewer ? found.replaced : found.kept);
    const { fields, sections } = args;
    const { data, error } = await logged(actor, "cms.take-proposal", { target: row.id }, () =>
      takeCmsProposal(supabaseAdmin, { id, actorId: actor, lockVersion, fields, sections }),
    );
    if (error) throwContentError(error, { conflict: CHANGED, notFound: DECIDED });
    const taken = restoredSchema.parse(data);
    revalidatePath(`/content/${row.id}`, "layout");
    return { error: null, lockVersion: taken.lock_version, notes: restoreNotes(taken) };
  } catch (error) {
    const failure = toCmsActionError(error, "take proposal", "Couldn't take the change over. Try again?");
    return { ...failure, lockVersion: null, notes: [] };
  }
}

/** The post stays as it is, and the proposal isn't shown anymore. */
export async function dismissProposalAction(rawId: string): Promise<CmsActionResult> {
  try {
    const actor = await requireCmsAdmin();
    const id = parseCmsInput(cmsIdSchema(DECIDED), rawId);
    const contentId = await logged(actor, "cms.dismiss-proposal", { target: id }, async () => {
      const { data, error } = await dismissCmsProposal(supabaseAdmin, id, actor);
      if (error) throw error;
      if (!data) throw new CmsError(DECIDED);
      return data.content_id;
    });
    revalidatePath(`/content/${contentId}`, "layout");
    return { error: null };
  } catch (error) {
    return toCmsActionError(error, "dismiss proposal", "Couldn't dismiss the change. Try again?");
  }
}
