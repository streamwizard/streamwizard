import { createHash } from "crypto";
import { readBearerToken } from "@repo/service-token/bearer";

// The plugin token: the long-lived credential of one OBS instance (SWIRL-146).
// "swlp_" + 32 bytes from the CSPRNG as base64url without padding, 48
// characters in all. It is returned once, when the instance is made; only its
// SHA-256 is stored (obs_plugin_instances.token_hash). A plain hash is
// enough: the token has 256 bits of entropy, like the node API keys.
//
// The token never reaches a log, an error report or a URL. No env import
// here, so the local test-token script can use this file as is.

export const PLUGIN_TOKEN_PREFIX = "swlp_";

const PLUGIN_TOKEN = /^swlp_[A-Za-z0-9_-]{43}$/;

/** A new plugin token. Show it once, store only `hashPluginToken` of it. */
export function newPluginToken(): string {
  return PLUGIN_TOKEN_PREFIX + Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url");
}

/** SHA-256 of a plugin token as 64 lowercase hex characters (the stored form). */
export function hashPluginToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/**
 * The plugin token from an `Authorization: Bearer swlp_…` header, or null
 * when the header is missing, uses another scheme or doesn't hold a
 * well-formed token. Exact match: no trimming, no other token shapes, so a
 * malformed value costs no database read.
 */
export function readPluginToken(authorization: string | null | undefined): string | null {
  const token = readBearerToken(authorization);
  return token !== null && PLUGIN_TOKEN.test(token) ? token : null;
}
