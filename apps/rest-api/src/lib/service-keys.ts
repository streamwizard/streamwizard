import { NODE_TOKEN_SIGNERS } from "@repo/node-token";
import { allServiceKeys } from "@repo/service-token/public-keys";
import { env } from "@/env";
import type { NodeTokenJwks } from "@/lib/node-token-jwks";

/** The services that may call /internal/*: SERVICE_PUBLIC_KEYS and the older REST_API_SERVICE_JWKS. */
export const internalCallerKeys = () => allServiceKeys(env.REST_API_SERVICE_JWKS, env.SERVICE_PUBLIC_KEYS);

/**
 * The keys OBS nodes check node tokens with: NODE_TOKEN_PUBLIC_JWKS, and from
 * SERVICE_PUBLIC_KEYS the apps that sign node tokens. Null when there are none.
 */
export function nodeTokenKeys(): NodeTokenJwks | null {
  const byKid = new Map((env.NODE_TOKEN_PUBLIC_JWKS?.keys ?? []).map((key) => [key.kid, key]));
  for (const { x, kid, svc } of env.SERVICE_PUBLIC_KEYS?.keys ?? []) {
    const signer = NODE_TOKEN_SIGNERS.find((name) => name === svc);
    if (x && signer) byKid.set(kid, { kty: "OKP", crv: "Ed25519", x, kid, svc: signer });
  }
  return byKid.size > 0 ? { keys: [...byKid.values()] } : null;
}
