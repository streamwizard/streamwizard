"use server";

import { z } from "zod";
import { CHALLENGE_LOADERS, isValidSlug, type ChallengeReadme } from "@repo/cms";
import { errorTag, toDataError, type DataResult } from "@/lib/actions/action-error";
import { CmsError, parseCmsInput, requireCmsAdmin } from "@/lib/cms/action";
import { fetchChallengeReadme } from "@/lib/cms/challenge-readme";
import { cmsIdSchema } from "@/schemas/cms";

// Reads a challenge's commands and settings from its README on main. Saves
// nothing: the editor puts the result on the draft, so autosave and undo
// treat it like any other edit.

const importSchema = z.object({
  contentId: cmsIdSchema("That post doesn't exist anymore.").optional(),
  loader: z.enum(CHALLENGE_LOADERS, "Pick Paper plugin or Fabric mod."),
  releaseSlug: z.string().refine(isValidSlug, "Set the release slug first: the challenge's folder name in the repo."),
});

export async function importChallengeReadmeAction(input: {
  contentId?: string;
  loader: string;
  releaseSlug: string;
}): Promise<DataResult<ChallengeReadme>> {
  try {
    await requireCmsAdmin();
    const { loader, releaseSlug } = parseCmsInput(importSchema, input);
    const result = await fetchChallengeReadme(loader, releaseSlug);
    if (!result.ok) throw new CmsError(result.error);
    return { data: result.readme, error: null };
  } catch (error) {
    return toDataError(error, errorTag("cms", "import readme"), "Couldn't import the README. Try again?", {
      contentId: input?.contentId,
    });
  }
}
