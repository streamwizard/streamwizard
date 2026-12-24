import { reportError } from "@repo/sentry";
import { supabase } from "@repo/supabase";
import { lookupNodeByApiKeyHash } from "@repo/supabase/queries/obs-nodes/node-api-keys";
import { issueCloudPluginToken, revokeCloudPluginToken } from "@repo/supabase/queries/obs-plugin/cloud-plugin-tokens";
import { hashPluginToken, newPluginToken } from "@/modules/obs-plugin/token";

// The plugin token of a Cloud OBS: how the StreamWizard plugin in its container
// signs in at /api/obs-plugin. obs-instance-manager asks for one for every
// container it builds, which ends the one before it, and revokes it when the
// instance is stopped. After a container that exits by itself it stays until
// the next start or stop. Deleting the instance deletes it, and revoking the
// node's key ends it (queries/obs-nodes/node-keys.ts). If the manager gets none,
// OBS starts without: its plugin signs in from the next start on.
//
// "not_found" for a missing instance and for another node's alike, so a node
// can't tell whether an id exists elsewhere. Never log or report the token.

type Failure = { ok: false; reason: "not_found" | "failed" };

/**
 * POST /api/obs-nodes/instances/:id/plugin-token: a new token. The old one and its sessions are over.
 *
 * The node signs in with a key that is remembered for a minute
 * (middleware/node-key-auth.ts), and the token has no end date. So the key is
 * looked up again, and one that no longer works gets "not_found". That happens
 * after the token is stored: a revoke of the key at the same moment either finds
 * the token and ends it, or is seen here.
 */
export async function issueInstancePluginToken(
  node: { id: string; keyHash: string },
  id: string,
): Promise<{ ok: true; token: string } | Failure> {
  const token = newPluginToken();
  try {
    if (!(await issueCloudPluginToken(supabase, id, node.id, hashPluginToken(token)))) {
      return { ok: false, reason: "not_found" };
    }
    if ((await lookupNodeByApiKeyHash(supabase, node.keyHash)) !== node.id) {
      await revokeCloudPluginToken(supabase, id, node.id);
      return { ok: false, reason: "not_found" };
    }
    return { ok: true, token };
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
