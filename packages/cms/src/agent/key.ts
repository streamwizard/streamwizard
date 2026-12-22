import { randomBytes } from "node:crypto";
import { createPreviewToken, hashPreviewToken, toPgBytea } from "../preview-token";
import { AGENT_KEY_PREFIX, agentKeyStart } from "./key-rules";

// Server-only (node:crypto). A key is "swcms_<id>_<secret>": the id finds the
// row, the secret is 32 random bytes, and only the sha256 of the whole key is
// stored. The same token and hash as a preview link.

const KEY = new RegExp(`^${AGENT_KEY_PREFIX}_([0-9a-f]{12})_[A-Za-z0-9_-]{43}$`);

/** The hash of a key, as PostgREST reads and writes the column. */
export function hashAgentKey(key: string): string {
  return toPgBytea(hashPreviewToken(key));
}

export interface NewAgentKey {
  /** Shown once, stored nowhere. */
  key: string;
  publicId: string;
  hash: string;
}

export function createAgentKey(): NewAgentKey {
  const publicId = randomBytes(6).toString("hex");
  const key = `${agentKeyStart(publicId)}_${createPreviewToken()}`;
  return { key, publicId, hash: hashAgentKey(key) };
}

/** The part of a key that isn't secret. Null when this can't be a key. */
export function agentKeyId(key: string): string | null {
  return KEY.exec(key)?.[1] ?? null;
}
