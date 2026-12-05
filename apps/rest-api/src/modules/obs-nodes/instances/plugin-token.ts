import { reportError } from "@repo/sentry";
import { supabase } from "@repo/supabase";
import { issueCloudPluginToken, revokeCloudPluginToken } from "@repo/supabase/queries/obs-plugin/cloud-plugin-tokens";
import { hashPluginToken, newPluginToken } from "@/modules/obs-plugin/token";

// The plugin token of a cloud OBS instance (SWIRL-221). obs-instance-manager
// asks for a new one for every container it builds and revokes it when it
// stops the container. Only for an instance on the calling node:
// "not_found" for any other id, so a node can't tell whether an id exists
// elsewhere.
//
// The token is returned once and never logged; only its hash is stored.

type Failure = { ok: false; reason: "not_found" | "failed" };

/** POST /api/obs-nodes/instances/:id/plugin-token */
export async function issueInstancePluginToken(nodeId: string, id: string): Promise<{ ok: true; token: string } | Failure> {
  const token = newPluginToken();
  try {
    if (!(await issueCloudPluginToken(supabase, id, nodeId, hashPluginToken(token)))) return { ok: false, reason: "not_found" };
  } catch (err) {
    reportError(err, "obs-nodes: issue plugin token", { instanceId: id });
    return { ok: false, reason: "failed" };
  }
  return { ok: true, token };
}

/** DELETE /api/obs-nodes/instances/:id/plugin-token */
export async function revokeInstancePluginToken(nodeId: string, id: string): Promise<{ ok: true } | Failure> {
  try {
    return (await revokeCloudPluginToken(supabase, id, nodeId)) ? { ok: true } : { ok: false, reason: "not_found" };
  } catch (err) {
    reportError(err, "obs-nodes: revoke plugin token", { instanceId: id });
    return { ok: false, reason: "failed" };
  }
}
