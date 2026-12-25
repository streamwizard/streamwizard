import { createServerLeaver } from "@repo/discord-api";
import { supabase } from "@repo/supabase";
import { listOwnedDiscordServers, type OwnedDiscordServer } from "@repo/supabase/queries/accounts/discord-servers";
import { endAlertPostsOfServer } from "@repo/supabase/queries/discord/servers/alerts";
import { listServersToLeave } from "@repo/supabase/queries/discord/servers/cleanup";
import { endRoleGrants } from "@repo/supabase/queries/discord/servers/role-grants";
import { markRoleChanges } from "@repo/supabase/queries/discord/servers/role-marks";
import { type DiscordServer, getServerState, markServerRemoved } from "@repo/supabase/queries/discord/servers/servers";
import { stampTicketTranscript } from "@repo/supabase/queries/tickets/archive";
import { listOpenTicketsForSweep } from "@repo/supabase/queries/tickets/sweep";
import { closeTicket } from "@repo/supabase/queries/tickets/tickets";
import { env } from "@/env";
import { eachApart } from "@/modules/discord-servers/each-apart";

const DAY_MS = 24 * 60 * 60_000;
/** How long a server that may no longer start anything keeps the bot, for a streamer who comes back. */
const LEAVE_AFTER_MS = 14 * DAY_MS;
/** By then the bot leaves, also when it couldn't take everything back. */
const LEAVE_AT_LATEST_MS = 16 * DAY_MS;

/**
 * Ends what still runs in servers that ended 14 days ago, and takes the bot
 * out. Every step can be done again, so a pass that stopped halfway is finished
 * by the next one. Returns how many servers the bot left.
 */
export async function leaveEndedServers(signal: AbortSignal): Promise<number> {
  const endedBefore = new Date(Date.now() - LEAVE_AFTER_MS);
  const servers = (await listServersToLeave(supabase, endedBefore)).filter((server) => server.guild_id !== env.DISCORD_GUILD_ID);
  let left = 0;
  await eachApart(servers, (server) => server.guild_id, { context: "discord-servers.cleanup-leave", signal, inTurn: true }, async (server) => {
    if (await leaveServer(server.guild_id, endedBefore)) left += 1;
  });
  return left;
}

async function leaveServer(guildId: string, endedBefore: Date): Promise<boolean> {
  // The list can be minutes old, and taking roles off can't be undone.
  const now = await getServerState(supabase, guildId);
  if (now?.state !== "ended" || !now.server.ended_at || Date.parse(now.server.ended_at) >= endedBefore.getTime()) return false;

  const { givenRoles, isDone } = await endWhatRuns(now.server);
  // The jobs for roles and alerts do this within minutes, for any number of
  // them. The bot has to be in the server for that, so it leaves a pass later.
  if (!isDone && Date.now() - Date.parse(now.server.ended_at) < LEAVE_AT_LATEST_MS) return false;

  const leave = createServerLeaver({ ownGuildId: env.DISCORD_GUILD_ID, markRoles: (change) => markRoleChanges(supabase, change) });
  await leave({ guildId, givenRoles });
  await markServerRemoved(supabase, guildId);
  return true;
}

async function endWhatRuns({
  guild_id: guildId,
  user_id: userId,
}: DiscordServer): Promise<Pick<OwnedDiscordServer, "givenRoles"> & { isDone: boolean }> {
  await endRoleGrants(supabase, { guildId });
  const endedPosts = await endAlertPostsOfServer(supabase, guildId, new Date());
  for (const ticket of await listOpenTicketsForSweep(supabase, guildId)) {
    const closed = await closeTicket(supabase, ticket.channel_id, {
      code: "force",
      closedByDiscordUserId: null,
      closedByName: null,
      reason: "The bot left this server",
    });
    if (closed) await stampTicketTranscript(supabase, closed.id);
  }
  const owned = await listOwnedDiscordServers(supabase, userId);
  const givenRoles = owned.find((server) => server.guildId === guildId)?.givenRoles ?? [];
  return { givenRoles, isDone: endedPosts === 0 && givenRoles.length === 0 };
}
