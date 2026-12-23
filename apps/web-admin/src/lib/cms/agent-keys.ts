import { agentKeyStart } from "@repo/cms/agent/key-rules";
import type { AgentKeyRow } from "@/types/cms";

// The keys of admins' AI agents, as the page lists them. Pure.

interface StoredKey {
  id: string;
  user_id: string;
  name: string;
  public_id: string;
  created_at: string;
  expires_at: string;
  revoked_at: string | null;
  last_used_at: string | null;
}

/**
 * The rule of cms_agent_key_works in the database, with the reason. Whether the
 * owner's account is banned or deleted is known only there, and isn't shown here.
 */
export function toAgentKeyRow(
  key: StoredKey,
  { owner, ownerIsAdmin, now = Date.now() }: { owner: string | null; ownerIsAdmin: boolean; now?: number },
): AgentKeyRow {
  const state = key.revoked_at
    ? "off"
    : Date.parse(key.expires_at) <= now
      ? "ended"
      : ownerIsAdmin
        ? "works"
        : "no admin";
  return {
    id: key.id,
    name: key.name,
    start: agentKeyStart(key.public_id),
    owner,
    state,
    createdAt: key.created_at,
    expiresAt: key.expires_at,
    lastUsedAt: key.last_used_at,
  };
}
