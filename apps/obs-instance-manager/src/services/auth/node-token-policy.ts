import type { NodeTokenScope } from "./node-token";

// Which roles and scopes each signer may put in a node token, keyed by the
// `svc` member of its public JWK (SWIRL-420). A leaked rest-api key can then
// only control instances and send OBS commands (SWIRL-419), never delete them or act as admin.
// obs:command is rest-api's alone: web-streamwizard may not sign it.
// Must match packages/node-token/src/policy.ts.
export const NODE_TOKEN_POLICY: Record<string, { roles: readonly string[]; scopes: readonly NodeTokenScope[] }> = {
  "web-admin": { roles: ["admin"], scopes: ["admin:instances", "admin:ws-ticket"] },
  "web-streamwizard": {
    roles: ["user"],
    scopes: ["instances:create", "instances:read", "instances:control", "instances:delete", "files", "ws-ticket"],
  },
  "rest-api": { roles: ["user"], scopes: ["instances:control", "obs:command"] },
};

/** True when a key for this signer may issue a token with this role and scope. */
export function signerAllows(svc: unknown, role: string, scope: NodeTokenScope): boolean {
  const policy = typeof svc === "string" && Object.hasOwn(NODE_TOKEN_POLICY, svc) ? NODE_TOKEN_POLICY[svc] : undefined;
  return !!policy && policy.roles.includes(role) && policy.scopes.includes(scope);
}
