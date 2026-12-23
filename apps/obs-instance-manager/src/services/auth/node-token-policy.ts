import type { NodeTokenScope } from "./node-token";

// Which roles and scopes each signer may put in a node token, keyed by the
// `svc` member of its public JWK (SWIRL-420). A key can then only do what its
// own app does: web-admin acts as admin, web-streamwizard as the signed-in
// streamer, and rest-api deletes instances when an account is deleted
// (@repo/node-token/teardown), controls them and sends OBS commands
// (SWIRL-419). obs:command is rest-api's alone: web-streamwizard may not sign it.
//
// Everything packages/node-token/src/policy.ts lets a signer sign has to be
// accepted here, or the node refuses a token our own apps send. This copy may
// accept more for a signer (listed in the test next to this file), never less.
export const NODE_TOKEN_POLICY: Record<string, { roles: readonly string[]; scopes: readonly NodeTokenScope[] }> = {
  // instances:create is the admin panel's "create instance".
  "web-admin": { roles: ["admin"], scopes: ["admin:instances", "admin:ws-ticket", "instances:create"] },
  "web-streamwizard": {
    roles: ["user"],
    scopes: ["instances:create", "instances:read", "instances:control", "instances:delete", "files", "ws-ticket"],
  },
  "rest-api": { roles: ["user"], scopes: ["instances:control", "instances:delete", "obs:command"] },
};

/** True when a key for this signer may issue a token with this role and scope. */
export function signerAllows(svc: unknown, role: string, scope: NodeTokenScope): boolean {
  const policy = typeof svc === "string" && Object.hasOwn(NODE_TOKEN_POLICY, svc) ? NODE_TOKEN_POLICY[svc] : undefined;
  return !!policy && policy.roles.includes(role) && policy.scopes.includes(scope);
}
