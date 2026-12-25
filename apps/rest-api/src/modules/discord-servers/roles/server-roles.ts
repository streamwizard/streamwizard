import { readServerRoles, type ServerRoles } from "@repo/discord-api";
import { whyRoleNotAllowed, type RoleFacts, type RoleRefusal } from "@repo/discord-api/role-rules";
import { supabase } from "@repo/supabase";
import { listReservedRoleIds } from "@repo/supabase/queries/discord/servers/reserved-roles";
import { listRoleRules } from "@repo/supabase/queries/discord/servers/role-rules";
import { TtlCache } from "@repo/ttl-cache";

// What the bot can do with the roles of a server right now. Asked for every
// role that is given or taken off: after the streamer picked it, a role can
// get more permissions, move above the bot or be deleted.

/** How old a look at the server may be to say yes. */
const YES_MS = 60_000;
/** And to say no: the streamer may have put it right a moment ago, and a no counts for a while. */
const NO_MS = 5_000;

interface ServerLook extends Pick<ServerRoles, "bot"> {
  readAt: number;
  roles: ReadonlyMap<string, RoleFacts>;
  reservedRoleIds: ReadonlySet<string>;
  /** The rules that give their role to the channel's moderators only. */
  moderatorRuleIds: ReadonlySet<string>;
}

const servers = new TtlCache<ServerLook>({ ttlMs: YES_MS });

async function look(guildId: string, maxAgeMs: number): Promise<ServerLook> {
  const known = servers.get(guildId);
  if (known && Date.now() - known.readAt < maxAgeMs) return known;

  const readAt = Date.now();
  const [{ roles, bot }, reservedRoleIds, rules] = await Promise.all([
    readServerRoles({ guildId }),
    listReservedRoleIds(supabase, guildId),
    listRoleRules(supabase, guildId),
  ]);
  const seen: ServerLook = {
    readAt,
    roles: new Map(roles.map((role) => [role.id, role])),
    bot,
    reservedRoleIds: new Set(reservedRoleIds),
    moderatorRuleIds: new Set(rules.filter((rule) => rule.kind === "moderator").map((rule) => rule.id)),
  };
  servers.set(guildId, seen);
  return seen;
}

type Check = (server: ServerLook) => RoleRefusal | null;

async function ask(guildId: string, check: Check): Promise<RoleRefusal | null> {
  return check(await look(guildId, YES_MS)) && check(await look(guildId, NO_MS));
}

/**
 * Why the bot may not give this role, or null when it may. `ruleId` is the
 * rule it is given for: only a rule for moderators may give a role that
 * moderates. Throws when Discord or the database doesn't answer.
 */
export function whyNotGive(guildId: string, roleId: string, ruleId: string | null): Promise<RoleRefusal | null> {
  return ask(guildId, ({ roles, bot, reservedRoleIds, moderatorRuleIds }) =>
    whyRoleNotAllowed({
      role: roles.get(roleId) ?? null,
      guildId,
      bot,
      reservedRoleIds,
      forModerators: ruleId !== null && moderatorRuleIds.has(ruleId),
    }),
  );
}

/** Why the bot can't take a role off that it gave. What the role can do doesn't matter then: the more it can, the sooner it has to go. */
export function whyNotTake(guildId: string, roleId: string): Promise<RoleRefusal | null> {
  return ask(guildId, ({ roles, bot }) => {
    const role = roles.get(roleId);
    return whyRoleNotAllowed({ role: role ? { ...role, permissions: "0" } : null, guildId, bot, reservedRoleIds: [] });
  });
}

/** For tests. */
export const forgetServerRoles = (): void => servers.clear();
