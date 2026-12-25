import type { JWK } from "jose";
import { z } from "zod";
import { isServiceName, type ServiceName } from "./policy";

/** A key as stored: a JWK plus the service it belongs to (`svc`). */
export type ServiceJwk = JWK & { kid: string; svc: ServiceName };

/**
 * Reads a WS_SERVICE_SIGNING_JWK value: an Ed25519 private JWK with a `kid`
 * and a known `svc`. Returns null for anything else. It reads no environment
 * and imports no crypto, so app env schemas can call it at boot, including in
 * a Next app whose env.ts also ends up in the browser bundle.
 */
export function parseServiceSigningJwk(raw: string): ServiceJwk | null {
  let jwk: unknown;
  try {
    jwk = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof jwk !== "object" || jwk === null) return null;
  const key = jwk as Partial<ServiceJwk>;
  if (key.kty !== "OKP" || key.crv !== "Ed25519" || !key.d || !key.kid || !isServiceName(key.svc)) return null;
  return key as ServiceJwk;
}

/** True when `raw` is a usable WS_SERVICE_SIGNING_JWK. */
export function isServiceSigningJwk(raw: string): boolean {
  return parseServiceSigningJwk(raw) !== null;
}

export const SERVICE_SIGNING_JWK_ERROR = "must be an Ed25519 private JWK with a kid and a known svc";

/**
 * WS_SERVICE_SIGNING_JWK in an app's env schema. In production the app doesn't
 * start without it (a Next app answers 500, its health check too): overlays,
 * dashboards and the auto switcher would silently get nothing from that app.
 * Staging and a developer's machine do start, and @repo/ws-client reports what
 * stays off. A malformed key never starts.
 *
 * `environment` is `APP_ENV || NODE_ENV`, the name Sentry uses as well. Next
 * apps need APP_ENV: their server sets NODE_ENV to production everywhere.
 * With `kmsKeyId` (KMS_KEY_ID) the key is in Infisical KMS, so this one isn't needed.
 */
export function serviceSigningJwkEnv(environment: string | undefined, kmsKeyId?: string) {
  const key = z.string("is required in production").min(1).refine(isServiceSigningJwk, SERVICE_SIGNING_JWK_ERROR);
  return environment === "production" && !kmsKeyId ? key : key.optional();
}
