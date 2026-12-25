import { reportError } from "@repo/sentry";
import { listActiveServers, listServersOfUser, restartServer } from "@repo/supabase/queries/discord/servers/servers";
import type { AdminContext } from "@/lib/auth/admin-context";
import { discordBot } from "@/lib/discord/bot-bridge";

// Server-only. The Discord servers a user added our bot to, brought in line
// after a plan change, a ban or an unban. The database decides whether a
// server may start things; this makes the ones that came back go on from now
// and has the bot look again.

type AdminClient = AdminContext["adminClient"];

const NOT_RESTARTED = "Couldn't restart their Discord servers from now. The bot may post things there from while it was off.";
const BOT_NOT_TOLD = "The bot didn't confirm the change for their Discord servers. It applies there within a few minutes.";

/** The user's servers that may start things now. Read it before a change that can bring one back. */
export async function readActiveServers(client: AdminClient, userId: string): Promise<Set<string>> {
  const active = await listActiveServers(client, { userId });
  return new Set(active.map(({ server }) => server.guild_id));
}

/**
 * Run it after a change. `activeBefore` is for a change that can bring servers
 * back: the ones that weren't in it and may start things now go on from now,
 * and what happened in the meantime isn't posted. Never throws: what failed is
 * reported, and comes back as sentences for the admin.
 */
export async function applyDiscordBotAccess(client: AdminClient, userId: string, activeBefore?: Set<string>): Promise<string[]> {
  try {
    const servers = (await listServersOfUser(client, userId)).filter(({ state }) => state !== "removed");
    const returned = activeBefore
      ? servers.filter(({ state, server }) => state === "active" && !activeBefore.has(server.guild_id))
      : [];
    const restarted = await Promise.all(returned.map(({ server }) => restart(client, server.guild_id)));
    const told = await Promise.all(servers.map(({ server }) => tellBot(server.guild_id)));
    return [...(restarted.includes(false) ? [NOT_RESTARTED] : []), ...(told.includes(false) ? [BOT_NOT_TOLD] : [])];
  } catch (error) {
    reportError(error, "discord-bot-access.servers", { userId });
    return [...(activeBefore ? [NOT_RESTARTED] : []), BOT_NOT_TOLD];
  }
}

async function restart(client: AdminClient, guildId: string): Promise<boolean> {
  try {
    await restartServer(client, guildId);
    return true;
  } catch (error) {
    reportError(error, "discord-bot-access.restart", { guildId });
    return false;
  }
}

/** False when the bot may still work with what it knew. */
async function tellBot(guildId: string): Promise<boolean> {
  const answer = await discordBot.refreshServer(guildId);
  // A bot that isn't in the server has nothing to look up again.
  return answer.ok || (answer.reason === "refused" && answer.code === "not_in_server");
}
