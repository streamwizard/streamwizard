import { reportError } from "@repo/sentry";
import { supabase } from "@repo/supabase";
import { issueCloudPluginToken, revokeCloudPluginToken } from "@repo/supabase/queries/obs-plugin/cloud-plugin-tokens";
import { hashPluginToken, newPluginToken } from "@/modules/obs-plugin/token";

// The plugin token of a Cloud OBS: how the StreamWizard plugin in its container
// signs in at /api/obs-plugin. obs-instance-manager asks for one for every
// container it builds and revokes it when the container is gone. If it gets
// none, OBS starts without: its plugin signs in from the next start on.
//
// "not_found" for a missing instance and for another node's alike, so a node
// can't tell whether an id exists elsewhere. Never log or report the token.

type Failure = { ok: false; reason: "not_found" | "failed" };

/** POST /api/obs-nodes/instances/:id/plugin-token: a new token. The old one and its sessions are over. */
export async function issueInstancePluginToken(
  nodeId: string,
  id: string,
): Promise<{ ok: true; token: string } | Failure> {
  const token = newPluginToken();
  try {
    const issued = await issueCloudPluginToken(supabase, id, nodeId, hashPluginToken(token));
    return issued ? { ok: true, token } : { ok: false, reason: "not_found" };
  } catch (err) {
    reportError(err, "obs-nodes.issue-plugin-token", { instanceId: id });
    return { ok: false, reason: "failed" };
  }
}

/** DELETE /api/obs-nodes/instances/:id/plugin-token. ok also for an instance without a token. */
export async function revokeInstancePluginToken(nodeId: string, id: string): Promise<{ ok: true } | Failure> {
  try {
    const revoked = await revokeCloudPluginToken(supabase, id, nodeId);
    return revoked ? { ok: true } : { ok: false, reason: "not_found" };
  } catch (err) {
    reportError(err, "obs-nodes.revoke-plugin-token", { instanceId: id });
    return { ok: false, reason: "failed" };
  }
}
