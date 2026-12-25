import { PermissionFlagsBits, type Guild } from "discord.js";
import { whyRoleNotAllowed, type RoleManager, type RoleRefusal } from "@repo/discord-api/role-rules";
import { supabase } from "@repo/supabase";
import { listReservedRoleIds } from "@repo/supabase/queries/discord/servers/reserved-roles";
import { listRoleRules } from "@repo/supabase/queries/discord/servers/role-rules";
import { TtlCache } from "@repo/ttl-cache";
import { findBotMember } from "@/lib/find-member";

// Roles that anybody can get: by joining, or by pressing a button. Asked right
// before a role is given, not only when the streamer picked it: since then it
// can have got more permissions, have moved above the bot or be deleted.

/** Why nobody gets the role, by its code in discord_server_problems. */
export type OpenRoleProblem =
  | "role_gone"
  | "role_managed"
  | "role_reserved"
  | "role_too_powerful"
  | "role_too_high"
  | "bot_cannot_manage_roles"
  | "role_from_twitch";

const PROBLEM_OF: Partial<Record<RoleRefusal, OpenRoleProblem>> = {
  missing: "role_gone",
  everyone: "role_managed",
  managed: "role_managed",
  reserved: "role_reserved",
  powerful: "role_too_powerful",
  bot_no_manage_roles: "bot_cannot_manage_roles",
  bot_too_low: "role_too_high",
};

interface TakenRoles {
  /** Ticket staff, voice staff and roles with command permissions. */
  reserved: readonly string[];
  /** Roles that somebody gets for what they do on Twitch. */
  fromTwitch: ReadonlySet<string>;
}

const takenRoles = new TtlCache<TakenRoles>({ ttlMs: 30_000 });

async function readTakenRoles(guildId: string): Promise<TakenRoles> {
  const [reserved, rules] = await Promise.all([
    listReservedRoleIds(supabase, guildId),
    listRoleRules(supabase, guildId),
  ]);
  return { reserved, fromTwitch: new Set(rules.map((rule) => rule.role_id)) };
}

/** After something about the server's roles was saved. */
export const forgetTakenRoles = (guildId: string): void => takenRoles.delete(guildId);

async function botIn(guild: Guild): Promise<RoleManager> {
  const me = await findBotMember(guild);
  return {
    isOwner: guild.ownerId === me.id,
    canManageRoles: me.permissions.has(PermissionFlagsBits.ManageRoles),
    highestPosition: me.roles.highest.position,
  };
}

/**
 * Why a role can't go to whoever joins or presses a button, or null when it
 * can. A role that stands for something on Twitch (a rule gives it, or it is
 * the live role) is never open to everybody: having it would mean nothing any
 * more, and taking it off with a button would undo what somebody earned.
 * Throws when it can't be checked right now, which isn't a no.
 */
export async function whyNotForEverybody(
  guild: Guild,
  roleId: string,
  liveRoleId: string | null,
): Promise<OpenRoleProblem | null> {
  const taken = await takenRoles.fetch(guild.id, () => readTakenRoles(guild.id));
  if (!taken) throw new Error("The roles in use weren't read");
  const role = guild.roles.cache.get(roleId);
  const refusal = whyRoleNotAllowed({
    role: role
      ? { id: role.id, position: role.position, managed: role.managed, permissions: role.permissions.bitfield }
      : null,
    guildId: guild.id,
    bot: await botIn(guild),
    reservedRoleIds: taken.reserved,
  });
  const problem = refusal && PROBLEM_OF[refusal];
  // What is left says that it couldn't be checked.
  if (refusal && !problem) throw new Error(`Can't tell whether the role may be given: ${refusal}`);
  if (problem) return problem;
  return taken.fromTwitch.has(roleId) || roleId === liveRoleId ? "role_from_twitch" : null;
}
