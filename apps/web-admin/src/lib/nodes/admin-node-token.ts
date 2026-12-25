import { signNodeToken, type NodeTokenScope } from "@repo/node-token";

// Server-only. Every call to an OBS node carries a 60-second node token instead
// of the admin's Supabase session: valid on that one node, for one action and,
// where it applies, one instance. role "admin" is only ever signed here, after
// assertAdmin() (admin role + strong session), and the node still checks the
// role against rest-api on top of it. A token for a customer's instance is
// signed inside logged() (lib/admin-log/logged.ts).
export function signAdminNodeToken(userId: string, nodeId: string, scope: NodeTokenScope, instanceId?: string): Promise<string> {
  return signNodeToken({ nodeId, userId, scope, instanceId, role: "admin" });
}
