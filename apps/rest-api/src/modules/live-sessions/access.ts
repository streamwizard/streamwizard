import { supabase } from "@repo/supabase";
import { userHasActiveSubscription } from "@repo/supabase/queries/subscriptions/subscriptions";

// Who may use StreamWizard Live: the phone's sessions (create, renew, node
// lookup) and the OBS plugin's (SWIRL-146) ask here, so the rule has one
// place. Today: the account holds a Cloud OBS plan that may start things
// (active or trialing, period not over).

/** The product whose plan gives an account StreamWizard Live. */
export const LIVE_ACCESS_PRODUCT = "cloud_obs";

/**
 * True when the account may open and keep StreamWizard Live sessions now.
 * Throws when the plan can't be read: a failed read must not look like a
 * lost plan, or a database hiccup would end running streams (the node's
 * re-check would get "not found" instead of an error it rides out).
 */
export async function accountHasLiveAccess(userId: string): Promise<boolean> {
  return userHasActiveSubscription(supabase, userId, LIVE_ACCESS_PRODUCT);
}
