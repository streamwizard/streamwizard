import type { Guild } from "discord.js";
import { supabase } from "@repo/supabase";
import { findOwnRoleChanges } from "@repo/supabase/queries/discord/servers/role-marks";
import { roleChanged } from "@repo/workflows/events/discord";
import type { DiscordMember } from "@repo/workflows/events/discord-types";
import { atMost } from "@/lib/at-most";
import { memberPages } from "@/modules/members/member-list";
import { getServerAccess, readServerAccess } from "@/modules/servers/access";
import { handIn, inBackground, reportWorkflowError } from "./hand-in";
import { serverMay } from "./limits";
import { freshTriggers, knownTriggers, triggersIn, type LiveTriggers } from "./live-triggers";
import { sentMember } from "./member-facts";
import { RoleHolders, type RoleChange } from "./role-holders";
import { workflowServer, type WorkflowServer } from "./server";

// "Someone gets a role" and "Someone loses a role". Only servers with such a
// workflow are watched.

/** After the member list couldn't be read. */
const AGAIN_MS = 10 * 60_000;
/** How long the connection can have been gone when Discord still sends what happened in the meantime, with room to spare. */
const LONGEST_BREAK_MS = 30 * 60_000;

const watched = new Map<string, RoleHolders>();
/** Servers whose list has to be read again, with from when. */
const tryAgainAt = new Map<string, number>();
// One list of a big server is a hundred questions to Discord.
const twoListsAtOnce = atMost(2);
const tenLooksAtOnce = atMost(10);

const changeOf = { gained: "discord.role_gained", lost: "discord.role_lost" } as const;

const workflowsFor = (server: WorkflowServer, triggers: LiveTriggers, { roleId, change }: RoleChange): boolean =>
  triggersIn(server, triggers, changeOf[change]).some(({ config }) => config.roleId === roleId);

function rolesToWatch(server: WorkflowServer, triggers: LiveTriggers): Set<string> {
  const all = [...triggersIn(server, triggers, "discord.role_gained"), ...triggersIn(server, triggers, "discord.role_lost")];
  // A streamer's workflow doesn't say in which of their servers the role is.
  return new Set(all.map(({ config }) => config.roleId).filter((roleId) => server.guild.roles.cache.has(roleId)));
}

/** Starts, changes or stops watching a server, whatever its workflows need now. The member list is read after this. */
export async function watchRoles(guild: Guild): Promise<void> {
  const server = workflowServer(guild.id, await getServerAccess(guild.id));
  const roleIds = server ? rolesToWatch(server, await freshTriggers()) : new Set<string>();
  tryAgainAt.delete(guild.id);
  if (roleIds.size === 0) return stopWatching(guild.id);

  const holders = watched.get(guild.id) ?? new RoleHolders();
  watched.set(guild.id, holders);
  const toRead = holders.watch(roleIds);
  if (!toRead) return;
  twoListsAtOnce(() => holders.fill(toRead, memberPages(guild))).catch((error: unknown) => {
    reportWorkflowError(error, "member list", guild.id);
    if (watched.get(guild.id) === holders) tryAgainAt.set(guild.id, Date.now() + AGAIN_MS);
  });
}

export function stopWatching(guildId: string): void {
  // Also stops the reading of its list.
  watched.get(guildId)?.watch(new Set());
  watched.delete(guildId);
  tryAgainAt.delete(guildId);
}

/**
 * Discord was out of reach and doesn't tell what happened there in the
 * meantime. Who has a role isn't known any more, and one that somebody got
 * long ago must not look new, so the list is read again.
 */
export function startOver(guildId: string): void {
  if (!watched.has(guildId)) return;
  stopWatching(guildId);
  tryAgainAt.set(guildId, Date.now());
}

/** The servers whose list has to be read again by now. */
export const serversToWatchAgain = (): string[] => [...tryAgainAt].filter(([, at]) => at <= Date.now()).map(([guildId]) => guildId);

/** Somebody came in or left. Their roles come and go with them, and that starts nothing. */
export const rolesNow = (guildId: string, memberId: string, roleIds: readonly string[]): void => watched.get(guildId)?.set(memberId, roleIds);

/** `member` as Discord sends it after any change to them. `late`: it happened while the connection was gone. */
export function memberChanged(guildId: string, member: Parameters<typeof sentMember>[1], late: boolean): void {
  const changes = watched.get(guildId)?.update(member.user.id, member.roles) ?? [];
  if (changes.length === 0 || member.user.bot) return;
  const at = new Date();
  inBackground("role change", guildId, async () => {
    const server = workflowServer(guildId, await readServerAccess(guildId));
    if (!server) return;
    const triggers = await knownTriggers();
    const wanted = changes.filter((change) => workflowsFor(server, triggers, change) && serverMay(guildId, changeOf[change.change]));
    if (wanted.length > 0) await handInChanges(server, sentMember(server.guild, member), wanted, at, late);
  });
}

async function handInChanges(server: WorkflowServer, member: DiscordMember, changes: readonly RoleChange[], at: Date, late: boolean): Promise<void> {
  const { guild, broadcasterId } = server;
  // What we changed ourselves never starts a workflow: it could be the change a
  // workflow made. A failed read throws, and then nothing starts either.
  const ours = await tenLooksAtOnce(() =>
    findOwnRoleChanges(
      supabase,
      { guildId: guild.id, discordUserId: member.id, roleIds: changes.map(({ roleId }) => roleId) },
      late ? new Date(at.getTime() - LONGEST_BREAK_MS) : at,
    ),
  );
  for (const { roleId, change } of changes) {
    // Not there any more: the role was deleted, nobody took it off them.
    const role = guild.roles.cache.get(roleId);
    if (!role || ours.has(roleId)) continue;
    await handIn(server, roleChanged({ broadcasterId, server: { id: guild.id, name: guild.name }, member, role: { id: role.id, name: role.name }, change, at }));
  }
}
