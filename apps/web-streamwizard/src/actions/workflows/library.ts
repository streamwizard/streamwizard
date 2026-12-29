"use server";

import { ActionError, toActionError } from "@/lib/action-error";
import { tryAuthContext } from "@/lib/auth";
import { type LibraryCard, type LibraryPage, loadLibrary, loadLibraryPage } from "@/lib/workflows/library";
import { SIGNED_OUT } from "@/lib/workflows/new-workflow";
import { sharedSlugSchema } from "@/schemas/workflows";

type Answer<T> = { data: T; error: null } | { data: null; error: string };

/** The shared workflows, for the library window. */
export async function browseLibrary(): Promise<Answer<LibraryCard[]>> {
  if (!(await tryAuthContext())) return { data: null, error: SIGNED_OUT };
  try {
    return { data: await loadLibrary(), error: null };
  } catch (error) {
    return { data: null, error: toActionError(error, "workflows.browse-library", "Couldn't load the library. Try again in a minute.") };
  }
}

/** One shared workflow with all its steps. */
export async function readSharedWorkflow(slug: string): Promise<Answer<LibraryPage>> {
  if (!(await tryAuthContext())) return { data: null, error: SIGNED_OUT };
  const parsed = sharedSlugSchema.safeParse(slug);
  try {
    const workflow = parsed.success ? await loadLibraryPage(parsed.data) : null;
    if (!workflow) throw new ActionError("This workflow isn't in the library anymore.");
    return { data: workflow, error: null };
  } catch (error) {
    return { data: null, error: toActionError(error, "workflows.read-shared", "Couldn't load that workflow. Try again in a minute.") };
  }
}
