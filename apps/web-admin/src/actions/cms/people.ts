"use server";

import { parseCmsInput, requireCmsAdmin, toCmsActionError, type CmsActionResult } from "@/lib/cms/action";
import { loadMentionableAdmins } from "@/lib/cms/mentionable-admins";
import { loadCmsPeople } from "@/lib/cms/people";
import { cmsIdSchema } from "@/schemas/cms";
import type { CmsMentionOption, CmsPerson } from "@/types/cms";

const personIdSchema = cmsIdSchema("That account doesn't exist.");

interface PersonResult extends CmsActionResult {
  person: CmsPerson | null;
}

interface MentionableResult extends CmsActionResult {
  admins: CmsMentionOption[];
}

/** Who a comment is from. */
export async function getCmsPersonAction(rawId: string): Promise<PersonResult> {
  try {
    await requireCmsAdmin();
    const id = parseCmsInput(personIdSchema, rawId);
    const personOf = await loadCmsPeople([id]);
    return { error: null, person: personOf(id) };
  } catch (error) {
    return { ...toCmsActionError(error, "comment author", "Couldn't load who wrote this."), person: null };
  }
}

/** Who "@" in a comment offers: the other admins. */
export async function listMentionableAdminsAction(): Promise<MentionableResult> {
  try {
    const actor = await requireCmsAdmin();
    return { error: null, admins: await loadMentionableAdmins(actor) };
  } catch (error) {
    return { ...toCmsActionError(error, "mentionable admins", "Couldn't load the admins."), admins: [] };
  }
}
