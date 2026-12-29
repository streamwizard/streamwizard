import type { DiscordChannel, DiscordPermissionOverwrite } from "../guilds/types";
import { combinePermissions, DiscordPermission, hasPermission } from "./permissions";
import type { RoleFacts } from "./role-rules";

interface Viewer {
  userId: string;
  roleIds: readonly string[];
}

interface ViewOptions {
  guild: { id: string; owner_id: string };
  roles: readonly RoleFacts[];
  /** What the member sees without the Administrator permission: only what somebody gave them on purpose. */
  withoutAdministrator?: boolean;
}

/** Whether a member can see a channel, by Discord's own order: the server, @everyone, their roles, and then the member. */
export function canViewChannel(
  { userId, roleIds }: Viewer,
  channel: Pick<DiscordChannel, "permission_overwrites">,
  { guild, roles, withoutAdministrator = false }: ViewOptions,
): boolean {
  if (userId === guild.owner_id) return true;
  // Everybody has @everyone, but Discord leaves it out of a member's roles.
  const held = combinePermissions(roles.filter(({ id }) => id === guild.id || roleIds.includes(id)).map(({ permissions }) => permissions));
  if (!withoutAdministrator && hasPermission(held, DiscordPermission.Administrator)) return true;

  const rules = channel.permission_overwrites ?? [];
  const steps: DiscordPermissionOverwrite[][] = [
    rules.filter(({ id }) => id === guild.id),
    rules.filter(({ id, type }) => type === 0 && id !== guild.id && roleIds.includes(id)),
    rules.filter(({ id, type }) => type === 1 && id === userId),
  ];
  const view = DiscordPermission.ViewChannel;
  let sees = (held & view) === view;
  for (const step of steps) {
    // Within one step a yes wins from a no.
    if (step.some(({ allow = "0" }) => (BigInt(allow) & view) === view)) sees = true;
    else if (step.some(({ deny = "0" }) => (BigInt(deny) & view) === view)) sees = false;
  }
  return sees;
}
