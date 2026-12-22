"use server";

import { parseCmsInput, requireCmsAdmin, toCmsActionError, type CmsActionResult } from "@/lib/cms/action";
import { loadCmsPeople } from "@/lib/cms/people";
import { cmsIdSchema } from "@/schemas/cms";
import type { CmsPerson } from "@/types/cms";

const personIdSchema = cmsIdSchema("That account doesn't exist.");

interface PersonResult extends CmsActionResult {
  person: CmsPerson | null;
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
