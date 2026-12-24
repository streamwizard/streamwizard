import { supabase } from "@repo/supabase";
import { CLOUD_OBS_PRODUCT, usersWithActiveSubscription, usersWithPlan } from "@repo/supabase/queries/subscriptions/subscriptions";
import { listBannedUserIds } from "@repo/supabase/queries/users/banned-accounts";
import { hasProfile } from "@repo/supabase/queries/users/user";
import { streamIsRunning } from "@/modules/live-sessions/running-stream";

// Who may use StreamWizard Live. The phone's sessions, the OBS plugin's and
// the ingest nodes' lookups of both all ask here, on every create, renew and
// lookup.
//
// All three questions throw when something can't be read. Answer that as a
// failure, never as "no": a node ends the stream of an account that gets a no.

/** The product whose plan gives an account StreamWizard Live. */
export const LIVE_ACCESS_PRODUCT = CLOUD_OBS_PRODUCT;

/**
 * Whether the account may start something new: it has a Cloud OBS plan that may
 * start things, it isn't banned, and its data is still there (an account
 * deletion removes that before the sign-in account).
 */
export function accountHasLiveAccess(userId: string): Promise<boolean> {
  return hasPlanAndGoodStanding(userId, usersWithActiveSubscription);
}

/**
 * Whether the account may keep the sessions it has. As above, but a past_due
 * plan is enough: one failed payment doesn't end a running stream.
 */
export function accountMayKeepSessions(userId: string): Promise<boolean> {
  return hasPlanAndGoodStanding(userId, usersWithPlan);
}

/**
 * Whether the account may open a session: a new stream, or with a past_due plan
 * the next session of the stream that is running. A lost connection needs one.
 */
export async function accountMayOpenSession(userId: string): Promise<boolean> {
  if (await accountHasLiveAccess(userId)) return true;
  return (await accountMayKeepSessions(userId)) && (await streamIsRunning(userId));
}

async function hasPlanAndGoodStanding(userId: string, planHolders: typeof usersWithPlan): Promise<boolean> {
  const [holders, banned, exists] = await Promise.all([
    planHolders(supabase, [userId], LIVE_ACCESS_PRODUCT),
    listBannedUserIds(supabase, [userId]),
    hasProfile(supabase, userId),
  ]);
  return holders.has(userId) && !banned.has(userId) && exists;
}
