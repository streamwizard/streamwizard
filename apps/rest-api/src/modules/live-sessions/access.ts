import { supabase } from "@repo/supabase";
import { CLOUD_OBS_PRODUCT, usersWithActiveSubscription } from "@repo/supabase/queries/subscriptions/subscriptions";
import { listBannedUserIds } from "@repo/supabase/queries/users/banned-accounts";
import { hasProfile } from "@repo/supabase/queries/users/user";

// Who may use StreamWizard Live. The phone's sessions, the OBS plugin's and
// the ingest nodes' lookups of both all ask here, on every create, renew and
// lookup.

/** The product whose plan gives an account StreamWizard Live. */
export const LIVE_ACCESS_PRODUCT = CLOUD_OBS_PRODUCT;

/**
 * Whether the account may open and keep live sessions right now: it has a
 * Cloud OBS plan that may start things, it isn't banned, and its data is still
 * there (an account deletion removes that before the sign-in account).
 *
 * Throws when one of the three can't be read. Answer that as a failure, never
 * as "no access": a node ends the stream of an account without access.
 */
export async function accountHasLiveAccess(userId: string): Promise<boolean> {
  const [planHolders, banned, exists] = await Promise.all([
    usersWithActiveSubscription(supabase, [userId], LIVE_ACCESS_PRODUCT),
    listBannedUserIds(supabase, [userId]),
    hasProfile(supabase, userId),
  ]);
  return planHolders.has(userId) && !banned.has(userId) && exists;
}
