import type { MiddlewareHandler } from "hono";
import { createServiceTokenVerifier, type ServiceJwk, type ServiceScope } from "@repo/service-token";
import { readBearerToken } from "@repo/service-token/bearer";

/**
 * Server-to-server auth with a service token (@repo/service-token), the way
 * ws-server checks its callers: a 60-second EdDSA token, signed by a key in
 * `jwks` that belongs to the service named in `sub`, for this scope (which
 * also fixes the audience), and a service whose policy allows that scope.
 * Without keys the routes don't exist (404).
 */
export function serviceTokenAuth(scope: ServiceScope, jwks: { keys: ServiceJwk[] } | undefined): MiddlewareHandler {
  const verify = jwks ? createServiceTokenVerifier(jwks) : null;
  return async (c, next) => {
    if (!verify) return c.json({ error: "Not found" }, 404);
    const token = readBearerToken(c.req.header("authorization"));
    if (!token) return c.json({ error: "Unauthorized" }, 401);
    try {
      await verify(token, scope);
    } catch {
      return c.json({ error: "Unauthorized" }, 401);
    }
    await next();
  };
}
