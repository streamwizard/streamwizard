"use server";

import { reportActionError } from "@/lib/action-error";
import { tryAuthContext } from "@/lib/auth";
import { getCloudObsAccess, NO_CLOUD_OBS_PLAN } from "@/lib/obs/cloud-obs-access";
import { createAdminClient } from "@repo/supabase/next/admin";
import { getInstanceNode } from "@repo/supabase/queries/obs-nodes/instances";
import { signNodeToken, type BrowserNodeScope } from "@repo/node-token";
import { planRefusal } from "@/lib/plan-refusal";
import { mintNodeTokenSchema } from "@/schemas/obs";

// The browser calls the OBS node directly (start/stop, media files, ws-tickets)
// but never with the user's Supabase session. It asks here first for a node
// token: valid for 60 seconds, only on the node this instance runs on, only
// for the one action and the one instance. Both arguments come from the
// client, so the scope is checked against the streamer allowlist and the
// instance against ownership before anything is signed. The plan is checked
// too: no token at all without access, and nothing that creates an instance
// without a plan that may start things. Starting an existing instance is
// checked again on the node, so a past_due user can still stop theirs.
export async function mintNodeTokenAction(
  instanceId: string,
  scope: BrowserNodeScope,
): Promise<{ data: { token: string } | null; error: string | null }> {
  const ctx = await tryAuthContext();
  if (!ctx) return { data: null, error: "Unauthenticated" };
  const parsed = mintNodeTokenSchema.safeParse({ instanceId, scope });
  if (!parsed.success) return { data: null, error: "Invalid request" };
  const { instanceId: id, scope: tokenScope } = parsed.data;

  const refusal = await planRefusal(async () => {
    const access = await getCloudObsAccess(ctx.supabase);
    return access.canAccess && (tokenScope !== "instances:create" || access.canInteract);
  }, NO_CLOUD_OBS_PLAN);
  if (refusal) return { data: null, error: refusal };

  try {
    const node = await getInstanceNode(createAdminClient(), id, ctx.user.id);
    if (!node) return { data: null, error: "Instance not found." };

    const token = await signNodeToken({ nodeId: node.nodeId, userId: ctx.user.id, scope: tokenScope, instanceId: id, role: "user" });
    return { data: { token }, error: null };
  } catch (err) {
    reportActionError(err, "node-token: sign", { scope });
    return { data: null, error: "Couldn't authorize this request. Try again in a moment." };
  }
}
