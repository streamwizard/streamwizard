import type { WorkflowPlanLimits } from "@repo/supabase/queries/workflows/plan-limits";
import type { WorkflowDefinition } from "@repo/workflows/definition/schema";
import { validateDefinition } from "@repo/workflows/definition/validate";

/**
 * A stored revision, checked again before it runs: the same `validateDefinition`
 * the dashboard's save runs, against the owner's plan as it is now. A revision
 * written another way (straight through the database), or one a smaller plan
 * no longer allows, never runs; its run is marked failed with the reason.
 */
export type CheckedDefinition = { ok: true; definition: WorkflowDefinition } | { ok: false; problem: string };

export type CheckedDefinitionDeps = {
  /** The stored revision, shape-checked (readDefinition), or null when it's gone. */
  revision(workflowId: string, version: number): Promise<WorkflowDefinition | null>;
  limits(userId: string): Promise<Pick<WorkflowPlanLimits, "max_steps_per_workflow" | "allowed_step_types">>;
  /** The owner's media folder every picture must be in, or undefined when the engine doesn't know the CDN. */
  picturePrefix?(userId: string): string | undefined;
};

export function createCheckedDefinitions(deps: CheckedDefinitionDeps) {
  return async function checkedDefinition(workflowId: string, version: number, userId: string): Promise<CheckedDefinition | null> {
    const [revision, limits] = await Promise.all([deps.revision(workflowId, version), deps.limits(userId)]);
    if (!revision) return null;
    const result = validateDefinition(revision, {
      maxSteps: limits.max_steps_per_workflow,
      allowedStepTypes: limits.allowed_step_types,
      picturePrefix: deps.picturePrefix?.(userId),
    });
    if (result.ok && result.definition) return { ok: true, definition: result.definition };
    const first = result.issues[0]?.message ?? "Something in it isn't valid.";
    return { ok: false, problem: `This workflow needs fixing before it can run: ${first} Open it and save it again.` };
  };
}
