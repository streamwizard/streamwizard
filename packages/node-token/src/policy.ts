// Who may sign which node tokens.
//
// Each signer has its own key pair. Its public key in NODE_TOKEN_PUBLIC_JWKS
// names it in `svc`, and a verifier accepts from that key only the role and
// scopes listed here. A node checks tokens itself (obs-instance-manager), so
// its copy of this table has to match.

/** Scopes a streamer's browser can ask web-streamwizard for. */
export const BROWSER_NODE_SCOPES = [
  "instances:create",
  "instances:read",
  "instances:control",
  "instances:delete",
  "files",
  "ws-ticket",
] as const;

/**
 * Scopes a streamer's token can carry. With `obs:command` rest-api gets a
 * ticket for the phone's own obs-websocket connection to one running instance.
 * What the phone can send over it is the node's list (TOKEN_ALLOWED_REQUESTS in
 * obs-instance-manager), not rest-api's. Only rest-api signs this scope, so it
 * is not one a browser can ask for.
 */
export const USER_NODE_SCOPES = [...BROWSER_NODE_SCOPES, "obs:command"] as const;

/** Scopes only web-admin mints, always with role "admin". */
export const ADMIN_NODE_SCOPES = ["admin:instances", "admin:ws-ticket"] as const;

export type BrowserNodeScope = (typeof BROWSER_NODE_SCOPES)[number];
export type UserNodeScope = (typeof USER_NODE_SCOPES)[number];
export type AdminNodeScope = (typeof ADMIN_NODE_SCOPES)[number];
export type NodeTokenScope = UserNodeScope | AdminNodeScope;
export type NodeTokenRole = "user" | "admin";

export function isUserNodeScope(value: unknown): value is UserNodeScope {
  return typeof value === "string" && (USER_NODE_SCOPES as readonly string[]).includes(value);
}

export function isAdminNodeScope(value: unknown): value is AdminNodeScope {
  return typeof value === "string" && (ADMIN_NODE_SCOPES as readonly string[]).includes(value);
}

export const NODE_TOKEN_SIGNERS = ["web-admin", "web-streamwizard", "rest-api"] as const;
export type NodeTokenSigner = (typeof NODE_TOKEN_SIGNERS)[number];

export function isNodeTokenSigner(value: unknown): value is NodeTokenSigner {
  return typeof value === "string" && (NODE_TOKEN_SIGNERS as readonly string[]).includes(value);
}

/**
 * The table itself. Exported so the node's own test can compare its copy with
 * it (apps/obs-instance-manager/src/services/auth/node-token-policy.test.ts);
 * everything else asks signerMay().
 */
export const NODE_TOKEN_SIGNER_POLICY: Record<
  NodeTokenSigner,
  { role: NodeTokenRole; scopes: readonly NodeTokenScope[] }
> = {
  "web-admin": { role: "admin", scopes: ADMIN_NODE_SCOPES },
  // What a signed-in streamer does, plus their own account deletion (teardown.ts).
  "web-streamwizard": { role: "user", scopes: BROWSER_NODE_SCOPES },
  // Account deletions rest-api runs itself (teardown.ts), and Cloud OBS for the
  // StreamWizard Live app: starting an instance and connecting the phone to its OBS.
  "rest-api": { role: "user", scopes: ["instances:control", "instances:delete", "obs:command"] },
};

export function signerMay(signer: NodeTokenSigner, role: NodeTokenRole, scope: NodeTokenScope): boolean {
  const policy = NODE_TOKEN_SIGNER_POLICY[signer];
  return policy.role === role && policy.scopes.includes(scope);
}
