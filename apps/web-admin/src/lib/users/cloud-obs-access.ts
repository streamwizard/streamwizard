import { reportError } from "@repo/sentry";
import { setIngestKeysActiveForUser } from "@repo/supabase/queries/ingest/ingest";
import { listActiveObsInstancesByUser } from "@repo/supabase/queries/obs-nodes/instances";
import { usersWithPlan } from "@repo/supabase/queries/subscriptions/subscriptions";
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
const STILL_RUNNING = "Couldn't stop their Cloud OBS. Stop it on the OBS page.";
// A starting instance can't be stopped. The node's plan sweep (every 5 minutes) does it once it runs.
const STILL_STARTING =
  "A Cloud OBS instance is still starting. It gets stopped a few minutes after it comes up. Check the OBS page to be sure.";
const KEYS_STILL_OFF = "Their ingest keys are still off. Edit their Cloud OBS plan and save it to try again.";

/**
 * With a plan that counts, turns the user's ingest keys back on. past_due is
 * such a plan: a stream that is running may finish, rest-api refuses a new one,
 * and the node's plan sweep stops the containers once the user isn't live.
 * Without a plan, or while they're banned, does what suspendCloudObs does. A
 * failed plan or ban lookup changes nothing.
 */
export async function applyCloudObsPlan(client: AdminClient, userId: string): Promise<string[]> {
  try {
    const holders = await usersWithPlan(client, [userId], CLOUD_OBS_PRODUCT_ID);
    if (!holders.has(userId)) return await suspendCloudObs(client, userId);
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
  const [obsWarnings, keysOff] = await Promise.all([stopRunningInstances(client, userId), setIngestKeys(client, userId, false)]);
  return [
    ...obsWarnings,
    ...(keysOff ? [] : ["Couldn't turn their ingest keys off."]),
  ];
}

/** Returns a warning for what may still be running, or come up later. */
async function stopRunningInstances(client: AdminClient, userId: string): Promise<string[]> {
  try {
    const active = await listActiveObsInstancesByUser(client, userId);
    const running = active.filter((instance) => instance.status === "running");
    const errors = await Promise.all(
      running.map(async (instance) => (await toggleInstanceAdminAction(instance.node_id, instance.id, "stop")).error),
    );
    const failed = errors.filter((error) => error !== null);
    for (const error of failed) reportError(new Error(error), "cloud-obs-access.stop-instances", { userId });
    return [
      ...(failed.length > 0 ? [STILL_RUNNING] : []),
      ...(active.length > running.length ? [STILL_STARTING] : []),
    ];
  } catch (e) {
    reportError(e, "cloud-obs-access.stop-instances", { userId });
    return [STILL_RUNNING];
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
