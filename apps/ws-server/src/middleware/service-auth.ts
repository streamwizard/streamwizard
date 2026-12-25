import { createServiceAuth } from "@repo/service-token";
import { allServiceKeys } from "@repo/service-token/public-keys";
import { env } from "@/lib/env";

// Who may call ws-server's server-to-server surface, and for what. Each of our
// services signs a 60-second token per action (@repo/service-token); the
// public keys and the service each one belongs to come from
// SERVICE_PUBLIC_KEYS and the older WS_SERVICE_JWKS. There is no shared
// secret: without either nothing gets in.

const serviceAuth = createServiceAuth({ audience: "ws-server", jwks: allServiceKeys(env.WS_SERVICE_JWKS, env.SERVICE_PUBLIC_KEYS) });

export const serviceAuthConfigured = serviceAuth.configured;
export const authorizeService = serviceAuth.authorize;
