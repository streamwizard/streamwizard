"use server";

import { z } from "zod";
import { guidSchema } from "@repo/schemas/ids";
import { getWorkflowForEdit, listStepRuns } from "@repo/supabase/queries/workflows/manage";
import { getStep } from "@repo/workflows/catalog/registry";
import { readDefinition } from "@repo/workflows/definition/migrate";
import { NodeIdSchema } from "@repo/workflows/definition/schema";
import { listVariables } from "@repo/workflows/definition/variables";
import { toActionError } from "@/lib/action-error";
import { tryAuthContext } from "@/lib/auth";
import { type StepRunEntry, toStepRuns } from "@/lib/workflows/step-runs";

const argsSchema = z.object({ workflowId: guidSchema, nodeId: NodeIdSchema });

/** The newest runs (test and real) that reached one step, with what it did and gave, for the step details window. */
export async function getStepRuns(workflowId: string, nodeId: string): Promise<{ runs: StepRunEntry[]; error: string | null }> {
  const ctx = await tryAuthContext();
  if (!ctx) return { runs: [], error: "Your session ran out. Refresh the page and sign in again." };
  const args = argsSchema.safeParse({ workflowId, nodeId });
  if (!args.success) return { runs: [], error: "That step doesn't exist." };

  try {
    const workflow = await getWorkflowForEdit(ctx.supabase, ctx.user.id, args.data.workflowId);
    // A step that was never saved has never run.
    if (!workflow?.definition) return { runs: [], error: null };
    const definition = readDefinition(workflow.definition);
    const node = definition.nodes.find((n) => n.id === args.data.nodeId);
    const step = node ? getStep(node.type) : undefined;
    if (!node || !step) return { runs: [], error: null };

    const trigger = step.kind === "trigger" ? step : undefined;
    const rows = await listStepRuns(ctx.supabase, ctx.user.id, args.data.workflowId, { nodeId: node.id, isTrigger: !!trigger });
    return { runs: toStepRuns(rows, { nodeId: node.id, trigger }, listVariables(definition)), error: null };
  } catch (error) {
    return { runs: [], error: toActionError(error, "workflows.step_runs", "Couldn't load this step's runs. Try again in a minute.") };
  }
}
