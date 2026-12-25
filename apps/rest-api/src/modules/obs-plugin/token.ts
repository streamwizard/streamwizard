import { createHash, randomBytes } from "crypto";
import { readBearerToken } from "@repo/service-token/bearer";

// The plugin token: what one OBS signs in with, for as long as it isn't
// revoked. It is given out once, when it is made. Only its SHA-256 is stored
// (obs_plugin_instances.token_hash): a plain hash is enough for 256 random bits.
//
// It never goes into a log, an error report or a URL. No env import here, so
// the local token script (src/dev) can use this file.

const PLUGIN_TOKEN_PREFIX = "swlp_";
const PLUGIN_TOKEN = /^swlp_[A-Za-z0-9_-]{43}$/;

/** A new token: "swlp_" and 32 random bytes as base64url without padding. */
export function newPluginToken(): string {
  return PLUGIN_TOKEN_PREFIX + randomBytes(32).toString("base64url");
}

/** The form a token is stored in: its SHA-256 as 64 lowercase hex characters. */
export function hashPluginToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/**
 * The token from an `Authorization: Bearer swlp_…` header. null without one, or
 * when it doesn't look exactly like a plugin token, so that costs no read.
 */
export function readPluginToken(authorization: string | null | undefined): string | null {
  const token = readBearerToken(authorization);
  return token !== null && PLUGIN_TOKEN.test(token) ? token : null;
}
