import type { GuildMember } from "discord.js";
import { supabase } from "@repo/supabase";
import { getCommandRoles } from "@repo/supabase/queries/discord/discord";
import { TtlCache } from "@repo/ttl-cache";

const CACHE_TTL_MS = 5 * 60 * 1000;
const cache = new TtlCache<string[]>({ ttlMs: CACHE_TTL_MS });

function cacheKey(guildId: string, commandName: string) {
  return `${guildId}:${commandName}`;
}

/** Throws when the database doesn't say, which isn't "no roles set". That is never cached, so the next call asks again. */
async function getAllowedRoleIds(guildId: string, commandName: string): Promise<string[]> {
  const roleIds = await cache.fetch(cacheKey(guildId, commandName), async () => {
    const rows = await getCommandRoles(supabase, guildId, commandName);
    return rows.map((row) => row.role_id);
  });
  return roleIds ?? [];
}

// Call after add/remove so the change takes effect immediately instead of
// waiting out the cache TTL.
export function invalidateCommandPermissionCache(guildId: string, commandName: string) {
  cache.delete(cacheKey(guildId, commandName));
}

// Drops every cached command for the guild — used when web-admin saves and
// can't say which command changed.
export function invalidateGuildPermissionCache(guildId: string) {
  cache.deleteWhere((key) => key.startsWith(`${guildId}:`));
}

// A command with no configured roles is open to everyone in the guild.
// Outside a guild (DMs) there's no role context to check against, so commands
// run unrestricted there. The server owner bypasses allowlists entirely, so
// restricting /permissions itself can never lock them out of undoing it.
//
// Throws when the roles can't be read: the command then doesn't run, and the
// member is told to try again.
//
// Commands in ALWAYS_OPEN skip the allowlist: /privacy lets every member see
// and erase their own activity data, so a role restriction must not block it.
const ALWAYS_OPEN = new Set(["privacy"]);

export async function canRunCommand(member: GuildMember | null, commandName: string): Promise<boolean> {
  if (!member) return true;
  if (ALWAYS_OPEN.has(commandName)) return true;
  if (member.id === member.guild.ownerId) return true;

  const allowedRoleIds = await getAllowedRoleIds(member.guild.id, commandName);
  if (allowedRoleIds.length === 0) return true;

  return allowedRoleIds.some((roleId) => member.roles.cache.has(roleId));
}
