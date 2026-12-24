import { toActionError } from "@/lib/action-error";

export const PLAN_CHECK_FAILED = "Couldn't check your plan. Try again in a moment.";

/**
 * For server actions behind a plan: the refusal to show, or null when the plan
 * allows it. A check that fails refuses too, with a text of its own: someone
 * who pays shouldn't read that they have no plan.
 */
export async function planRefusal(isAllowed: () => Promise<boolean>, noPlan: string): Promise<string | null> {
  try {
    return (await isAllowed()) ? null : noPlan;
  } catch (error) {
    return toActionError(error, "plan.check", PLAN_CHECK_FAILED);
  }
}
