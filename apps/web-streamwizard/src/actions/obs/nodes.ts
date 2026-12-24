"use server";

import { guidSchema } from "@repo/schemas/ids";
import { randomUUID } from "crypto";
import { track } from "@/lib/tracking/track";
import { countActionError, reportActionError, toActionError } from "@/lib/action-error";
import { tryAuthContext } from "@/lib/auth";
import { getCloudObsAccess, instanceLimitReached, NO_CLOUD_OBS_PLAN } from "@/lib/obs/cloud-obs-access";
import { nodeAnswers } from "@/lib/obs/node-answers";
import { createAdminClient } from "@repo/supabase/next/admin";
import { getTwitchScopes } from "@repo/supabase/queries/twitch/scopes";
import { missingTwitchScopes } from "@repo/schemas/twitch-scopes";
import { signNodeToken } from "@repo/node-token";
import { getProductAccess, getUserActiveSubscriptionId } from "@repo/supabase/queries/subscriptions/subscriptions";
import { type NodeObsInstance, type ObsInstance, countObsInstancesForUser, getInstanceNodeApiUrl, getUserRunningInstance, getUserLatestInstance, pickAvailableNode } from "@repo/supabase/queries/obs-nodes/instances";
import { getInstanceObsWsPasswordFields } from "@repo/supabase/queries/obs-nodes/instance-details";
import { launchInstanceOptionsSchema } from "@/schemas/obs";

const LAUNCH_CHECK_FAILED = "Couldn't start your Cloud OBS: we couldn't check your plan or our servers. Try again in a moment.";

// All actions below use the admin client so they can join across
// obs_instances and obs_nodes without requiring RLS policies on obs_nodes that
// would expose node data to end users. Ownership is enforced in the query
// predicate (user_id = userId) rather than via RLS. The lookups also need the
// plan (canAccess), like the pages they serve: after a revoke the browser can
// still hold an instance id, and these hand out the node URL and OBS password.

type AdminClient = ReturnType<typeof createAdminClient>;
type Lookup<T> = { data: T | null; error: string | null };

/**
 * Runs `read` for a signed-in user whose plan covers Cloud OBS. A read or plan
 * check that fails answers with an error, so the page says so and tries again
 * instead of showing that there is no instance.
 */
async function cloudObsLookup<T>(read: (client: AdminClient, userId: string) => Promise<Lookup<T>>): Promise<Lookup<T>> {
  try {
    const ctx = await tryAuthContext();
    if (!ctx) return { data: null, error: "Unauthenticated" };
    const access = await getCloudObsAccess(ctx.supabase);
    if (!access.canAccess) return { data: null, error: NO_CLOUD_OBS_PLAN };
    return await read(createAdminClient(), ctx.user.id);
  } catch (err) {
    return { data: null, error: toActionError(err, "cloud-obs.lookup", "Couldn't load your Cloud OBS. Try again in a moment.") };
  }
}

export async function getMyRunningInstanceAction(): Promise<Lookup<NodeObsInstance>> {
  return cloudObsLookup(async (client, userId) => ({ data: await getUserRunningInstance(client, userId), error: null }));
}

// Looks up the node api_url for an instance the calling user owns.
// The api_url must come from a trusted server-side lookup -- the client
// appends a Bearer token to the WebSocket URL, so an attacker-controlled
// URL in the query string would exfiltrate that token to an arbitrary host.
export async function getInstanceNodeApiUrlAction(instanceId: string): Promise<Lookup<{ apiUrl: string }>> {
  return cloudObsLookup(async (client, userId) => {
    const parsed = guidSchema.safeParse(instanceId);
    const apiUrl = parsed.success ? await getInstanceNodeApiUrl(client, parsed.data, userId) : null;
    if (!apiUrl) return { data: null, error: "Instance not found or node has no API URL." };
    return { data: { apiUrl }, error: null };
  });
}

export async function getInstanceObsWsPasswordAction(instanceId: string): Promise<Lookup<{ password: string }>> {
  return cloudObsLookup(async (client, userId) => {
    const parsed = guidSchema.safeParse(instanceId);
    const fields = parsed.success ? await getInstanceObsWsPasswordFields(client, parsed.data, userId) : null;
    if (!fields) return { data: null, error: "Instance not found." };
    const { ciphertext, iv, tag } = fields;
    if (!ciphertext || !iv || !tag) return { data: null, error: "Password not set on this instance." };

    try {
      const { decryptToken } = await import("@repo/supabase/crypto");
      return { data: { password: decryptToken(ciphertext, iv, tag) }, error: null };
    } catch (err) {
      reportActionError(err, "cloud-obs.decrypt-ws-password", { instanceId: parsed.data });
      return { data: null, error: "Couldn't read this instance's password. Try again in a minute." };
    }
  });
}

/** Returns the user's most recent instance regardless of status (e.g. stopped). */
export async function getMyLatestInstanceAction(): Promise<Lookup<NodeObsInstance>> {
  return cloudObsLookup(async (client, userId) => ({ data: await getUserLatestInstance(client, userId), error: null }));
}

/** What a launch depends on, read together. Null, reported, when one of them can't be read. */
async function readLaunchChecks(supabase: Parameters<typeof getTwitchScopes>[0], client: AdminClient, userId: string) {
  try {
    return await Promise.all([
      getUserActiveSubscriptionId(client, userId, "cloud_obs"),
      getTwitchScopes(supabase),
      getProductAccess(supabase, "cloud_obs"),
      countObsInstancesForUser(client, userId),
    ]);
  } catch (err) {
    reportActionError(err, "cloud-obs.launch-checks", { userId });
    return null;
  }
}

/**
 * Picks a node that is up and has room, and provisions a new OBS instance for the
 * calling user. Returns the new instance, node API URL, and OBS WS password.
 */
export async function launchMyInstanceAction(options: { resolution?: string; template?: string } = {}): Promise<{
  data: { instance: ObsInstance; apiUrl: string; password: string } | null;
  error: string | null;
}> {
  const ctx = await tryAuthContext();
  if (!ctx) return { data: null, error: "Unauthenticated" };
  const parsedOptions = launchInstanceOptionsSchema.safeParse(options);
  if (!parsedOptions.success) return { data: null, error: "Those launch settings aren't valid." };
  const { supabase } = ctx;
  const userId = ctx.user.id;

  const adminClient = createAdminClient();

  const checks = await readLaunchChecks(supabase, adminClient, userId);
  if (!checks) {
    await track("cloud_obs_launch_failed", { reason: "check_failed" }, ctx.user);
    return { data: null, error: LAUNCH_CHECK_FAILED };
  }
  const [subscriptionId, twitchScopes, access, instanceCount] = checks;

  // Same rule as the page gate: an expired grant or a past_due plan is
  // read-only, so it can't start a new instance.
  if (!subscriptionId || !access.canInteract) {
    await track("cloud_obs_launch_failed", { reason: "no_subscription" }, ctx.user);
    return { data: null, error: "No active Cloud OBS subscription found." };
  }
  // The plan says how many instances its owner may have. The database refuses
  // one too many as well; checking here gives the user a sentence they can act on.
  if (instanceLimitReached(access.plan, instanceCount)) {
    await track("cloud_obs_launch_failed", { reason: "instance_limit" }, ctx.user);
    return { data: null, error: "You already have a Cloud OBS container. Start it from your dashboard." };
  }
  // The instance goes live with the user's Twitch stream key, which the node
  // fetches through rest-api. Without the scope that fetch returns nothing and
  // OBS boots keyless, so refuse here and let the page send them to Twitch.
  if (missingTwitchScopes(twitchScopes, "cloud_obs").length > 0) {
    await track("cloud_obs_launch_failed", { reason: "missing_twitch_scope" }, ctx.user);
    return { data: null, error: "Connect Twitch first so your cloud OBS can stream with your key." };
  }

  let node: Awaited<ReturnType<typeof pickAvailableNode>>;
  try {
    node = await pickAvailableNode(adminClient, nodeAnswers);
  } catch (err) {
    await track("cloud_obs_launch_failed", { reason: "check_failed" }, ctx.user);
    return { data: null, error: toActionError(err, "cloud-obs.pick-node", LAUNCH_CHECK_FAILED) };
  }
  if (!node) {
    await track("cloud_obs_launch_failed", { reason: "no_capacity" }, ctx.user);
    return { data: null, error: "Every Cloud OBS server is full or offline right now. Try again in a few minutes." };
  }

  // Sent to the node in plaintext (it has to write it into OBS anyway).
  // rest-api encrypts it when the node stores the row; the node never sees
  // ciphertext or the encryption key.
  const obsWsPassword = randomUUID().replace(/-/g, "");

  // A 60-second token for this node and this one action, not the session.
  let token: string;
  try {
    token = await signNodeToken({ nodeId: node.id, userId, scope: "instances:create", role: "user" });
  } catch (err) {
    reportActionError(err, "node-token: sign", { scope: "instances:create" });
    return { data: null, error: "Couldn't reach Cloud OBS right now. Please try again later." };
  }

  let instance: ObsInstance;
  try {
    const res = await fetch(`${node.api_url.replace(/\/$/, "")}/instances`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        ...parsedOptions.data,
        subscription_id: subscriptionId,
        obs_ws_password: obsWsPassword,
      }),
    });

    if (!res.ok) {
      const body = await res.json().catch(() => ({})) as { error?: string };
      await track("cloud_obs_launch_failed", { reason: "node_refused", status: res.status }, ctx.user);
      countActionError({ status: res.status }, "cloud-obs.launch");
      return { data: null, error: body.error ?? `Failed to launch instance (${res.status})` };
    }

    instance = (await res.json()) as ObsInstance;
  } catch (err) {
    // The node never answered, or answered with something that isn't JSON.
    reportActionError(err, "cloud-obs.launch", { nodeId: node.id });
    return { data: null, error: "Couldn't reach Cloud OBS right now. Please try again later." };
  }

  await track("cloud_obs_launched", {}, ctx.user);
  return { data: { instance, apiUrl: node.api_url, password: obsWsPassword }, error: null };
}
