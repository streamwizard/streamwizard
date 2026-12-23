import { isInternalEmail, sendsEvents, trackServer } from "@repo/posthog/server";
import { supabase } from "@repo/supabase";
import { takePlanChanges } from "@repo/supabase/queries/subscriptions/plan-changes";
import { createIntervalJob } from "@/lib/interval-job";

// Sends plan_changed for every plan that started, changed or ended. The
// database compares the plans of now with what was told last time, so it also
// sees an end date that passed, which nothing in the code notices. Each change
// is taken once; one that can't be sent after that is not sent again.

const BATCH = 200;

/** Returns how many changes were taken. A computer of ours sends no events, so it leaves them. */
export async function sendPlanChanges(signal: AbortSignal): Promise<number> {
  let taken = 0;
  if (!sendsEvents()) return taken;
  while (!signal.aborted) {
    const changes = await takePlanChanges(supabase, BATCH);
    for (const { user_id, email, plan, previous_plan, reason } of changes) {
      trackServer(user_id, "plan_changed", { plan, previous_plan, reason }, { internal: isInternalEmail(email) });
    }
    taken += changes.length;
    if (changes.length < BATCH) break;
  }
  return taken;
}

export const planChanges = createIntervalJob({
  name: "plan-changes",
  firstDelayMs: 60 * 1000,
  intervalMs: 5 * 60 * 1000,
  pass: sendPlanChanges,
  onDone: (taken) => {
    if (taken > 0) console.log(`[plan-changes] ${taken} plan changes`);
  },
  errorContext: "plan-changes: pass",
});
