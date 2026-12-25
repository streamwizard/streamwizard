import { DiscordForbiddenError } from "@repo/discord-api";
import { supabase } from "@repo/supabase";
import { listScheduleEventsToRemove } from "@repo/supabase/queries/discord/servers/schedule";
import { type ActiveDiscordServer, listActiveServers } from "@repo/supabase/queries/discord/servers/servers";
import { getTwitchUsernames } from "@repo/supabase/queries/users/user";
import { TwitchApi, type UpcomingSchedule } from "@repo/twitch-api";
import { env } from "@/env";
import { askOnce } from "@/modules/discord-servers/ask-once";
import { canWait } from "@/modules/discord-servers/can-wait";
import { eachApart } from "@/modules/discord-servers/each-apart";
import { readOpenProblems } from "@/modules/discord-servers/open-problems";
import { DAYS_AHEAD, plannedEvents } from "@/modules/discord-servers/schedule/planned-events";
import { isServerFull, syncServerEvents } from "@/modules/discord-servers/schedule/server-events";

// The Twitch schedule of a streamer as events in their Discord servers. Twitch
// tells nobody when a schedule changes, so every pass reads all of it. When
// Twitch or Discord can't be asked, everything stays as it is.

const DETAILS = {
  twitch_not_connected: "Your StreamWizard account has no Twitch channel. Connect Twitch in your settings.",
  missing_permission: "The bot can't make events in this server. Give its role the Create Events permission.",
  server_full: "This server has 100 events that aren't over yet, the most Discord allows. Delete some in Discord to make room.",
} as const;
const EVENT_PROBLEMS = ["missing_permission", "server_full"] as const;

const isOwnServer = (guildId: string) => guildId === env.DISCORD_GUILD_ID;

export async function syncSchedules(signal: AbortSignal): Promise<void> {
  // Where the schedule was switched off or the server ended.
  const toRemove = await listScheduleEventsToRemove(supabase);
  const endedIds = [...new Set(toRemove.map((row) => row.guild_id))].filter((guildId) => !isOwnServer(guildId));
  await eachApart(endedIds, (guildId) => guildId, { context: "discord-servers.schedule-off", signal, inTurn: true }, async (guildId) => {
    try {
      await syncServerEvents(guildId, [], signal);
    } catch (error) {
      // Without the permission the events stay. The feature is off, so there is no problem to show.
      if (!canWait(error) && !(error instanceof DiscordForbiddenError)) throw error;
    }
  });

  const servers = (await listActiveServers(supabase, { feature: "schedule" })).filter(({ server }) => !isOwnServer(server.guild_id));
  const logins = await getTwitchUsernames(supabase, servers.map(({ server }) => server.user_id));
  const until = new Date(Date.now() + DAYS_AHEAD * 86_400_000);
  // Once per channel: a streamer can have several servers.
  const readSchedule = askOnce((broadcasterId) => new TwitchApi(broadcasterId).schedule.getUpcoming(until));
  await eachApart(servers, ({ server }) => server.guild_id, { context: "discord-servers.schedule", signal, inTurn: true }, (active) =>
    syncServer(active, logins.get(active.server.user_id), readSchedule, signal),
  );
}

async function syncServer(
  { server, broadcasterId }: ActiveDiscordServer,
  login: string | undefined,
  readSchedule: (broadcasterId: string) => Promise<UpcomingSchedule>,
  signal: AbortSignal,
): Promise<void> {
  const problems = await readOpenProblems(server.guild_id, "schedule", DETAILS);
  if (!broadcasterId || !login) return problems.show("twitch_not_connected");
  await problems.over(["twitch_not_connected"]);

  const planned = plannedEvents(await readSchedule(broadcasterId), login, new Date());
  try {
    if (await syncServerEvents(server.guild_id, planned, signal)) await problems.over(EVENT_PROBLEMS);
  } catch (error) {
    const problem = problemOf(error);
    if (problem) await problems.showOnly(problem, EVENT_PROBLEMS);
    else if (!canWait(error)) throw error;
  }
}

function problemOf(error: unknown): (typeof EVENT_PROBLEMS)[number] | null {
  if (isServerFull(error)) return "server_full";
  return error instanceof DiscordForbiddenError ? "missing_permission" : null;
}
