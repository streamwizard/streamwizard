// Who may sign which node tokens. Kept apart from the signing and verifying
// code (and its jose import) so app env schemas can use it without pulling
// crypto into a browser bundle.
//
// Each signer has its own key pair; its public key in NODE_TOKEN_PUBLIC_JWKS
// names it in a `svc` member, and a verifier accepts only the roles and
// scopes listed here for that signer. A leaked web-streamwizard key can then
// never mint an admin token. The OBS node keeps a copy of this table
// (obs-instance-manager src/services/auth/node-token-policy.ts) that must match.

/** Scopes a streamer's token can carry. */
export const USER_NODE_SCOPES = [
  "instances:create",
  "instances:read",
  "instances:control",
  "instances:delete",
  "files",
  "ws-ticket",
  "obs:command",
] as const;

/** Scopes only web-admin mints, always with role "admin". */
export const ADMIN_NODE_SCOPES = ["admin:instances", "admin:ws-ticket"] as const;

export type UserNodeScope = (typeof USER_NODE_SCOPES)[number];
export type AdminNodeScope = (typeof ADMIN_NODE_SCOPES)[number];
export type NodeTokenScope = UserNodeScope | AdminNodeScope;
export type NodeTokenRole = "user" | "admin";

export const NODE_TOKEN_SIGNER_POLICY = {
  "web-admin": { roles: ["admin"], scopes: ADMIN_NODE_SCOPES },
  // Every streamer scope except obs:command, which only rest-api signs (SWIRL-419).
  "web-streamwizard": { roles: ["user"], scopes: USER_NODE_SCOPES.filter((scope) => scope !== "obs:command") },
  // The phone's Cloud OBS start (live-sessions/cloud-obs.ts) and its direct
  // obs-websocket ticket (live-sessions/cloud-obs-session.ts).
  "rest-api": { roles: ["user"], scopes: ["instances:control", "obs:command"] },
} as const satisfies Record<string, { roles: readonly NodeTokenRole[]; scopes: readonly NodeTokenScope[] }>;

export type NodeTokenSigner = keyof typeof NODE_TOKEN_SIGNER_POLICY;
export const NODE_TOKEN_SIGNERS = Object.keys(NODE_TOKEN_SIGNER_POLICY) as [NodeTokenSigner, ...NodeTokenSigner[]];

export function isNodeTokenSigner(value: unknown): value is NodeTokenSigner {
  return typeof value === "string" && Object.hasOwn(NODE_TOKEN_SIGNER_POLICY, value);
}

export function isUserNodeScope(value: unknown): value is UserNodeScope {
  return typeof value === "string" && (USER_NODE_SCOPES as readonly string[]).includes(value);
}

export function isAdminNodeScope(value: unknown): value is AdminNodeScope {
  return typeof value === "string" && (ADMIN_NODE_SCOPES as readonly string[]).includes(value);
}

export function signerMay(svc: NodeTokenSigner, role: string, scope: string): boolean {
  const policy = NODE_TOKEN_SIGNER_POLICY[svc];
  return (policy.roles as readonly string[]).includes(role) && (policy.scopes as readonly string[]).includes(scope);
}
