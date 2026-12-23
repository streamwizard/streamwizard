import { reportError } from "@repo/sentry";
import { setIngestKeysActiveForUser } from "@repo/supabase/queries/ingest/ingest";
import { listRunningObsInstancesByUser } from "@repo/supabase/queries/obs-nodes/instances";
import { usersWithActiveSubscription } from "@repo/supabase/queries/subscriptions/subscriptions";
import { toggleInstanceAdminAction } from "@/actions/nodes/obs";
import type { AdminContext } from "@/lib/auth/admin-context";
import { loadUserAuthState } from "@/lib/users/user-auth";

// Server-only. A user's Cloud OBS containers and IRL ingest keys, brought in
// line after a plan change (SW-478, SW-501), a ban or an unban. Whatever caused
// it already happened, so nothing here throws: each function reports what
// failed and returns it as sentences for the admin.

type AdminClient = AdminContext["adminClient"];

/** Product whose plans carry cloud-OBS resource limits and a config_template
 *  folder. IRL ingest is part of it too (web-streamwizard's INGEST_PRODUCT). */
export const CLOUD_OBS_PRODUCT_ID = "cloud_obs";

const UNKNOWN = "Couldn't check their plan, so their Cloud OBS and ingest keys are as they were. Check their instances on the OBS page.";
const KEYS_STILL_OFF = "Their ingest keys are still off. Edit their Cloud OBS plan and save it to try again.";

/**
 * With a plan that may start things, turns the user's ingest keys back on.
 * Without one, or while they're banned, does what suspendCloudObs does. A
 * failed plan or ban lookup changes nothing.
 */
export async function applyCloudObsPlan(client: AdminClient, userId: string): Promise<string[]> {
  try {
    const entitled = await usersWithActiveSubscription(client, [userId], CLOUD_OBS_PRODUCT_ID);
    if (!entitled.has(userId)) return await suspendCloudObs(client, userId);
  } catch (e) {
    reportError(e, "cloud-obs-access.plan-lookup", { userId });
    return [UNKNOWN];
  }

  const auth = await loadUserAuthState(userId);
  if (!auth) return [UNKNOWN];
  if (auth.bannedUntil) {
    return [...(await suspendCloudObs(client, userId)), "They're banned, so their Cloud OBS and ingest stay off until you lift the ban."];
  }
  return (await setIngestKeys(client, userId, true)) ? [] : [KEYS_STILL_OFF];
}

/**
 * Stops the user's running containers and turns their ingest keys off, so a
 * new ingest session is refused. Nothing is deleted: applyCloudObsPlan turns
 * the keys on again.
 */
export async function suspendCloudObs(client: AdminClient, userId: string): Promise<string[]> {
  const [stopped, keysOff] = await Promise.all([stopRunningInstances(client, userId), setIngestKeys(client, userId, false)]);
  return [
    ...(stopped ? [] : ["Couldn't stop their Cloud OBS. Stop it on the OBS page."]),
    ...(keysOff ? [] : ["Couldn't turn their ingest keys off."]),
  ];
}

/** False when an instance may still be running. */
async function stopRunningInstances(client: AdminClient, userId: string): Promise<boolean> {
  try {
    const running = await listRunningObsInstancesByUser(client, userId);
    const errors = await Promise.all(
      running.map(async (instance) => (await toggleInstanceAdminAction(instance.node_id, instance.id, "stop")).error),
    );
    const failed = errors.filter((error) => error !== null);
    for (const error of failed) reportError(new Error(error), "cloud-obs-access.stop-instances", { userId });
    return failed.length === 0;
  } catch (e) {
    reportError(e, "cloud-obs-access.stop-instances", { userId });
    return false;
  }
}

/** Keys are never deleted here, only switched. False when that failed. */
async function setIngestKeys(client: AdminClient, userId: string, active: boolean): Promise<boolean> {
  try {
    const changed = await setIngestKeysActiveForUser(client, userId, active);
    if (changed.length > 0) {
      console.log(`[cloud-obs-access] ingest keys turned ${active ? "on" : "off"}`, { userId, keys: changed.length });
    }
    return true;
  } catch (e) {
    reportError(e, "cloud-obs-access.ingest-keys", { userId, active });
    return false;
  }
}
