import { TARGET_CLAIM, type ServiceScope } from "./policy";

// What signing (index.ts) and checking (verify.ts) a token have to agree on.

export const SERVICE_TOKEN_ISSUER = "streamwizard-service-token";
export const SERVICE_TOKEN_TTL_SECONDS = 60;

/** Extra claims a token can carry, e.g. `node` on an ingest-node token or `guild` on a discord-servers one. */
export type ServiceTokenClaims = Record<string, string>;

/** Claims the token format owns; extra claims can't replace them. */
export const RESERVED_CLAIMS = new Set(["iss", "aud", "sub", "iat", "exp", "nbf", "jti", "scope", "env"]);

/** Scopes whose tokens must name something, and which claim does it. */
export const REQUIRED_CLAIM: Partial<Record<ServiceScope, string>> = { "ingest-node": "node", ...TARGET_CLAIM };

export function checkRequiredClaim(scope: ServiceScope, claims: ServiceTokenClaims): void {
  const name = REQUIRED_CLAIM[scope];
  if (name && !(typeof claims[name] === "string" && claims[name].length > 0)) {
    throw new Error(`a ${scope} token needs a non-empty ${name} claim`);
  }
}

/**
 * The environment this process signs and checks tokens for: `APP_ENV ||
 * NODE_ENV`, the name Sentry uses as well. Undefined outside staging and
 * production: a token from a developer's machine names none, and nothing
 * there checks it.
 */
export function tokenEnvironment(): string | undefined {
  const name = process.env.APP_ENV || process.env.NODE_ENV;
  return name === "staging" || name === "production" ? name : undefined;
}
