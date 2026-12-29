import { decodeProtectedHeader, errors, importJWK, jwtVerify } from "jose";
import { isServiceName, SCOPE_AUDIENCE, serviceMay, type ServiceAudience, type ServiceName, type ServiceScope } from "./policy";
import type { ServiceJwk } from "./signing-jwk";
import {
  checkRequiredClaim,
  REQUIRED_CLAIM,
  RESERVED_CLAIMS,
  SERVICE_TOKEN_ISSUER,
  SERVICE_TOKEN_TTL_SECONDS,
  tokenEnvironment,
  type ServiceTokenClaims,
} from "./token-format";

// Checking a service token, in the service that receives it.

const CLOCK_TOLERANCE_SECONDS = 5;

/** Same three-part shape every JWT has. */
export function looksLikeJwt(token: string): boolean {
  return token.split(".").length === 3;
}

export interface VerifiedServiceToken {
  service: ServiceName;
  /** The token's extra claims (string values only), e.g. `node`. */
  claims: ServiceTokenClaims;
}

export type ServiceTokenVerifier = (token: string, scope: ServiceScope) => Promise<VerifiedServiceToken>;

/**
 * Builds the verifier for one receiving service (`audience`) from its public
 * key set ({ keys: ServiceJwk[] }, e.g. WS_SERVICE_JWKS). It returns the
 * calling service and the token's extra claims, or throws when the token is
 * invalid or addressed to another service, the key is not bound to the
 * service in `sub`, the token was signed for another action or another
 * environment, the service may not do this action, or a claim the action needs
 * is missing.
 */
export function createServiceTokenVerifier(jwks: { keys: ServiceJwk[] }, audience: ServiceAudience): ServiceTokenVerifier {
  const byKid = new Map<string, { jwk: ServiceJwk; key: Promise<CryptoKey | Uint8Array> }>();
  for (const jwk of jwks.keys) {
    if (!jwk.kid || !isServiceName(jwk.svc)) throw new Error("every service JWKS key needs a kid and a known svc");
    if (jwk.d) throw new Error("a service JWKS must hold public keys only");
    byKid.set(jwk.kid, { jwk, key: importJWK(jwk, "EdDSA") });
  }

  return async (token, scope) => {
    // A route asking for another service's action is a wiring bug, not a bad token.
    if (SCOPE_AUDIENCE[scope] !== audience) throw new Error(`${audience} does not handle ${scope}`);
    const { kid, alg } = decodeProtectedHeader(token);
    if (alg !== "EdDSA") throw new errors.JOSEAlgNotAllowed("only EdDSA service tokens are accepted");
    const entry = kid ? byKid.get(kid) : undefined;
    if (!entry) throw new errors.JWKSNoMatchingKey("unknown service key");

    const { payload } = await jwtVerify(token, await entry.key, {
      issuer: SERVICE_TOKEN_ISSUER,
      audience,
      algorithms: ["EdDSA"],
      maxTokenAge: `${SERVICE_TOKEN_TTL_SECONDS}s`,
      clockTolerance: CLOCK_TOLERANCE_SECONDS,
      requiredClaims: ["sub", "exp", "iat", "jti"],
    });

    const service = entry.jwk.svc;
    if (payload.sub !== service) throw new errors.JWTClaimValidationFailed("key belongs to another service", payload, "sub");
    if (payload.scope !== scope) throw new errors.JWTClaimValidationFailed("token is for another action", payload, "scope");
    // TODO(SW-869, 2026-12-23): refuse a token without `env` too, one production release after this one.
    const environment = tokenEnvironment();
    if (environment && payload.env !== undefined && payload.env !== environment) {
      throw new errors.JWTClaimValidationFailed("token is for another environment", payload, "env");
    }
    if (!serviceMay(service, scope)) {
      throw new errors.JWTClaimValidationFailed(`${service} may not ${scope}`, payload, "scope");
    }
    const claims: ServiceTokenClaims = {};
    for (const [name, value] of Object.entries(payload)) {
      if (!RESERVED_CLAIMS.has(name) && typeof value === "string") claims[name] = value;
    }
    try {
      checkRequiredClaim(scope, claims);
    } catch (err) {
      throw new errors.JWTClaimValidationFailed((err as Error).message, payload, REQUIRED_CLAIM[scope]);
    }
    return { service, claims };
  };
}
