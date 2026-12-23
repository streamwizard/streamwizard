// The rules for the key of an AI agent that the browser may know too. Making
// and hashing one needs node:crypto and lives in ./key.

/** What every key starts with, so a leaked one can be recognised. @repo/sentry masks it by this. */
export const AGENT_KEY_PREFIX = "swcms";

/** How long a key may work, in days. The database refuses more than 90. */
export const AGENT_KEY_DAYS = [7, 30, 90] as const;
export type AgentKeyDays = (typeof AGENT_KEY_DAYS)[number];

/** The longest name (cms_agent_keys_name_check). */
export const AGENT_KEY_NAME_MAX = 60;

/** How many keys of one admin can work at the same time. The database refuses more (cms_create_agent_key). */
export const AGENT_KEYS_MAX = 20;

/** The start of a key, enough to recognise it by and no use to anyone. */
export function agentKeyStart(publicId: string): string {
  return `${AGENT_KEY_PREFIX}_${publicId}`;
}
