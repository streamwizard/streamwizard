"use server";

import { cmsTags } from "@repo/cms";
import { supabaseAdmin } from "@repo/supabase/next/admin";
import { approveSharedWorkflow, getSubmissionName, refuseSharedWorkflow, takeDownSharedWorkflow } from "@repo/supabase/queries/workflows/shared";
import { revalidatePath } from "next/cache";
import type { z } from "zod";
import { ActionError, type ActionResult, BAD_INPUT, toActionError } from "@/lib/actions/action-error";
import { logged } from "@/lib/admin-log/logged";
import { requireAdmin } from "@/lib/auth/admin-context";
import { revalidateCms } from "@/lib/cms/publish/revalidate";
import { librarySlug } from "@/lib/workflow-library/library-slug";
import { approveSharedSchema, refuseSharedSchema, takeDownSharedSchema } from "@/schemas/workflow-library";

const CHANGED = "The maker changed or withdrew this one since you opened it. Reload the page to see what's waiting now.";

type Decision = "workflow-library.approve" | "workflow-library.refuse" | "workflow-library.take-down";

/** Every decision: admin check, parse, write, then the public pages and this one start fresh. */
async function decide<S extends z.ZodType<{ id: string }>>(schema: S, input: unknown, tag: Decision, failed: string, write: (data: z.infer<S>) => Promise<void>): Promise<ActionResult> {
  try {
    const actorId = await requireAdmin();
    const parsed = schema.safeParse(input);
    if (!parsed.success) throw new ActionError(parsed.error.issues[0]?.message ?? BAD_INPUT);
    await logged(actorId, tag, { target: parsed.data.id }, () => write(parsed.data));
    await revalidateCms([cmsTags.workflows], "immediate");
    revalidatePath("/workflow-library", "layout");
    return { error: null };
  } catch (error) {
    return toActionError(error, tag, failed);
  }
}

export async function approveShared(input: z.input<typeof approveSharedSchema>): Promise<ActionResult> {
  return decide(approveSharedSchema, input, "workflow-library.approve", "Couldn't approve that workflow. Try again?", async ({ id, submissionId }) => {
    const name = await getSubmissionName(supabaseAdmin, id, submissionId);
    const slug = name && (await approveSharedWorkflow(supabaseAdmin, { id, submissionId, slug: librarySlug(name, id) }));
    if (!slug) throw new ActionError(CHANGED);
  });
}

export async function refuseShared(input: z.input<typeof refuseSharedSchema>): Promise<ActionResult> {
  return decide(refuseSharedSchema, input, "workflow-library.refuse", "Couldn't refuse that workflow. Try again?", async (data) => {
    if (!(await refuseSharedWorkflow(supabaseAdmin, data))) throw new ActionError(CHANGED);
  });
}

export async function takeDownShared(input: z.input<typeof takeDownSharedSchema>): Promise<ActionResult> {
  return decide(takeDownSharedSchema, input, "workflow-library.take-down", "Couldn't take that workflow out. Try again?", async (data) => {
    if (!(await takeDownSharedWorkflow(supabaseAdmin, data))) throw new ActionError("That workflow isn't in the library anymore. Reload the page.");
  });
}
